"""The Third Reference Catalogue of Bright Galaxies (RC3; de Vaucouleurs et
al. 1991) as the fallback for the brightness and size of Local Volume
galaxies that the Local Volume Database gives no V magnitude or half-light
radius for (Andromeda among them). LVDB itself cites RC3 for V magnitudes.

Served by VizieR (catalogue VII/155) and by HEASARC (table rc3); `probe()`
reports which answers and with which columns, so the crossmatch reads only
columns a run has shown to exist.
"""

from __future__ import annotations

from tools.universe.builders.nearby import tap

VIZIER = tap.TapService("VizieR", "https://tapvizier.cds.unistra.fr/TAPVizieR/tap", "votable", use_async=False)
VIZIER_TABLE = "VII/155/rc3"
HEASARC_TABLE = "rc3"
REF = "de Vaucouleurs et al. 1991, Third Reference Catalogue of Bright Galaxies (RC3)"
BIBCODE = "1991rc3..book.....D"

# Andromeda's centre (LVDB m_031), for the probe's one-row look.
_M31 = (10.6839, 41.2657)


def probe(log) -> None:
    """Log the columns of RC3 on each service and the row nearest Andromeda's centre."""
    from tools.universe.builders.nearby import hipparcos

    for service, table in ((VIZIER, VIZIER_TABLE), (hipparcos.HEASARC, HEASARC_TABLE)):
        try:
            cols = tap.query(service, f"SELECT column_name, unit, description FROM TAP_SCHEMA.columns WHERE table_name = '{table}'",
                             force_sync=True)
            log(f"  [ ok ] {service.name} {table}: {len(cols['column_name'])} columns")
            for name, unit, desc in zip(cols["column_name"], cols["unit"], cols["description"]):
                log(f"      {name:20s} {unit:12s} {desc[:90]}")
        except Exception as e:  # noqa: BLE001  (a probe reports every failure and carries on)
            log(f"  [FAIL] {service.name} {table}: {str(e)[:400]}")
            continue
        quoted = f'"{table}"' if "/" in table else table
        try:
            rows = tap.query(service, f"SELECT TOP 3 * FROM {quoted} WHERE 1 = CONTAINS(POINT('ICRS', {'RAJ2000' if '/' in table else 'ra'}, "
                                      f"{'DEJ2000' if '/' in table else 'dec'}), CIRCLE('ICRS', {_M31[0]}, {_M31[1]}, 0.2))", force_sync=True)
            for k, v in rows.items():
                log(f"      M31 row: {k} = {list(v)[:3]}")
        except Exception as e:  # noqa: BLE001
            log(f"  [FAIL] {service.name} {table} M31 row: {str(e)[:400]}")
