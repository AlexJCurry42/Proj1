"""Column-wise streaming of a remote FITS binary table.

The DESI and SDSS redshift catalogues are 22 GB and 7 GB single tables of
which the builder needs a dozen columns. A FITS binary table is a fixed-width
record array after a text header, so the table is read over HTTP in ranged
requests, each block is viewed through a numpy dtype that names only the
wanted fields, and nothing but the reduced rows is kept. Several row spans are
read in parallel because one connection to these servers is slower than the
runner's link.
"""

from __future__ import annotations

import concurrent.futures
import re
from dataclasses import dataclass
from typing import Callable, Iterator

import numpy as np

from . import net

FITS_BLOCK = 2880
CARD = 80
HEADER_PROBE_BYTES = 1 << 20

# FITS binary-table type codes -> (numpy big-endian base type, bytes per element).
# FITS standard 4.0, table 18.
_TFORM = {
    'L': ('S1', 1), 'B': ('u1', 1), 'I': ('>i2', 2), 'J': ('>i4', 4), 'K': ('>i8', 8),
    'A': ('S', 1), 'E': ('>f4', 4), 'D': ('>f8', 8), 'C': ('>c8', 8), 'M': ('>c16', 16),
    'X': ('u1', None), 'P': ('>i4', 8), 'Q': ('>i8', 16),
}
_TFORM_RE = re.compile(r'^(\d*)([LXBIJKAEDCMPQ])')


@dataclass(frozen=True)
class Column:
    name: str
    offset: int
    dtype: str          # numpy dtype string of the whole field, big-endian
    nbytes: int
    scaled: bool = False  # has TZERO/TSCAL: the stored bytes are not the values


@dataclass(frozen=True)
class TableLayout:
    """Where the rows of the first binary-table extension live."""
    url: str
    data_start: int
    row_bytes: int
    n_rows: int
    columns: dict[str, Column]
    file_size: int | None

    def dtype(self, names: list[str]) -> np.dtype:
        """A record dtype that exposes only `names` but spans a whole row."""
        missing = [n for n in names if n not in self.columns]
        if missing:
            raise KeyError(f'{self.url}: no column(s) {missing}; has {sorted(self.columns)}')
        cols = [self.columns[n] for n in names]
        scaled = [c.name for c in cols if c.scaled]
        if scaled:
            # Scaled or offset columns (unsigned integers) would need a step that
            # no column used here requires; refuse rather than misread.
            raise ValueError(f'{self.url}: column(s) {scaled} carry TZERO/TSCAL')
        return np.dtype({'names': names, 'formats': [c.dtype for c in cols],
                         'offsets': [c.offset for c in cols], 'itemsize': self.row_bytes})


