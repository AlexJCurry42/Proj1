"""Builder: the Sun's neighbourhood, first star file (stars_near_t0.upc).

Demo scope (project manager, 3 Dec): one small file of the nearest
intrinsically bright stars, with per-star absolute magnitude and colour:
  - Gaia DR3 from IRSA: parallax > 10 mas (within 100 pc), parallax/error > 10,
    RUWE < 1.4 (DATA-DESIGN 2.3), and M_G < 8 (the design's tier 0) or within 20 pc;
  - Hipparcos new reduction (HEASARC) for bright stars (Hp < 4.5) within
    100 pc that the Gaia selection does not contain (Gaia saturates on them).
Deferred: the remaining ~310,000 Gaia stars (tier 1), stars_named.json.

  python tools/universe/builders/stars.py --sample     (one of 48 sky patches)
  python tools/universe/builders/stars.py              (whole sky)
  python tools/universe/builders/stars.py --probe      (which services answer)
"""

from __future__ import annotations

import argparse
import sys

import numpy as np

from tools.universe.builders.nearby import adapter, gaia, hipparcos, probe, starmath
from tools.universe.builders.nearby.report import Report

LAYER = "stars_near"
LATTICE_STEP_PC = 0.004        # A5: +-131 pc in int16, quantisation error +-0.002 pc per axis
LATTICE_CENTER = (0.0, 0.0, 0.0)

GAIA_WHERE = "parallax > 10 AND parallax_over_error > 10 AND ruwe < 1.4"
# Applied here, not in ADQL: IRSA's TAP (Oracle) has no LOG10 (run 47072757207).
MAX_ABS_G = 8.0
# Every star this close is kept whatever its brightness (Proxima Centauri is M_G = 13.4).
ALL_STARS_WITHIN_PC = 20.0
# Hipparcos 2007 parallaxes known to be wrong, replaced by a published value (mas, bibcode).
# Alpha Centauri B: van Leeuwen 2007 gives 796.92 mas (1.255 pc), A gives 754.81 mas; the
# orbit-based parallax of the pair is 747.17 +- 0.61 mas (Kervella et al. 2016, A&A 594, A107).
PARALLAX_OVERRIDES = {71681: (747.17, "2016A&A...594A.107K"), 71683: (747.17, "2016A&A...594A.107K")}
HIP_WHERE = "parallax > 10 AND parallax > 10 * parallax_error AND hip_mag < 4.5"
# A Hipparcos star is the same star as a Gaia one within this radius and
# magnitude difference (proper motion moves the nearest stars up to ~1 arcmin
# between the Hipparcos epoch J1991.25 and Gaia's J2016.0).
MATCH_RADIUS_DEG = 60 / 3600
MATCH_MAG = 0.75

COUNT_RANGE = (20_000, 120_000)
SAMPLE_COUNT_RANGE = (300, 5_000)
# Known stars (position J2000-ish, expected distance in pc, tolerance).
KNOWN = {
    "Proxima Centauri": (217.42895, -62.67949, 1.30, 0.01),   # DATA-DESIGN 9: 1.30 +- 0.01 pc
    "Sirius": (101.28716, -16.71612, 2.64, 0.02),            # Hipparcos 2007: 379.21 mas
    "Vega": (279.23474, 38.78369, 7.68, 0.05),               # Hipparcos 2007: 130.23 mas
}
KNOWN_RADIUS_DEG = 0.05

