"""Builder: the Milky Way and Andromeda star layers (decisions 23, 38, 42).

Writes the four layers of FORMATS.md section 2a into $UNIVERSE_OUT, with a
manifest fragment (manifest-galaxy.json) for gather/assemble:

  milkyway_stars   real: Gaia DR3 beyond the 100 pc of stars_near, best
                   measured and brightest (galaxy_mw.py)
  andromeda_stars  real: the brightest stars of the Andromeda survey at their
                   measured sky positions, depth modelled (galaxy_m31.py)
  milkyway_sim     simulated: a cited structural model, only where the real
  andromeda_sim    stars are incomplete (galaxy_sim.py, galaxy_params.py)

  python tools/universe/builders/galaxy.py --sample      (one sky patch, small counts)
  python tools/universe/builders/galaxy.py               (the full build)
  python tools/universe/builders/galaxy.py --skip m31    (the Milky Way layers only)

--skip m31 is the caller's explicit choice to leave Andromeda out (e.g. while
its survey's server does not answer): andromeda_stars and andromeda_sim are
not built, not written and not named in the manifest fragment, and neither
are their credits or accuracy sentences; the fragment's notes say what was
skipped. Without it a failed Andromeda fetch still stops the whole build.

Counts (decision 23: about one million real stars, the rest simulated) are
the constants below; more real stars later = a larger REAL count, the same
files and format. Nothing is written unless every check passes.
"""

from __future__ import annotations

import argparse
import sys

import numpy as np

from tools.universe import regions, upc
from tools.universe.builders import galaxy_m31, galaxy_mw, galaxy_params, galaxy_sim
from tools.universe.builders.galaxy_geometry import InclinedDisc
from tools.universe.builders.nearby import adapter, gaia, starmath
from tools.universe.builders.nearby.report import Report
from tools.universe.contract import GALAXY_BUDGET, GALAXY_COMPONENTS, GALAXY_SCALES

STEP_PC = 1.0
# The Milky Way layers' lattice centre: the Galactic centre direction of the IAU Galactic
# frame (frames.GALACTIC_CENTRE_RADEC) at 8.2 kpc. Only a lattice origin: the Galactic
# centre's measured place is in galaxy_params.
MW_CENTRE_PC = 8200.0

# milkyway_stars: count and tiers (tier 0 is the light overview loaded with the map).
MW_REAL = 800_000
MW_TIERS = (20_000, 80_000, 200_000, 500_000)
MW_G_LIMIT = 11.0             # the query's faint limit; the count cut lands brighter
MW_SAMPLE = (4_000, (500, 1_500, 2_000))
MW_COUNT_RANGE = (700_000, 800_000)

# andromeda_stars: the brightest PHAT stars (the query limit leaves room for the cuts).
M31_REAL = 200_000
M31_TIERS = (7_000, 50_000, 143_000)
M31_F814W_LIMIT = 21.5
M31_SAMPLE = (3_000, (300, 2_700))
M31_COUNT_RANGE = (150_000, 200_000)
BAND = "hst_acs_f814w_vega"
COLOUR_SYSTEM = "hst_acs_f475w_minus_f814w_vega"
PHAT_LICENSE = "Public (MAST HLSP 10.17909/T91S30), with citation of Dalcanton et al. 2012 and Williams et al. 2014"

# Simulated layers: the Milky Way's point count is set by the size budget; Andromeda's
# follows from PHAT's measured density.
MW_SIM = 2_000_000
MW_SIM_TIERS = (15_000, 300_000, 1_685_000)
MW_SIM_SAMPLE = (20_000, (1_000, 19_000))
M31_SIM_TIERS = (8_000, 150_000, 400_000)
M31_SIM_SAMPLE = (500, 10_000)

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
}
CREDITS["phat"] = {
    "short": "PHAT (Hubble)",
    "text": ("Andromeda's stars: the Panchromatic Hubble Andromeda Treasury (Dalcanton et al. 2012, ApJS 200, 18; "
             "photometry Williams et al. 2014, ApJS 215, 9), NASA/ESA Hubble Space Telescope, MAST HLSP "
             "doi:10.17909/T91S30, served by NOIRLab's Astro Data Lab."),
    "url": "https://archive.stsci.edu/hlsp/phat",
    "license": PHAT_LICENSE,
}
CREDITS["simulated"] = {
    "short": "Simulated",
    "text": ("Simulated: drawn from a model where nothing has been measured. Not real objects."),
    "url": None,
    "license": "CC0-1.0",
}
MODELS_MW = ("Simulated stars of the Milky Way drawn from the stellar discs and bulge of McMillan 2017 (MNRAS 465, 76) "
             "as implemented in galpy (Bovy 2015, ApJS 216, 29), placed with astropy's Galactocentric frame")
