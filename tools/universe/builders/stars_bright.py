"""Builder: the naked-eye stars beyond the measured bubble (stars_bright.upc).

A stand-in layer (JOURNEY.md, open question 2, project manager's ruling of
3 December): every star of the Hipparcos new reduction bright enough to see
with the naked eye (Hp < 6.5) that the stars_near layer does not already
hold, at the distance its own parallax gives, with that distance's quality
flagged per star. It exists so that the map's sky seen from Earth has
Rigel, Betelgeuse and Deneb; it is not part of the deferred million stars
(decision 24) and is replaced by them when they come.

  - Hipparcos new reduction (van Leeuwen 2007) from HEASARC: hip_mag < 6.5,
    parallax > 0.31 mas (within 3.2 kpc, the int16 lattice's reach at
    0.1 pc). Stars with a smaller or negative parallax have no usable
    distance and are left out, and counted.
  - Left out because stars_near holds them (rule H7, no star drawn twice):
    the Hipparcos stars stars.py adds itself (Hp < 4.5, parallax > 10 mas,
    parallax/error > 10), and every star matching a Gaia DR3 star of the
    stars_near selection (parallax > 10 mas, parallax/error > 10, RUWE < 1.4)
    within 60 arcsec and 0.75 mag.
  - Per star: absolute Hp magnitude (abs_hp; no extinction correction, which
    reaches a magnitude or so for the most distant), B-V colour (b_v) and the
    distance's quality (dist_quality: 0 parallax error under 10 percent, 1
    under 20 percent, 2 worse: a position to be read as approximate).

  python tools/universe/builders/stars_bright.py --sample   (one sky quadrant)
  python tools/universe/builders/stars_bright.py
"""

from __future__ import annotations

import argparse
import sys

import numpy as np

from tools.universe import upc
from tools.universe.builders.nearby import adapter, gaia, hipparcos, starmath
from tools.universe.builders.nearby.report import Report

LAYER = "stars_bright"
NAKED_EYE_HP = 6.5
MIN_PARALLAX_MAS = 0.31
LATTICE_STEP_PC = 0.1             # +-3,277 pc in int16; quantisation error +-0.05 pc per axis
LATTICE_CENTER = (0.0, 0.0, 0.0)
# What stars.py takes from Hipparcos itself (its HIP_WHERE) and from Gaia (its GAIA_WHERE).
NEAR_HIP_HP, NEAR_MIN_PARALLAX, NEAR_MIN_SNR = 4.5, 10.0, 10.0
NEAR_GAIA_WHERE = "parallax > 10 AND parallax_over_error > 10 AND ruwe < 1.4 AND phot_g_mean_mag < 8"
MATCH_RADIUS_DEG = 60 / 3600
MATCH_MAG = 0.75
HIP_WHERE = f"hip_mag < {NAKED_EYE_HP} AND parallax > {MIN_PARALLAX_MAS}"
SAMPLE_CONDITION = "ra < 90"

# Attribute blocks. abs_hp spans the most luminous naked-eye supergiants
# (Deneb, Rigel: about -7 to -9) to faint dwarfs; b_v the stellar range.
ATTR_SCALES = {
    "abs_hp": {"min": -12.0, "max": 13.0, "max_bin": 255},
    "b_v": {"min": -0.5, "max": 2.5, "max_bin": 254, "missing": 255},
    "dist_quality": {"min": 0.0, "max": 2.0, "max_bin": 2},
}
QUALITY_LIMITS = (0.10, 0.20)     # relative parallax error: below the first is 0, below the second 1, else 2

COUNT_RANGE = (3_000, 10_000)
SAMPLE_COUNT_RANGE = (500, 3_500)
# Sanity checks: well-known naked-eye stars beyond 100 pc must be present (Canopus, at
# about 95 pc, belongs to stars_near and is rightly absent here),
# somewhere in a broad window (the run reports the distance it found).
KNOWN = {
    "Rigel": (78.6345, -8.2016, 150.0, 400.0),
    "Betelgeuse": (88.7929, 7.4071, 100.0, 300.0),
    "Deneb": (310.3580, 45.2803, 200.0, 1200.0),
    "Antares": (247.3519, -26.4320, 100.0, 300.0),
}
KNOWN_RADIUS_DEG = 0.05

