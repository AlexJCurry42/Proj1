"""Hand-reviewed source files under tools/universe/curated/.

They are CSV with a block of ``#`` comment lines at the top that documents
the columns and cites the sources, so a reviewer reads the data and its
justification in one place. This module reads them strictly: a missing or
unexpected column is an error, not a silent default.
"""

from __future__ import annotations

import csv
import io
from pathlib import Path

CURATED_DIR = Path(__file__).resolve().parents[2] / "curated"


def read_csv(path: Path, columns: tuple[str, ...]) -> list[dict[str, str]]:
    """Rows of a curated CSV as dicts of stripped strings.

    Leading lines starting with ``#`` are comments. The header must name
    exactly ``columns`` in that order.
    """
    text = Path(path).read_text(encoding="utf-8")
    body = "\n".join(line for line in text.splitlines() if not line.startswith("#"))
    reader = csv.reader(io.StringIO(body))
    header = next(reader, None)
    if header is None or tuple(h.strip() for h in header) != columns:
        raise ValueError(f"{path}: header {header} is not {list(columns)}")
    rows = []
    for number, cells in enumerate(reader, start=2):
        if not cells:
            continue
        if len(cells) != len(columns):
            raise ValueError(f"{path}: data row {number} has {len(cells)} cells, expected {len(columns)}")
        rows.append({name: cell.strip() for name, cell in zip(columns, cells)})
    return rows