MODELS_M31 = ("Andromeda's from its measured PHAT stars, oriented by RC3 (de Vaucouleurs et al. 1991) and placed at the "
              "Local Volume Database distance (Pace 2025; Savino et al. 2022)")
CREDITS["galaxy_models"] = {
    "short": "Galaxy models",
    "text": f"{MODELS_MW}; {MODELS_M31}.",
    "url": None,
    "license": "CC0-1.0",
}
ACCURACY = {
    "milkyway_stars": ("Real stars at the distances their Gaia parallaxes give, each selected by Gaia as good to better than 10 percent: "
                       "the brightest well-measured stars beyond 326 light-years. Dust makes the distant ones look "
                       "fainter and redder than they are."),
    "milkyway_sim": ("Simulated: stars drawn from a published model of our Galaxy's discs and bulge where no star is "
                     "measured here. Not real stars; the bar and spiral arms are not drawn."),
    "andromeda_stars": ("Real stars at their measured places on the sky; how far each lies in front of or behind the "
                        "disc is modelled. Hubble measured about a third of the disc."),
    "andromeda_sim": ("Simulated: stars filling the two thirds of Andromeda's disc Hubble did not measure, at the "
                      "density it measured. Not real stars."),
}
# Known naked-eye stars that belong to stars_bright and must not be repeated here (H7).
NAKED_EYE = {"Rigel": (78.6345, -8.2016), "Deneb": (310.3580, 45.2803), "Antares": (247.3519, -26.4320)}


# What --skip leaves out: its layers and the credits only they use.
SKIPPABLE = {"m31": {"name": "Andromeda (M31)", "layers": ("andromeda_stars", "andromeda_sim"), "credits": ("phat",)}}


def manifest_parts(skip) -> tuple[dict, dict, dict | None]:
    """Credits, accuracy sentences and notes of the fragment, with nothing of a skipped galaxy."""
    credits = {k: dict(v) for k, v in CREDITS.items()}
    accuracy = dict(ACCURACY)
    skipped = {}
    for key in sorted(set(skip)):
        what = SKIPPABLE[key]
        for cid in what["credits"]:
            credits.pop(cid, None)
        for layer in what["layers"]:
            accuracy.pop(layer, None)
        skipped[key] = {"galaxy": what["name"], "layers": list(what["layers"]),
                        "why": f"left out on request (--skip {key}); no file of these layers is written"}
    if "m31" in skipped:
        credits["galaxy_models"]["text"] = f"{MODELS_MW}."
    return credits, accuracy, ({"skipped": skipped} if skipped else None)


def mw_centre() -> tuple:
    from tools.universe import frames
    return tuple(float(x) for x in frames.radec_to_xyz(*frames.GALACTIC_CENTRE_RADEC, MW_CENTRE_PC))