CREDITS = {
    "hipparcos": {
        "short": "Hipparcos (new reduction)",
        "text": ("Bright stars from the Hipparcos catalogue, new reduction (van Leeuwen 2007, A&A 474, 653), "
                 "ESA, via NASA HEASARC."),
        "url": "https://heasarc.gsfc.nasa.gov/w3browse/all/hipnewcat.html",
        "license": "ESA Hipparcos catalogue (ESA 1997; van Leeuwen 2007)",
    },
}
ACCURACY = ("The stars you can see with the naked eye beyond 326 light-years, at the distance Hipparcos measured; "
            "for many of them that distance is uncertain by 20 percent or more, and such stars are marked.")


def quality(parallax: np.ndarray, parallax_error: np.ndarray) -> np.ndarray:
    """0, 1 or 2 by relative parallax error (QUALITY_LIMITS)."""
    rel = np.asarray(parallax_error, dtype=np.float64) / np.asarray(parallax, dtype=np.float64)
    return np.where(rel < QUALITY_LIMITS[0], 0, np.where(rel < QUALITY_LIMITS[1], 1, 2)).astype(np.uint8)


def held_by_stars_near(hip: dict, g: dict) -> np.ndarray:
    """Mask of Hipparcos rows the stars_near layer already holds."""
    own = (hip["hip_mag"] < NEAR_HIP_HP) & (hip["parallax"] > NEAR_MIN_PARALLAX) \
        & (hip["parallax"] > NEAR_MIN_SNR * hip["parallax_error"])
    held = own.copy()
    for i in np.flatnonzero(~own):
        sep = starmath.angular_sep_deg(hip["ra"][i], hip["dec"][i], g["ra"], g["dec"])
        held[i] = bool(((sep < MATCH_RADIUS_DEG) & (np.abs(g["phot_g_mean_mag"] - hip["hip_mag"][i]) < MATCH_MAG)).any())
    return held


def encode(name: str, values: np.ndarray) -> np.ndarray:
    return upc.to_bins(values, ATTR_SCALES[name])


