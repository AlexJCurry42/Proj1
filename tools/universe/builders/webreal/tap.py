"""Table Access Protocol queries (NOIRLab Data Lab and HEASARC).

Data Lab answers CSV. HEASARC answers only BINARY-serialised VOTable
(DATA-DESIGN.md section 9), which astropy's VOTable parser reads; a text
parser would not.
"""

from __future__ import annotations

import csv
import io
import re

import numpy as np

from . import net

DATALAB_TAP = 'https://datalab.noirlab.edu/tap/sync'
HEASARC_TAP = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync'
# Ask for every row explicitly; a result as long as this is treated as truncated.
MAXREC = 3_000_000


class TapError(RuntimeError):
    """The service answered, but with an error document instead of rows."""


def _error_text(body: bytes) -> str | None:
    text = body[:20000].decode('utf-8', 'replace')
    match = re.search(r'<INFO[^>]*name="QUERY_STATUS"[^>]*value="ERROR"[^>]*>(.*?)</INFO>', text, re.S)
    return match.group(1).strip() if match else None


def query_csv(url: str, query: str, timeout: int = 900) -> dict[str, np.ndarray]:
    """Rows of a TAP query answered as CSV, as columns of strings."""
    body = net.post_form(url, {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'QUERY': query,
                               'FORMAT': 'csv', 'RESPONSEFORMAT': 'csv', 'MAXREC': str(MAXREC)},
                         timeout=timeout)
    if body.lstrip().startswith(b'<'):
        raise TapError(f'{url}: {_error_text(body) or body[:300]!r}')
    reader = csv.reader(io.StringIO(body.decode('utf-8')))
    header = next(reader)
    rows = list(reader)
    if len(rows) >= MAXREC:
        raise TapError(f'{url}: {len(rows)} rows, treated as truncated')
    return {name: np.array([r[i] for r in rows]) for i, name in enumerate(header)}


def query_votable(url: str, query: str, timeout: int = 900):
    """Rows of a TAP query answered as (binary) VOTable, as an astropy Table."""
    from astropy.io.votable import parse_single_table
    body = net.post_form(url, {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'QUERY': query,
                               'MAXREC': str(MAXREC)},
                         timeout=timeout)
    error = _error_text(body)
    if error:
        raise TapError(f'{url}: {error}')
    if re.search(rb'name="QUERY_STATUS"[^>]*value="OVERFLOW"', body[-20000:]):
        raise TapError(f'{url}: result truncated at MAXREC={MAXREC}')
    table = parse_single_table(io.BytesIO(body)).to_table()
    if len(table) >= MAXREC:
        raise TapError(f'{url}: {len(table)} rows, treated as truncated')
    return table


def query_votable_by_ra(url: str, columns: str, table: str, ra_step_deg: float,
                        where: str = '', timeout: int = 900):
    """A whole table in RA bands, one query at a time, checked against COUNT(*).

    HEASARC answers a long result with QUERY_STATUS = OVERFLOW (run 47212130487:
    the 124,647-row sixdfgs table in one query); bands of `ra_step_deg` keep each
    answer short, and any band that still overflows stops the build.
    """
    from astropy.table import vstack
    extra = f' AND ({where})' if where else ''
    edges = np.arange(0.0, 360.0 + ra_step_deg / 2, ra_step_deg)
    edges[-1] = 360.0001          # include ra = 360 exactly, should a catalogue use it
    parts = [query_votable(url, f'SELECT {columns} FROM {table} WHERE ra >= {lo:.4f} AND ra < {hi:.4f}'
                                f'{extra}', timeout=timeout)
             for lo, hi in zip(edges[:-1], edges[1:])]
    result = vstack([p for p in parts if len(p)], metadata_conflicts='silent')
    count = query_votable(url, f'SELECT COUNT(*) AS n FROM {table}'
                               f'{" WHERE " + where if where else ""}', timeout=timeout)
    expected = int(count['n'][0])
    if len(result) != expected:
        raise TapError(f'{table}: {len(result)} rows in RA bands, COUNT(*) says {expected}')
    return result