def build_milkyway_stars(report: Report, *, sample: bool, services, out) -> dict:
    cache = adapter.cache_dir()
    count, tiers = MW_SAMPLE if sample else (MW_REAL, MW_TIERS)
    g, service, where = galaxy_mw.fetch(MW_G_LIMIT, cache=cache, services=services, sample=sample, log=report.log)
    report.stage(f"Gaia DR3 rows from {gaia.SERVICES[service].name} ({where})", len(g["source_id"]))
    hip = galaxy_mw.naked_eye_hipparcos(cache=cache, sample_condition=None)
    report.stage("Hipparcos naked-eye rows (stars_bright's selection)", len(hip["ra"]))
    rows, dropped = galaxy_mw.select(g, hip, count)
    for label, n in dropped.items():
        report.stage(f"left out: {label}", n)
    s = galaxy_mw.physical(rows)
    n = len(s["dist"])
    g_last = float(s["g"][-1])
    report.stage("milkyway_stars", f"{n:,} stars, G {s['g'][0]:.2f} to {g_last:.3f}; distance median "
                 f"{np.median(s['dist']):.0f} pc, 99th percentile {np.percentile(s['dist'], 99):.0f} pc, max "
                 f"{s['dist'].max():.0f} pc; M_G {s['abs_g'].min():.2f} to {s['abs_g'].max():.2f}; "
                 f"no BP-RP {int((~np.isfinite(s['bp_rp'])).sum())}")
    lo, hi = (min(count, 100), count) if sample else MW_COUNT_RANGE
    report.check("star count in range", lo <= n <= hi, f"{n:,} in [{lo:,}, {hi:,}]")
    report.check("every star beyond 100 pc", bool(s["dist"].min() >= 100.0), f"min {s['dist'].min():.2f} pc")
    report.check("every parallax better than 10 percent (selected on parallax_over_error > 10)",
                 *galaxy_mw.parallax_quality(rows))
    # The service applied ruwe < 1.4 exactly; its CSV prints values rounded, so 1.39996 reads as 1.4.
    report.check("every RUWE below 1.4 (as printed)", bool((rows["ruwe"] <= 1.4).all()),
                 f"max {np.nanmax(rows['ruwe']):.5f}, missing {int(np.isnan(rows['ruwe']).sum())}")
    scale = GALAXY_SCALES["abs_g"]
    inside = (s["abs_g"] >= scale["min"]) & (s["abs_g"] <= scale["max"])
    report.check("every M_G inside the abs_g block", bool(inside.all()), f"{int((~inside).sum())} outside")
    centre = np.asarray(mw_centre())
    reach = float(np.abs(s["xyz"] - centre).max())
    report.check("every star inside the lattice", reach < 32767 * STEP_PC, f"{reach:.0f} pc from the centre")
    if not sample:
        for name, (ra, dec) in NAKED_EYE.items():
            near = starmath.angular_sep_deg(ra, dec, rows["ra"], rows["dec"]) < 60 / 3600
            report.check(f"{name} (stars_bright) not repeated", not bool((near & (s["g"] < 3)).any()))
    report.gate()

    cls = upc.make_cls(np.full(n, upc.KIND["star"]), source=upc.SOURCE["gaia_dr3"])
    attrs = {"abs_g": upc.to_bins(s["abs_g"], GALAXY_SCALES["abs_g"]),
             "bp_rp": upc.to_bins(s["bp_rp"], GALAXY_SCALES["bp_rp"])}
    selection = (f"The {n:,} brightest Gaia DR3 stars (apparent G {s['g'][0]:.2f} to {g_last:.3f}) with a "
                 f"trustworthy distance: parallax known to better than 10 percent (parallax_over_error > 10) and "
                 f"a good astrometric fit (RUWE < 1.4); beyond the 100 pc of stars_near (parallax <= 10 mas) and "
                 f"less the naked-eye Hipparcos stars of stars_bright (rule H7). Ranked by apparent G, brightest "
                 f"first. Distance 1/parallax; M_G = G + 5 log10(parallax/100 mas) with no extinction correction; "
                 f"Gaia's parallax zero-point not corrected (Lindegren et al. 2021, A&A 649, A4). More stars: the "
                 f"same selection, fainter.")
    entries = regions.write_region_layer(
        out, layer="milkyway_stars", xyz=s["xyz"], tier_sizes=tiers, lattice=upc.Lattice(tuple(centre), STEP_PC),
        cls=cls, attrs=attrs, simulated=False, license="CC BY-SA 3.0 IGO", credit_ids=["gaia_dr3"],
        build=adapter.build_id(), source=f"Gaia DR3 via {gaia.SERVICES[service].name} ({where})",
        extra={"selection": selection})
    summarise(report, "milkyway_stars", entries)
    return {"entries": entries, "g_limit": g_last, "dist_p99": float(np.percentile(s["dist"], 99)),
            "abs_g": s["abs_g"], "bp_rp": s["bp_rp"]}