def validate(report: Report, ra, dec, dist, abs_hp, sample: bool) -> None:
    n = len(dist)
    lo, hi = SAMPLE_COUNT_RANGE if sample else COUNT_RANGE
    report.check("star count in range", lo <= n <= hi, f"{n:,} in [{lo:,}, {hi:,}]")
    report.check("no NaN position or magnitude", bool(np.isfinite(dist).all() and np.isfinite(abs_hp).all()))
    report.check("every star within the lattice's reach", bool(dist.max() < 32767 * LATTICE_STEP_PC),
                 f"max {dist.max():.1f} pc")
    s = ATTR_SCALES["abs_hp"]
    report.check("every absolute magnitude inside its block", bool((abs_hp >= s["min"]).all() and (abs_hp <= s["max"]).all()),
                 f"{abs_hp.min():.2f} to {abs_hp.max():.2f}")
    if sample:
        return
    for name, (kra, kdec, lo_pc, hi_pc) in KNOWN.items():
        near = np.flatnonzero(starmath.angular_sep_deg(kra, kdec, ra, dec) < KNOWN_RADIUS_DEG)
        found = [round(float(dist[i]), 1) for i in near]
        report.check(f"{name} present between {lo_pc:g} and {hi_pc:g} pc", any(lo_pc <= d <= hi_pc for d in found),
                     f"found at {found} pc")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sample", action="store_true", help=f"only stars with {SAMPLE_CONDITION}")
    parser.add_argument("--gaia-service", choices=sorted(gaia.SERVICES), action="append",
                        help="Gaia services to try in order (default: irsa, then esa)")
    args = parser.parse_args(argv)
    report = Report(f"{LAYER}.upc" + (" (sample)" if args.sample else ""))
    cache = adapter.cache_dir()
    where = HIP_WHERE + (f" AND {SAMPLE_CONDITION}" if args.sample else "")
    hip = hipparcos.fetch_bright(where, cache=cache, extra=("bv_color",))
    report.stage(f"Hipparcos rows ({where})", len(hip["ra"]))
    g_where = NEAR_GAIA_WHERE + (f" AND {SAMPLE_CONDITION}" if args.sample else "")
    g, service = gaia.fetch_first_available(args.gaia_service or ["irsa", "esa"], g_where, cache=cache,
                                            chunked=False, log=report.log)
    report.stage(f"Gaia DR3 rows of the stars_near selection to match against ({gaia.SERVICES[service].name})", len(g["ra"]))
    held = held_by_stars_near(hip, g)
    report.stage("left out: already in stars_near", int(held.sum()))
    keep = ~held
    hip = {k: v[keep] for k, v in hip.items()}
    bv = hip["bv_color"]
    dist = starmath.distance_pc(hip["parallax"])
    abs_hp = starmath.absolute_mag(hip["hip_mag"], hip["parallax"])
    q = quality(hip["parallax"], hip["parallax_error"])
    report.stage("stars", len(dist))
    report.stage("distance quality (error < 10%, < 20%, worse)", " / ".join(str(int((q == k).sum())) for k in range(3)))
    report.stage("distance", f"median {np.median(dist):.0f} pc, max {dist.max():.0f} pc; "
                 f"M from {abs_hp.min():.2f} to {abs_hp.max():.2f}; no B-V {int((~np.isfinite(bv)).sum())}")
    for name, (kra, kdec, _, _) in KNOWN.items():
        for i in np.flatnonzero(starmath.angular_sep_deg(kra, kdec, hip["ra"], hip["dec"]) < KNOWN_RADIUS_DEG):
            report.stage(f"  {name}", f"HIP {int(hip['hip_number'][i])} Hp {hip['hip_mag'][i]:.2f} parallax "
                         f"{hip['parallax'][i]:.2f} +- {hip['parallax_error'][i]:.2f} mas, {dist[i]:.0f} pc, "
                         f"M {abs_hp[i]:.2f}, B-V {bv[i]:.2f}, quality {q[i]}")
    validate(report, hip["ra"], hip["dec"], dist, abs_hp, args.sample)
    report.gate()

    lattice = adapter.quantize(starmath.positions_pc(hip["ra"], hip["dec"], hip["parallax"]), LATTICE_CENTER, LATTICE_STEP_PC)
    cls = adapter.cls_words(adapter.KIND_STAR, np.full(len(dist), adapter.SOURCE_HIPPARCOS))
    attrs = {"abs_hp": encode("abs_hp", abs_hp), "b_v": encode("b_v", bv), "dist_quality": q}
    out = adapter.out_dir()
    entry = adapter.write_upc(
        out / f"{LAYER}.upc", layer=LAYER, tier=0, fraction=None, unit=adapter.UNIT_PC,
        origin=adapter.ORIGIN_SSB, center=LATTICE_CENTER, step=LATTICE_STEP_PC, lattice=lattice, cls=cls,
        u8_attrs=attrs, attr_scales=ATTR_SCALES,
        source=f"Hipparcos new reduction via HEASARC ({where}), less the stars in stars_near",
        license="ESA Hipparcos catalogue (ESA 1997; van Leeuwen 2007)", credit_ids=["hipparcos"], build=adapter.build_id())
    report.stage(f"wrote {entry['path']}", f"{entry['count']:,} stars, {entry['bytes']:,} bytes, sha256 {entry['sha256'][:16]}...")
    adapter.write_manifest_fragment(out, LAYER, files=[entry], credits=CREDITS, accuracy={LAYER: ACCURACY})
    return 0


if __name__ == "__main__":
    sys.exit(main())