CREDITS = {
    "gaia_dr3": {
        "short": "ESA Gaia DR3",
        "text": ("This work has made use of data from the European Space Agency (ESA) mission Gaia "
                 "(https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis "
                 "Consortium (DPAC, https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the "
                 "DPAC has been provided by national institutions, in particular the institutions "
                 "participating in the Gaia Multilateral Agreement."),
        "url": "https://www.cosmos.esa.int/gaia",
        "license": "CC BY-SA 3.0 IGO",
    },
    "hipparcos": {
        "short": "Hipparcos (new reduction)",
        "text": ("Bright stars from the Hipparcos catalogue, new reduction (van Leeuwen 2007, A&A 474, 653), "
                 "ESA, via NASA HEASARC."),
        "url": "https://heasarc.gsfc.nasa.gov/w3browse/all/hipnewcat.html",
        "license": "ESA Hipparcos catalogue (ESA 1997; van Leeuwen 2007)",
    },
}
ATTR_BLOCKS = {
    "abs_g": {"encode": "bin = round((M_G + 5) / 25 * 255), clamped to 0..255",
              "decode": "M_G = -5 + bin / 255 * 25",
              "meaning": "absolute G magnitude, no extinction correction; for Hipparcos-only stars "
                         "(cls source 7) the absolute Hipparcos Hp magnitude, which differs from G by "
                         "a few tenths of a magnitude for red stars"},
    "bp_rp": {"encode": "bin = round((BP-RP + 0.5) / 5 * 254), clamped to 0..254; 255 if not measured",
              "decode": "BP-RP = -0.5 + bin / 254 * 5; bin 255 = no colour",
              "meaning": "Gaia DR3 BP-RP colour; always 255 for Hipparcos-only stars"},
}
ACCURACY = ("Positions from Gaia (or Hipparcos for the brightest stars) parallaxes better than 10 percent; "
            "every star within 100 parsecs brighter than absolute magnitude 8, and every star within 20 parsecs.")


def select_hipparcos_only(hip: dict, g: dict) -> np.ndarray:
    """Mask of Hipparcos rows with no Gaia star of similar brightness within the match radius."""
    bright = g["phot_g_mean_mag"] < 6.0
    gra, gdec, gmag = g["ra"][bright], g["dec"][bright], g["phot_g_mean_mag"][bright]
    keep = np.ones(len(hip["ra"]), dtype=bool)
    for i in range(len(keep)):
        sep = starmath.angular_sep_deg(hip["ra"][i], hip["dec"][i], gra, gdec)
        keep[i] = not ((sep < MATCH_RADIUS_DEG) & (np.abs(gmag - hip["hip_mag"][i]) < MATCH_MAG)).any()
    return keep