def build_andromeda_stars(report: Report, *, sample: bool, out) -> dict:
    cache = adapter.cache_dir()
    count, tiers = M31_SAMPLE if sample else (M31_REAL, M31_TIERS)
    lv = galaxy_params.m31_lvdb()
    rc3 = galaxy_params.m31_rc3(cache=cache)
    report.stage("M31 (LVDB, as the map draws it)", f"RA {lv['ra']}, Dec {lv['dec']}, {lv['dist_pc'] / 1000:.2f} kpc "
                 f"({lv['dist_ref']}; {lv['ref']}; published build {lv['build']})")
    report.stage("M31 (RC3 via HEASARC, NGC 224)", f"PA {rc3['position_angle']:g} deg, log R25 {rc3['log_r25']:g} "
                 f"(axis ratio {rc3['axis_ratio']:.3f}, thin-disc inclination {rc3['incl_deg']:.1f} deg), "
                 f"R25 {rc3['r25_arcmin']:.1f} arcmin")
    report.check("RC3 row is M31 (within 0.1 deg of the LVDB centre)",
                 float(starmath.angular_sep_deg(rc3["ra"], rc3["dec"], lv["ra"], lv["dec"])) < 0.1)
    disc = InclinedDisc(lv["ra"], lv["dec"], lv["dist_pc"], rc3["position_angle"], rc3["incl_deg"],
                        (rc3["position_angle"] + 270.0) % 360.0)
    phat, where = galaxy_m31.fetch_phat(M31_F814W_LIMIT, cache=cache, sample=sample)
    report.stage(f"PHAT rows from Data Lab {galaxy_m31.PHAT_TABLE} ({where})", len(phat["ra"]))
    gaia_rows = galaxy_m31.fetch_gaia_field(lv["ra"], lv["dec"], cache=cache)
    fg = galaxy_m31.foreground_mask(gaia_rows)
    report.stage(f"Gaia DR3 sources within {galaxy_m31.GAIA_RADIUS_DEG} deg of M31", f"{len(fg):,}, of which "
                 f"{int(fg.sum()):,} have parallax or proper motion above {galaxy_m31.FOREGROUND_SIGMA:g} sigma")
    rows, dropped = galaxy_m31.select(phat, galaxy_m31.match_foreground(phat, gaia_rows), count)
    for label, n in dropped.items():
        report.stage(f"left out: {label}", n)
    mu = galaxy_m31.distance_modulus(lv["dist_pc"])
    abs_mag = rows["f814w_vega"] - mu
    col = galaxy_m31.colour(rows)
    xyz, depth = disc.place(rows["ra"], rows["dec"])
    n = len(abs_mag)
    report.stage("andromeda_stars", f"{n:,} stars, F814W {rows['f814w_vega'][0]:.2f} to {rows['f814w_vega'][-1]:.3f} "
                 f"(M {abs_mag.min():.2f} to {abs_mag.max():.2f}, mu {mu:.3f}); depth {depth.min():.0f} to "
                 f"{depth.max():.0f} pc; no colour {int((~np.isfinite(col)).sum())}")
    lo, hi = (min(count, 100), count) if sample else M31_COUNT_RANGE
    report.check("star count in range", lo <= n <= hi, f"{n:,} in [{lo:,}, {hi:,}]")
    for name in ("abs_mag", "depth_pc"):
        values = abs_mag if name == "abs_mag" else depth
        s = GALAXY_SCALES[name]
        report.check(f"every {name} inside its block", bool(((values >= s["min"]) & (values <= s["max"])).all()),
                     f"{values.min():.1f} to {values.max():.1f}")
    sep = starmath.angular_sep_deg(lv["ra"], lv["dec"], rows["ra"], rows["dec"])
    report.check("every star within 2 deg of M31's centre", bool(sep.max() < 2.0), f"max {sep.max():.2f} deg")
    report.check("every star inside the lattice", bool(np.abs(xyz - disc.centre).max() < 32767 * STEP_PC))
    report.gate()

    cls = upc.make_cls(np.full(n, upc.KIND["star"]), source=upc.SOURCE["phat"])
    attrs = {"abs_mag": upc.to_bins(abs_mag, GALAXY_SCALES["abs_mag"]),
             "colour": upc.to_bins(col, GALAXY_SCALES["colour"]),
             "depth_pc": upc.to_bins(depth, GALAXY_SCALES["depth_pc"])}
    depth_model = andromeda_depth_model(lv, rc3)
    selection = (f"The {n:,} brightest stars in F814W (to {rows['f814w_vega'][-1]:.3f}, Vega) of the PHAT photometry "
                 f"(Williams et al. 2014, ApJS 215, 9) that pass its good-star criteria in F814W, counted once "
                 f"(inside_brick), less Milky Way foreground stars (a Gaia DR3 source within {galaxy_m31.MATCH_ARCSEC:g} "
                 f"arcsec with parallax or proper motion above {galaxy_m31.FOREGROUND_SIGMA:g} sigma). PHAT covers about "
                 f"a third of the disc (the north-east half of the major axis). Absolute magnitude = F814W - "
                 f"{mu:.3f} (M31's LVDB distance), no extinction correction; colour F475W - F814W where F475W also "
                 f"passes. More stars: the same selection, fainter.")
    extra = {"selection": selection, "depth": "modelled", "depth_model": depth_model, "band": BAND,
             "colour_system": COLOUR_SYSTEM}
    entries = regions.write_region_layer(
        out, layer="andromeda_stars", xyz=xyz, tier_sizes=tiers, lattice=upc.Lattice(tuple(disc.centre), STEP_PC),
        cls=cls, attrs=attrs, simulated=False, license=PHAT_LICENSE, credit_ids=["phat"],
        build=adapter.build_id(), source=f"PHAT (Data Lab {galaxy_m31.PHAT_TABLE}: {where})", extra=extra)
    summarise(report, "andromeda_stars", entries)
    return {"entries": entries, "disc": disc, "xyz": xyz, "abs_mag": abs_mag, "colour": col, "lv": lv, "rc3": rc3}


