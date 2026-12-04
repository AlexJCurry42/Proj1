"""The Third Reference Catalogue of Bright Galaxies (RC3; de Vaucouleurs et
al. 1991) as the fallback for the brightness and size of Local Volume
galaxies that the Local Volume Database gives no V magnitude or half-light
radius for (Andromeda among them). LVDB itself cites RC3 for V magnitudes.

Served by VizieR (catalogue VII/155) and by HEASARC (table rc3); `probe()`
reports which answers and with which columns, so the crossmatch reads only
columns a run has shown to exist.
"""

from __future__ import annotations

import numpy as np

from tools.universe.builders.nearby import tap

VIZIER = tap.TapService("VizieR", "https://tapvizier.cds.unistra.fr/TAPVizieR/tap", "votable", use_async=False)
VIZIER_TABLE = "VII/155/rc3"
HEASARC_TABLE = "rc3"
REF = "de Vaucouleurs et al. 1991, Third Reference Catalogue of Bright Galaxies (RC3)"
BIBCODE = "1991rc3..book.....D"

# Andromeda's centre (LVDB m_031), for the probe's one-row look.
_M31 = (10.6839, 41.2657)


# What the fill reads (columns HEASARC's rc3 has, probe run 47220861581).
MATCH_RADIUS_ARCMIN = 1.0
FILL_WHERE = "bt_mag < 15"


def fetch(*, cache) -> dict:
    """RC3 rows (HEASARC) with a total B magnitude, as float columns plus the name."""
    from tools.universe.builders.nearby import hipparcos
    cols = tap.query(hipparcos.HEASARC, "SELECT name, ra, dec, bt_mag_corr, bv_color_tot_corr, log_d25 "
                     f"FROM {HEASARC_TABLE} WHERE {FILL_WHERE}", cache=cache)
    out = {k: tap.as_float(cols[k]) for k in ("ra", "dec", "bt_mag_corr", "bv_color_tot_corr", "log_d25")}
    out["name"] = cols["name"]
    return out


def fill(items: list[dict], rc3: dict, angular_sep_deg) -> dict:
    """Give items with no M_V or no half-light radius RC3's values, where RC3 has the galaxy.

    Adds, never replaces:
      MV_rc3      absolute V magnitude from RC3's total B magnitude and B-V colour, both corrected
                  by RC3 for Galactic and internal extinction, at the item's own measured distance:
                  M_V = (B_T0 - (B-V)_T0) - 5 log10(d / 10 pc)
      r25_arcmin  half of RC3's isophotal diameter D25 (the 25 mag/arcsec^2 B isophote): the visible
                  extent, not a half-light radius
      rc3_name    the matched RC3 designation (nearest within MATCH_RADIUS_ARCMIN)
    Returns counts of what was filled.
    """
    counts = {"matched": 0, "MV": 0, "size": 0}
    for item in items:
        if item.get("MV") is not None and item.get("rhalf_arcmin") is not None:
            continue
        sep = angular_sep_deg(item["ra"], item["dec"], rc3["ra"], rc3["dec"]) * 60
        j = int(np.argmin(sep)) if len(sep) else -1
        if j < 0 or sep[j] > MATCH_RADIUS_ARCMIN:
            continue
        counts["matched"] += 1
        item["rc3_name"] = str(rc3["name"][j])
        bt, bv, d25 = rc3["bt_mag_corr"][j], rc3["bv_color_tot_corr"][j], rc3["log_d25"][j]
        if item.get("MV") is None and np.isfinite(bt) and np.isfinite(bv):
            item["MV_rc3"] = round(float(bt - bv - 5 * np.log10(item["dist_kpc"] * 100)), 2)
            counts["MV"] += 1
        if item.get("rhalf_arcmin") is None and np.isfinite(d25):
            item["r25_arcmin"] = round(float(10 ** d25 * 0.1 / 2), 3)
            counts["size"] += 1
    return counts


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