def validate(report: Report, ra, dec, dist, abs_g, sample: bool) -> None:
    n = len(dist)
    lo, hi = SAMPLE_COUNT_RANGE if sample else COUNT_RANGE
    report.check("star count in range", lo <= n <= hi, f"{n:,} in [{lo:,}, {hi:,}]")
    report.check("no NaN position or magnitude", bool(np.isfinite(dist).all() and np.isfinite(abs_g).all()))
    report.check("every star within 100 pc", bool(dist.max() <= 100.0), f"max {dist.max():.4f} pc")
    selected = (abs_g < MAX_ABS_G) | (dist < ALL_STARS_WITHIN_PC)
    report.check(f"every star brighter than M = {MAX_ABS_G:g} or within {ALL_STARS_WITHIN_PC:g} pc",
                 bool(selected.all()), f"{int((~selected).sum())} not")
    if sample:
        return
    for name, (kra, kdec, kd, tol) in KNOWN.items():
        sep = starmath.angular_sep_deg(kra, kdec, ra, dec)
        near = np.flatnonzero(sep < KNOWN_RADIUS_DEG)
        found = [float(dist[i]) for i in near if abs(dist[i] - kd) <= tol]
        report.check(f"{name} at {kd} pc", bool(found),
                     f"stars within {KNOWN_RADIUS_DEG} deg: {[round(float(dist[i]), 3) for i in near]}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true",
                        help="only report which catalogue services answer and their schemas")
    parser.add_argument("--sample", action="store_true", help="one of the 48 equal-area sky patches only")
    parser.add_argument("--gaia-service", choices=sorted(gaia.SERVICES), action="append",
                        help="Gaia services to try in order (default: irsa, then esa)")
    args = parser.parse_args(argv)
    if args.probe:
        answered = probe.run()
        return 0 if any(v for k, v in answered.items() if k.startswith("gaia:")) else 1

    report = Report("stars_near_t0.upc" + (" (sample)" if args.sample else ""))
    cache = adapter.cache_dir()
    where = GAIA_WHERE + (f" AND {gaia.sky_chunk_condition(0)}" if args.sample else "")
    g, service = gaia.fetch_first_available(args.gaia_service or ["irsa", "esa"], where, cache=cache,
                                            chunked=not args.sample, log=report.log)
    report.stage(f"Gaia DR3 rows from {gaia.SERVICES[service].name}", len(g["source_id"]))
    # A star without a G magnitude cannot be given abs_g (the block has no missing bin).
    bright = np.isfinite(g["phot_g_mean_mag"]) & ((starmath.absolute_mag(g["phot_g_mean_mag"], g["parallax"]) < MAX_ABS_G)
              | (starmath.distance_pc(g["parallax"]) < ALL_STARS_WITHIN_PC))
    g = {name: column[bright] for name, column in g.items()}
    report.stage(f"Gaia stars with M_G < {MAX_ABS_G:g} or within {ALL_STARS_WITHIN_PC:g} pc", len(g["source_id"]))
    if len(np.unique(g["source_id"])) != len(g["source_id"]):
        raise SystemExit("Gaia answer has duplicate source_id values")

    hip = hipparcos.fetch_bright(HIP_WHERE, cache=cache)
    report.stage("Hipparcos rows (Hp < 4.5, within 100 pc, parallax/error > 10)", len(hip["ra"]))
    for hip_number, (plx, ref) in PARALLAX_OVERRIDES.items():
        hit = hip["hip_number"] == hip_number
        if hit.any():
            report.stage(f"HIP {hip_number} parallax {hip['parallax'][hit][0]:.2f} -> {plx} mas", ref)
            hip["parallax"][hit] = plx
    only = select_hipparcos_only(hip, g)
    report.stage("Hipparcos stars not in the Gaia selection (added)", int(only.sum()))

    ra = np.concatenate([g["ra"], hip["ra"][only]])
    dec = np.concatenate([g["dec"], hip["dec"][only]])
    plx = np.concatenate([g["parallax"], hip["parallax"][only]])
    mag = np.concatenate([g["phot_g_mean_mag"], hip["hip_mag"][only]])
    colour = np.concatenate([g["bp_rp"], np.full(int(only.sum()), np.nan)])
    source = np.concatenate([np.full(len(g["ra"]), adapter.SOURCE_GAIA_DR3),
                             np.full(int(only.sum()), adapter.SOURCE_HIPPARCOS)])
    dist = starmath.distance_pc(plx)
    abs_g = starmath.absolute_mag(mag, plx)
    report.stage("stars", len(ra))
    report.stage("nearest", f"{dist.min():.3f} pc; median {np.median(dist):.1f} pc; "
                 f"M from {abs_g.min():.2f} to {abs_g.max():.2f}; "
                 f"no BP-RP {int((~np.isfinite(colour)).sum())}")
    for i in np.argsort(dist)[:8]:
        report.stage("  near", f"{'Gaia' if source[i] == adapter.SOURCE_GAIA_DR3 else 'Hipparcos'} "
                     f"RA {ra[i]:.4f} Dec {dec[i]:.4f} {dist[i]:.3f} pc m {mag[i]:.2f} M {abs_g[i]:.2f}")
    validate(report, ra, dec, dist, abs_g, args.sample)
    report.gate()

    lattice = adapter.quantize(starmath.positions_pc(ra, dec, plx), LATTICE_CENTER, LATTICE_STEP_PC)
    cls = adapter.cls_words(adapter.KIND_STAR, source)
    attrs = {"abs_g": starmath.encode("abs_g", abs_g), "bp_rp": starmath.encode("bp_rp", colour)}
    out = adapter.out_dir()
    entry = adapter.write_upc(
        out / f"{LAYER}_t0.upc", layer=LAYER, tier=0, fraction=None, unit=adapter.UNIT_PC,
        origin=adapter.ORIGIN_SSB, center=LATTICE_CENTER, step=LATTICE_STEP_PC, lattice=lattice, cls=cls,
        u8_attrs=attrs, attr_scales=starmath.ATTR_SCALES,
        source=f"Gaia DR3 via {gaia.SERVICES[service].name} ({GAIA_WHERE}); Hipparcos new reduction via HEASARC ({HIP_WHERE})",
        license="CC BY-SA 3.0 IGO", credit_ids=["gaia_dr3", "hipparcos"], build=adapter.build_id())
    report.stage(f"wrote {entry['path']}", f"{entry['count']:,} stars, {entry['bytes']:,} bytes "
                 f"({entry['bytes'] / entry['count']:.2f} B/star), sha256 {entry['sha256'][:16]}...")
    adapter.write_manifest_fragment(out, LAYER, files=[entry], credits=CREDITS, accuracy={LAYER: ACCURACY},
                                    attr_blocks=ATTR_BLOCKS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