def andromeda_depth_model(lv: dict, rc3: dict) -> str:
    return (f"Modelled, not measured: each star is placed where its line of sight meets a thin disc through M31's "
            f"centre (RA {lv['ra']}, Dec {lv['dec']}, {lv['dist_pc'] / 1000:.2f} kpc: LVDB v1.1.3, distance "
            f"{lv['dist_ref']}), position angle {rc3['position_angle']:g} deg and inclination {rc3['incl_deg']:.1f} deg "
            f"(RC3, NGC 224: the major axis's position angle, and arccos of the axis ratio 10^-{rc3['log_r25']:g} for a "
            f"thin disc), the north-west side nearer to us. depth_pc is the distance along the line of sight beyond "
            f"(+) or in front of (-) M31's centre. Published kinematic inclinations are a few degrees higher; the "
            f"disc's real thickness is ignored.")


def build_milkyway_sim(report: Report, mw: dict, *, sample: bool, out) -> list:
    n_points, tiers = MW_SIM_SAMPLE if sample else (MW_SIM, MW_SIM_TIERS)
    sim = galaxy_sim.milkyway(n_points, mw, g_limit=mw["g_limit"], reach_pc=mw["dist_p99"])
    for label, value in sim["stats"].items():
        report.stage(f"milkyway_sim {label}", value if not isinstance(value, dict) else
                     ", ".join(f"{k} {v:,.3g}" for k, v in value.items()))
    n = len(sim["xyz"])
    centre = np.asarray(mw_centre())
    report.check("simulated stars drawn", n > 0.8 * n_points if not sample else n > 0, f"{n:,} of {n_points:,}")
    report.check("every simulated star inside the lattice", bool(np.abs(sim["xyz"] - centre).max() < 32767 * STEP_PC))
    report.check("nothing within 100 pc of the Sun", bool(np.linalg.norm(sim["xyz"], axis=1).min() > 100.0))
    report.gate()
    order = np.lexsort((np.arange(n), sim["abs_g"]))
    cls = upc.make_cls(np.full(n, upc.KIND["star"]), source=upc.SOURCE["simulated"])
    attrs = {"abs_g": upc.to_bins(sim["abs_g"][order], GALAXY_SCALES["abs_g"]),
             "bp_rp": upc.to_bins(sim["bp_rp"][order], GALAXY_SCALES["bp_rp"]), "comp": sim["comp"][order]}
    extra = {
        "selection": f"{n:,} simulated stars, ranked by absolute magnitude, brightest first.",
        "model": (f"SIMULATED, not measured. Positions drawn from the stellar part of {galaxy_params.MCMILLAN17_REF}: "
                  "thin disc (scale length 2.5 kpc, scale height 0.3 kpc), thick disc (3.02 kpc, 0.9 kpc) and an "
                  "axisymmetric bulge, points shared in proportion to their masses; placed with the "
                  f"{galaxy_params.ASTROPY_FRAME_REF}. Each star borrows the absolute magnitude and colour of a "
                  "random real milkyway_stars star (thick disc and bulge: only red ones, BP-RP > 1). Not drawn: "
                  "the bar, the spiral arms and the stellar halo."),
        "completeness": (f"Drawn only where the real stars are incomplete: never within 100 pc of the Sun "
                         f"(stars_near), and elsewhere only stars that, seen from the Sun without dust, are fainter "
                         f"than milkyway_stars' faint limit G = {mw['g_limit']:.3f} or farther than its reach "
                         f"({mw['dist_p99']:.0f} pc, the 99th percentile of its distances)."),
        "components": list(GALAXY_COMPONENTS), "seed": galaxy_sim.SEED}
    entries = regions.write_region_layer(
        out, layer="milkyway_sim", xyz=sim["xyz"][order], tier_sizes=tiers,
        lattice=upc.Lattice(tuple(centre), STEP_PC), cls=cls, attrs=attrs, simulated=True, license="CC0-1.0",
        credit_ids=["simulated", "galaxy_models"], build=adapter.build_id(),
        source="SIMULATED from a published structural model of the Milky Way (see model)", extra=extra)
    summarise(report, "milkyway_sim", entries)
    return entries


