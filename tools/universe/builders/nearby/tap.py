"""TAP (IVOA Table Access Protocol) queries and their results.

Three services are used by the star builder and they differ in what they
return: IRSA and the ESA Gaia archive answer in CSV, HEASARC only in
binary-serialised VOTable (DATA-DESIGN section 8), and the ESA archive caps
synchronous answers at 2,000 rows so anything larger must go through its
asynchronous (UWS job) interface. This module hides those differences behind
one call that returns columns as numpy arrays.
"""

from __future__ import annotations

import csv
import io
import re
import time
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from tools.universe.builders.nearby import net


class TapError(RuntimeError):
    """The service answered, but with an error document instead of rows."""


@dataclass(frozen=True)
class TapService:
    name: str
    base_url: str          # the TAP root; /sync and /async hang off it
    result_format: str     # "csv" or "votable"
    use_async: bool        # True where synchronous answers are row-capped


def _error_text(document: str) -> str | None:
    """The message of a VOTable error document, or None if it is not one.

    TAP reports a rejected query as a VOTable whatever format was requested.
    """
    head = document[:4000]
    if "QUERY_STATUS" not in head or not re.search(r'value\s*=\s*"ERROR"', head, re.I):
        return None
    m = re.search(r"<INFO[^>]*QUERY_STATUS[^>]*>(.*?)</INFO>", document, re.S | re.I)
    return " ".join((m.group(1) if m else head).split())[:500]


def _form(adql: str, fmt: str, maxrec: int, **extra) -> bytes:
    # FORMAT is TAP 1.0 and RESPONSEFORMAT TAP 1.1: sending both lets either
    # generation of service honour the request.
    fields = {"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": fmt, "RESPONSEFORMAT": fmt,
              "MAXREC": str(maxrec), "QUERY": adql, **extra}
    return urllib.parse.urlencode(fields).encode("ascii")


def _run_sync(service: TapService, adql: str, maxrec: int, timeout: float) -> bytes:
    return net.fetch(f"{service.base_url}/sync", data=_form(adql, service.result_format, maxrec),
                     timeout=timeout)


def _run_async(service: TapService, adql: str, maxrec: int, timeout: float,
               poll_seconds: float = 5.0, sleep=time.sleep) -> bytes:
    """Submit a UWS job, wait for it, fetch its result."""
    _, job_url = net.fetch_with_url(f"{service.base_url}/async",
                                    data=_form(adql, service.result_format, maxrec, PHASE="RUN"),
                                    timeout=120.0)
    if "/async/" not in job_url:
        raise TapError(f"{service.name}: job submission did not return a job URL ({job_url})")
    deadline = time.monotonic() + timeout
    while True:
        phase = net.fetch(f"{job_url}/phase", timeout=60.0).decode("ascii", "replace").strip()
        if phase == "COMPLETED":
            return net.fetch(f"{job_url}/results/result", timeout=timeout)
        if phase in ("ERROR", "ABORTED"):
            detail = net.fetch(f"{job_url}/error", timeout=60.0, retries=1).decode("utf-8", "replace")
            raise TapError(f"{service.name}: job {phase}: {' '.join(detail.split())[:400]}")
        if time.monotonic() > deadline:
            raise TapError(f"{service.name}: job still {phase} after {timeout:.0f} s")
        sleep(poll_seconds)


def parse_csv(body: bytes) -> dict[str, np.ndarray]:
    """A CSV result as {column: array of str}; empty cells stay empty strings."""
    text = body.decode("utf-8", "replace")
    error = _error_text(text)
    if error:
        raise TapError(error)
    if text.lstrip().startswith("<"):
        raise TapError(f"expected CSV, got markup: {' '.join(text.split())[:300]}")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise TapError("empty response (no header line)")
    names = [n.strip() for n in rows[0]]
    body_rows = [r for r in rows[1:] if r]
    if any(len(r) != len(names) for r in body_rows):
        raise TapError("CSV row with a different number of cells than the header")
    columns = list(zip(*body_rows)) if body_rows else [()] * len(names)
    return {name: np.array(col, dtype=str) for name, col in zip(names, columns)}


def parse_votable(body: bytes) -> dict[str, np.ndarray]:
    """A VOTable result (any serialisation) as {column: array}.

    Numeric columns come back as float64/int64 with NaN for nulls where the
    type allows; string columns as str. astropy reads the BINARY
    serialisation HEASARC uses, which a text parser cannot.
    """
    error = _error_text(body[:4000].decode("utf-8", "replace"))
    if error:
        raise TapError(error)
    from astropy.io.votable import parse_single_table  # heavy import, only when needed

    table = parse_single_table(io.BytesIO(body), verify="ignore").to_table(use_names_over_ids=True)
    out = {}
    for name in table.colnames:
        col = table[name]
        if col.dtype.kind in "fiu":
            data = np.ma.filled(np.ma.asarray(col).astype(np.float64), np.nan)
            out[name] = data
        else:
            out[name] = np.array([str(v) if v is not np.ma.masked else "" for v in col], dtype=str)
    return out


def query(service: TapService, adql: str, *, cache: Path | None = None, maxrec: int = 5_000_000,
          timeout: float = 900.0, force_sync: bool = False) -> dict[str, np.ndarray]:
    """Run an ADQL query and return its columns.

    With ``cache`` the raw response is kept on disk keyed by service and
    query, so a repeated build does not ask the service again.
    """
    adql = " ".join(adql.split())
    run = _run_sync if (force_sync or not service.use_async) else _run_async

    def produce() -> bytes:
        body = run(service, adql, maxrec, timeout)
        # Parse before caching so an error document is never stored as data.
        (parse_csv if service.result_format == "csv" else parse_votable)(body)
        return body

    if cache is None:
        body = produce()
    else:
        body, _ = net.cached(cache, f"tap:{service.base_url}:{maxrec}:{adql}",
                             "." + service.result_format, produce)
    return parse_csv(body) if service.result_format == "csv" else parse_votable(body)


def as_float(column: np.ndarray) -> np.ndarray:
    """A CSV (str) or numeric column as float64; empty or 'null' cells become NaN."""
    if column.dtype.kind in "fiu":
        return column.astype(np.float64)
    out = np.full(len(column), np.nan)
    filled = ~np.isin(np.char.lower(np.char.strip(column)), ("", "null", "nan"))
    out[filled] = column[filled].astype(np.float64)
    return out


def as_int(column: np.ndarray) -> np.ndarray:
    """An identifier column as int64 (CSV keeps 19-digit Gaia ids exact as text)."""
    if column.dtype.kind in "iu":
        return column.astype(np.int64)
    if column.dtype.kind == "f":
        return np.rint(column).astype(np.int64)
    return np.array([int(v) for v in column], dtype=np.int64)