def _parse_cards(block: bytes) -> tuple[dict[str, object], int]:
    """Parse header cards up to END; return (keywords, header length in bytes)."""
    cards: dict[str, object] = {}
    for start in range(0, len(block) - CARD + 1, CARD):
        card = block[start:start + CARD].decode('ascii', 'replace')
        key = card[:8].strip()
        if key == 'END':
            used = start + CARD
            return cards, -(-used // FITS_BLOCK) * FITS_BLOCK
        if card[8:10] != '= ':
            continue
        value = card[10:]
        if value.lstrip().startswith("'"):
            # A string: ends at the first quote that is not doubled.
            body = value.lstrip()[1:]
            end = re.search(r"(?<!')'(?!')", body.replace("''", '\x00\x00'))
            text = body[:end.start()] if end else body
            cards[key] = text.replace("''", "'").rstrip()
        else:
            token = value.split('/')[0].strip()
            if token in ('T', 'F'):
                cards[key] = token == 'T'
            else:
                try:
                    cards[key] = int(token)
                except ValueError:
                    try:
                        cards[key] = float(token.replace('D', 'E'))
                    except ValueError:
                        cards[key] = token
    raise ValueError('FITS header has no END card within the probed bytes')


def _column(name: str, tform: str, offset: int) -> Column:
    match = _TFORM_RE.match(tform.strip())
    if not match:
        raise ValueError(f'column {name}: unsupported TFORM {tform!r}')
    repeat = int(match.group(1)) if match.group(1) else 1
    code = match.group(2)
    base, size = _TFORM[code]
    if code == 'A':
        return Column(name, offset, f'S{repeat}', repeat)
    if code == 'X':
        nbytes = (repeat + 7) // 8
        return Column(name, offset, f'({nbytes},)u1' if nbytes != 1 else 'u1', nbytes)
    if code in 'PQ':
        return Column(name, offset, f'(2,){base}', size)
    dtype = base if repeat == 1 else f'({repeat},){base}'
    return Column(name, offset, dtype, size * repeat)


def read_layout(url: str) -> TableLayout:
    """Read the headers of a remote FITS file and locate its first binary table."""
    info = net.head(url)
    probe = net.get_bytes(url, 0, HEADER_PROBE_BYTES)
    position = 0
    while True:
        cards, header_bytes = _parse_cards(probe[position:])
        naxes = [int(cards.get(f'NAXIS{i + 1}', 0)) for i in range(int(cards.get('NAXIS', 0)))]
        data_bytes = abs(int(cards.get('BITPIX', 8))) // 8 * int(np.prod(naxes)) if naxes else 0
        data_bytes += int(cards.get('PCOUNT', 0))
        if cards.get('XTENSION') == 'BINTABLE':
            break
        position += header_bytes + -(-data_bytes // FITS_BLOCK) * FITS_BLOCK
        if position >= len(probe):
            raise ValueError(f'{url}: no binary table within the first {len(probe)} bytes')
    columns: dict[str, Column] = {}
    offset = 0
    for index in range(1, int(cards['TFIELDS']) + 1):
        name = str(cards[f'TTYPE{index}']).strip()
        column = _column(name, str(cards[f'TFORM{index}']), offset)
        if cards.get(f'TZERO{index}', 0) not in (0, 0.0) or cards.get(f'TSCAL{index}', 1) not in (1, 1.0):
            column = Column(name, offset, column.dtype, column.nbytes, scaled=True)
        columns[name] = column
        offset += column.nbytes
    row_bytes = int(cards['NAXIS1'])
    if offset != row_bytes:
        raise ValueError(f'{url}: column widths sum to {offset}, header says {row_bytes}')
    return TableLayout(url, position + header_bytes, row_bytes, int(cards['NAXIS2']),
                       columns, info.size)


def iter_rows(layout: TableLayout, names: list[str], row_start: int, row_stop: int,
              rows_per_block: int = 20000) -> Iterator[np.ndarray]:
    """Yield record arrays (big-endian views, only `names`) for rows [row_start, row_stop)."""
    dtype = layout.dtype(names)
    start = layout.data_start + row_start * layout.row_bytes
    stop = layout.data_start + row_stop * layout.row_bytes
    block_bytes = rows_per_block * layout.row_bytes
    pending = bytearray()
    for chunk in net.stream_range(layout.url, start, stop):
        pending += chunk
        usable = len(pending) - len(pending) % layout.row_bytes
        if usable >= block_bytes:
            yield np.frombuffer(bytes(pending[:usable]), dtype=dtype)
            del pending[:usable]
    usable = len(pending) - len(pending) % layout.row_bytes
    if usable != len(pending):
        raise net.FetchError(f'{layout.url}: stream ended inside a row')
    if usable:
        yield np.frombuffer(bytes(pending), dtype=dtype)


def row_spans(n_rows: int, parts: int) -> list[tuple[int, int]]:
    """Split [0, n_rows) into `parts` contiguous spans of near-equal length."""
    edges = np.linspace(0, n_rows, parts + 1).astype(np.int64)
    return [(int(a), int(b)) for a, b in zip(edges[:-1], edges[1:]) if b > a]


def sample_spans(n_rows: int, blocks: int, rows_per_block: int) -> list[tuple[int, int]]:
    """`blocks` evenly spaced runs of `rows_per_block` rows: a cheap, repeatable sample.

    Both catalogues are stored in sky order (HEALPix pixel, plate), so each run
    is a patch of sky at the survey's full density, which is what the group
    finder and the environment classifier need to be exercised honestly.
    """
    if blocks * rows_per_block >= n_rows:
        return [(0, n_rows)]
    starts = np.linspace(0, n_rows - rows_per_block, blocks).astype(np.int64)
    return [(int(s), int(s) + rows_per_block) for s in starts]


def reduce_table(layout: TableLayout, names: list[str], spans: list[tuple[int, int]],
                 reduce: Callable[[np.ndarray], dict[str, np.ndarray]],
                 workers: int = 4) -> tuple[dict[str, np.ndarray], int]:
    """Stream `spans` in parallel, pass every block through `reduce`, concatenate.

    `reduce` receives a record array and returns the kept rows as native-endian
    columns. Returns (columns, rows read). Spans keep their order in the output,
    so the result does not depend on thread timing.
    """
    def run(span: tuple[int, int]) -> tuple[list[dict[str, np.ndarray]], int]:
        kept, seen = [], 0
        for block in iter_rows(layout, names, *span):
            seen += len(block)
            kept.append(reduce(block))
        return kept, seen

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(run, spans))
    parts = [part for kept, _ in results for part in kept]
    rows_read = sum(seen for _, seen in results)
    if not parts:
        return {}, rows_read
    return {key: np.concatenate([p[key] for p in parts]) for key in parts[0]}, rows_read