def build_andromeda_sim(report: Report, m31: dict, *, sample: bool, out) -> list:
    tiers = M31_SIM_SAMPLE if sample else M31_SIM_TIERS
    sim = galaxy_sim.andromeda(m31["disc"], m31["xyz"], m31["abs_mag"], m31["colour"])
    for label, value in sim["stats"].items():
        report.stage(f"andromeda_sim {label}", value)
    n = len(sim["xyz"])
    report.check("simulated stars drawn", n > 0, f"{n:,}")
    report.check("every simulated star inside the lattice",
                 bool(np.abs(sim["xyz"] - m31["disc"].centre).max() < 32767 * STEP_PC) if n else True)
    report.gate()
    order = np.lexsort((np.arange(n), sim["abs_mag"]))
    cls = upc.make_cls(np.full(n, upc.KIND["star"]), source=upc.SOURCE["simulated"])
    attrs = {"abs_mag": upc.to_bins(sim["abs_mag"][order], GALAXY_SCALES["abs_mag"]),
             "colour": upc.to_bins(sim["colour"][order], GALAXY_SCALES["colour"]), "comp": sim["comp"][order]}
    extra = {
        "selection": f"{n:,} simulated stars, ranked by absolute magnitude, brightest first.",
        "model": ("SIMULATED, not measured: Andromeda's measured PHAT stars made axisymmetric. The surface density of "
                  "andromeda_stars per 500 pc ring of the disc plane (the disc of depth_model) is measured where PHAT "
                  "looked, and the rest of each ring is filled at that density with stars that borrow the absolute "
                  "magnitude and colour of a random PHAT star of the same ring, on the disc's mid-plane."),
        "completeness": None,
        "components": list(GALAXY_COMPONENTS), "seed": galaxy_sim.SEED + 31,
        "depth": "modelled", "depth_model": andromeda_depth_model(m31["lv"], m31["rc3"]), "band": BAND,
        "colour_system": COLOUR_SYSTEM}
    extra["completeness"] = (f"Drawn only where PHAT did not look: no star in a sky cell (HEALPix order "
                             f"{galaxy_sim.COVER_ORDER}) holding a PHAT star, and no ring where PHAT covered less than "
                             f"{galaxy_sim.MIN_COVER:.0%} of the area.")
    entries = regions.write_region_layer(
        out, layer="andromeda_sim", xyz=sim["xyz"][order], tier_sizes=tiers,
        lattice=upc.Lattice(tuple(m31["disc"].centre), STEP_PC), cls=cls, attrs=attrs, simulated=True,
        license="CC0-1.0", credit_ids=["simulated", "galaxy_models"], build=adapter.build_id(),
        source="SIMULATED from Andromeda's measured PHAT stars (see model)", extra=extra)
    summarise(report, "andromeda_sim", entries)
    return entries


