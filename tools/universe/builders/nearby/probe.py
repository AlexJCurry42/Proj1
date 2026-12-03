"""Which star-catalogue services answer today, and with what schema.

Run as ``stars.py --probe``. The services behind the star layer change state
without notice (DATA-DESIGN section 8), so the builder can report, before a
long build, which Gaia service answers and whether the HEASARC tables still
have the columns the builder reads. Read-only, a handful of tiny queries.
"""

from __future__ import annotations

import time

from tools.universe.builders.nearby import gaia, hipparcos, named_stars, net, tap
from tools.universe.builders.nearby.net import FetchError

# Within 20 pc: a count small enough for any service to answer at once.
_COUNT_CONDITION = "parallax > 50 AND parallax_over_error > 10"


def _timed(label: str, action, log) -> bool:
    start = time.monotonic()
    try:
        result = action()
    except (FetchError, tap.TapError) as e:
        log(f"  [FAIL {time.monotonic() - start:5.1f} s] {label}: {str(e)[:400]}")
        return False
    log(f"  [ ok  {time.monotonic() - start:5.1f} s] {label}: {result}")
    return True


def _columns_of(service: tap.TapService, table: str) -> str:
    cols = tap.query(service, f"SELECT column_name FROM TAP_SCHEMA.columns WHERE table_name = '{table}'",
                     force_sync=True)
    return f"{len(cols['column_name'])} columns: " + " ".join(sorted(cols["column_name"]))


def _iau_list_head() -> str:
    body = net.fetch(named_stars.IAU_CSN_URL, timeout=60.0, retries=2).decode("utf-8", "replace")
    lines = body.splitlines()
    return f"{len(body)} bytes, {len(lines)} lines; head:\n" + "\n".join(lines[:60])


def _first_rows(service: tap.TapService, table: str) -> str:
    rows = tap.query(service, f"SELECT TOP 2 * FROM {table}", force_sync=True)
    return " | ".join(f"{name}={values[0]}" for name, values in rows.items() if len(values))


def run(log=print) -> dict[str, bool]:
    """Probe every service; returns {probe name: answered}."""
    results = {}
    log("Gaia DR3 services (count within 20 pc, parallax/error > 10):")
    for key, service in gaia.SERVICES.items():
        def count(key=key, service=service):
            adql = f"SELECT COUNT(*) AS n FROM {gaia.SOURCE_TABLE[key]} WHERE {_COUNT_CONDITION}"
            return f"n = {tap.query(service, adql, force_sync=True)['n'][0]}"
        results[f"gaia:{key}"] = _timed(service.name, count, log)

    log("HEASARC Hipparcos tables:")
    for table in (hipparcos.NEW_REDUCTION_TABLE, hipparcos.MAIN_TABLE):
        results[f"heasarc:{table}"] = _timed(
            f"{table} schema", lambda table=table: _columns_of(hipparcos.HEASARC, table), log)
        results[f"heasarc:{table}:row"] = _timed(
            f"{table} first row", lambda table=table: _first_rows(hipparcos.HEASARC, table), log)

    log("Named-star list (IAU Working Group on Star Names):")
    results["iau:csn"] = _timed("IAU-CSN", _iau_list_head, log)
    return results