def summarise(report: Report, layer: str, entries: list) -> None:
    for tier in sorted({e["tier"] for e in entries}):
        mine = [e for e in entries if e["tier"] == tier]
        report.stage(f"  {layer} tier {tier}", f"{len(mine)} file(s), {sum(e['count'] for e in mine):,} points, "
                     f"{sum(e['bytes'] for e in mine):,} bytes")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sample", action="store_true", help="one sky patch and small counts")
    parser.add_argument("--gaia-service", choices=sorted(gaia.SERVICES), action="append",
                        help="Gaia services to try in order (default: irsa, then esa)")
    parser.add_argument("--skip", choices=sorted(SKIPPABLE), action="append", default=[],
                        help="leave a galaxy out on purpose: m31 builds the Milky Way layers only")
    args = parser.parse_args(argv)
    skip = sorted(set(args.skip))
    out = adapter.out_dir()
    report = Report("galaxy layers" + (" (sample)" if args.sample else "")
                    + "".join(f" (skipping {SKIPPABLE[k]['name']})" for k in skip))
    for key in skip:
        report.stage(f"skipped on request (--skip {key})", ", ".join(SKIPPABLE[key]["layers"]) + ": not built")
    mw = build_milkyway_stars(report, sample=args.sample, services=args.gaia_service or ["irsa", "esa"], out=out)
    layers = {"milkyway_stars": mw["entries"],
              "milkyway_sim": build_milkyway_sim(report, mw, sample=args.sample, out=out)}
    if "m31" not in skip:
        m31 = build_andromeda_stars(report, sample=args.sample, out=out)
        layers["andromeda_stars"] = m31["entries"]
        layers["andromeda_sim"] = build_andromeda_sim(report, m31, sample=args.sample, out=out)
    entries = [dict(e, layer=layer) for layer, mine in layers.items() for e in mine]
    total = sum(e["bytes"] for e in entries)
    t0 = [e for e in entries if e["tier"] == 0]
    real = sum(e["count"] for e in entries if e["layer"].endswith("_stars"))
    for layer, mine in layers.items():
        report.stage(layer, f"{len(mine)} files, {sum(e['count'] for e in mine):,} points, "
                     f"{sum(e['bytes'] for e in mine):,} bytes")
    report.stage(f"all {len(layers)} layers", f"{len(entries)} files, {total:,} bytes; real stars {real:,}; tier 0 "
                 f"{sum(e['count'] for e in t0):,} points, {sum(e['bytes'] for e in t0):,} bytes")
    report.check("within the size budget", total <= GALAXY_BUDGET["bytes"], f"{total:,} bytes")
    report.check("real stars within the budget", real <= GALAXY_BUDGET["real_stars"], f"{real:,}")
    report.check("tier 0 within budget", sum(e["bytes"] for e in t0) <= GALAXY_BUDGET["tier0_bytes"]
                 and sum(e["count"] for e in t0) <= GALAXY_BUDGET["tier0_points"])
    report.gate()
    credits, accuracy, notes = manifest_parts(skip)
    adapter.write_manifest_fragment(
        out, "galaxy", files=[{k: e[k] for k in ("layer", "path", "tier", "region", "count", "bytes", "sha256")}
                              for e in entries], credits=credits, accuracy=accuracy, notes=notes)
    return 0


if __name__ == "__main__":
    sys.exit(main())
