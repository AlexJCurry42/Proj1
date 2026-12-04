"""The fixture universe: a tiny, complete, deterministic build for tests.

    python -m tools.universe.make_fixture            # rewrite tests/fixtures/universe/
    python -m tools.universe.make_fixture --out DIR  # write somewhere else

It writes one small file of every kind a real build has, with every header
field and flag as the contract requires, so the engine can be developed and
tested before any real data exists. It is NOT data:

  * the galaxies, stars, model particles and asteroids are synthetic. They
    are generated from a seed with integer hashing (no random-number library),
    so the bytes are the same on every machine and Python version;
  * the few NAMED objects are real and sit at their real positions: five
    stars near the Sun, three globular clusters, the Magellanic Clouds, M31,
    M33, Andromeda I, eight galaxy clusters, six named structures, six
    landmarks, two spacecraft and seven small bodies. Their positions are
    correct to the precision the tests state; masses and mean anomalies are
    not, and each such value says so in its `ref`;
  * knots of synthetic galaxies are placed on the Coma, Virgo and Perseus
    clusters so that labels can be checked against the points beneath them.

meta.json carries "fixture": true, and the publish step of the build
workflow refuses a build that does.

This module is also a build stage (build(ctx)), which is how the workflow
and the tests exercise the whole pipeline end to end.
"""

import argparse
import math
import shutil
import struct
import sys
import zlib
from pathlib import Path

import numpy as np

from . import cosmo, frames, jsonlayer, meta, sbf, tiers, upc
from .contract import BUILD_RE, WEB_TIER_EDGES

SEED = 119
FIXTURE_VERSION = 1          # bump when the fixture's content is changed on purpose
BUILD = meta.build_id('20261203', {'fixture': f'seed {SEED}, version {FIXTURE_VERSION}'})
AS_OF = '2026-12-03'
NOTE = 'SYNTHETIC TEST FIXTURE, not survey data (tools/universe/make_fixture.py)'
REPO = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO / 'tests' / 'fixtures' / 'universe'
# The galaxy-model layers (make_fixture_galaxy.py) are written into a fixture of
# their own, the main fixture plus those layers, until the engine accepts them
# (js/universe/data.js, upc.js); then this switch puts them in the main fixture.
GALAXY_IN_MAIN_FIXTURE = False
GALAXY_FIXTURE_VERSION = 1
DEFAULT_GALAXY_OUT = REPO / 'tests' / 'fixtures' / 'universe-galaxy'
GALAXY_BUILD = meta.build_id('20261204', {'fixture': f'seed {SEED}, version {FIXTURE_VERSION}',
                                          'galaxy': f'version {GALAXY_FIXTURE_VERSION}'})
MAIN_STAGES = ['fixture', 'fixture_galaxy'] if GALAXY_IN_MAIN_FIXTURE else ['fixture']
LAND_MASK = REPO / 'assets' / 'earth_land.png'


# ------------------------------------------------------- determinism -------

def uni(n: int, name: str) -> np.ndarray:
    """n uniform numbers in [0, 1), a fixed function of (SEED, name, index)."""
    return tiers.uniform(np.arange(n, dtype=np.uint64), f'fixture/{SEED}/{name}')


def normal(n: int, name: str) -> np.ndarray:
    """n standard normal numbers (Box-Muller)."""
    return np.sqrt(-2.0 * np.log(1.0 - uni(n, name + '/r'))) * np.cos(2.0 * np.pi * uni(n, name + '/t'))


def normal3(n: int, name: str) -> np.ndarray:
    return np.stack([normal(n, f'{name}/{axis}') for axis in 'xyz'], axis=1)


def directions(n: int, name: str) -> np.ndarray:
    """n unit vectors, uniform on the sphere."""
    z = 2.0 * uni(n, name + '/z') - 1.0
    phi = 2.0 * np.pi * uni(n, name + '/phi')
    s = np.sqrt(1.0 - z * z)
    return np.stack([s * np.cos(phi), s * np.sin(phi), z], axis=1)


def r4(values) -> list:
    return jsonlayer.round_list(values, 4)


# ------------------------------------------------------------ the web ------

WEB_STEP_MPC = 0.5
REAL_DEPTH_MPC = 6950.0            # z = 3.5
FILL_FULL_MPC = 9632.0             # z = 10: the fill is at full density to here...
FILL_END_MPC = 10950.0             # ...and tapers to nothing at z = 20
FILL_FRACTIONS = WEB_TIER_EDGES[:4]    # the fill stops at f = 0.10, at the real web's edges

# Real clusters given a knot of synthetic galaxies: (ra, dec, Mpc, members).
KNOTS = {'coma': (194.95, 27.98, 102.2, 160), 'virgo': (187.706, 12.391, 16.5, 90),
         'perseus': (49.95, 41.51, 79.3, 110)}


def _web():
    """The master catalogue: positions (Mpc), cls fields and which points a
    survey 'measured'. Returns real and fill dicts of arrays."""
    k_seg = 260
    centre = directions(k_seg, 'seg/c') * (1000.0 * uni(k_seg, 'seg/r') ** (1 / 3))[:, None]
    axis = directions(k_seg, 'seg/d')
    half = 20.0 + 60.0 * uni(k_seg, 'seg/l')

    # A: the nearby web (r < ~1000 Mpc), clustered on filaments, with tags.
    n_a = 56000
    seg = (uni(n_a, 'a/seg') * k_seg).astype(np.int64)
    role = uni(n_a, 'a/role')
    along = (2.0 * uni(n_a, 'a/t') - 1.0) * half[seg]
    env = np.select([role < 0.15, role < 0.65, role < 0.85], [3, 2, 1], 0)
    spread = np.select([env == 3, env == 2, env == 1], [1.8, 2.5, 12.0], 0.0)
    along = np.where(env == 3, np.sign(along) * half[seg], along)          # nodes sit at filament ends
    pos_a = centre[seg] + axis[seg] * along[:, None] + normal3(n_a, 'a/n') * spread[:, None]
    loose = env == 0                                                       # void galaxies: anywhere
    pos_a[loose] = (directions(n_a, 'a/v') * (1000.0 * uni(n_a, 'a/vr') ** (1 / 3))[:, None])[loose]
    colour = uni(n_a, 'a/kind')
    kind_a = np.where(env == 3, np.where(colour < 0.8, 1, 0), np.select([colour < 0.35, colour < 0.9], [1, 2], 0))
    grouped_a = (env == 3) & (uni(n_a, 'a/g') < 0.5)

    # B: the deep catalogue (to z = 3.5): sparse, unclassified, quasars far out.
    n_b = 30000
    r_b = 1000.0 + (REAL_DEPTH_MPC - 1000.0) * uni(n_b, 'b/r') ** 0.7
    pos_b = directions(n_b, 'b/d') * r_b[:, None]
    colour = uni(n_b, 'b/kind')
    kind_b = np.where(r_b > 3500.0, np.where(colour < 0.8, 3, 2),
                      np.select([colour < 0.4, colour < 0.85, colour < 0.9], [1, 2, 0], 3))

    # C: beyond every survey, where only the fill exists; tapered to z = 20.
    n_c = 9000
    r_c = REAL_DEPTH_MPC + (FILL_END_MPC - REAL_DEPTH_MPC) * uni(n_c, 'c/r')
    keep = uni(n_c, 'c/keep') < np.clip((FILL_END_MPC - r_c) / (FILL_END_MPC - FILL_FULL_MPC), 0.0, 1.0)
    pos_c = (directions(n_c, 'c/d') * r_c[:, None])[keep]

    pos = np.concatenate([pos_a, pos_b, pos_c])
    n = len(pos)
    kind = np.concatenate([kind_a, kind_b, np.zeros(len(pos_c), dtype=np.int64)])
    r = np.linalg.norm(pos, axis=1)
    env = np.concatenate([env, np.full(n - n_a, -1)])
    env[r >= 1000.0] = -1                                  # not classified where sampling is sparse
    grouped = np.concatenate([grouped_a, np.zeros(n - n_a, dtype=bool)])

    # What a survey reached: a deep northern footprint and a shallow southern
    # one, both avoiding the plane of the Milky Way. Everything else is fill.
    _, dec, _ = frames.xyz_to_radec(pos)
    b = np.degrees(np.arcsin(np.clip(frames.to_frame(frames.ICRS_TO_GALACTIC, pos)[:, 2] / np.maximum(r, 1e-9), -1, 1)))
    clear = np.abs(b) > 10.0
    north, south = clear & (dec > -25.0) & (r <= REAL_DEPTH_MPC), clear & (dec <= -25.0) & (r <= 300.0)
    real = north | south
    pick = uni(n, 'web/source')
    source = np.full(n, upc.SOURCE['desi_dr1'])
    source[north & (pick < 0.15)] = upc.SOURCE['sdss_dr17']
    source[south] = upc.SOURCE['6dfgs']
    source[real & (r < 150.0) & (pick > 0.7)] = upc.SOURCE['2mrs']
    source[north & (kind == 3) & (r > 3500.0) & (pick > 0.7)] = upc.SOURCE['milliquas']
    u = uni(n, 'web/u')

    # Knots on real clusters (all inside the northern footprint).
    k_pos, k_kind = [], []
    for name, (ra, dec_k, dist, members) in KNOTS.items():
        k_pos.append(frames.radec_to_xyz(ra, dec_k, dist) + 1.5 * normal3(members, f'knot/{name}'))
        k_kind.append(np.where(uni(members, f'knot/{name}/k') < 0.85, 1, 0))
    k_pos, k_kind = np.concatenate(k_pos), np.concatenate(k_kind)
    k_u = uni(len(k_pos), 'knot/u')

    real_set = {
        'pos': np.concatenate([pos[real], k_pos]),
        'cls': np.concatenate([
            upc.make_cls(kind[real], source=source[real], env=env[real], group_compressed=grouped[real]),
            upc.make_cls(k_kind, source=upc.SOURCE['sdss_dr17'], env=3, group_compressed=True)]),
        'u': np.concatenate([u[real], k_u]),
    }
    fill_set = {
        'pos': pos[~real],
        'cls': upc.make_cls(kind[~real], source=upc.SOURCE_SIMULATED, env=env[~real]),
        'u': u[~real],
    }
    return real_set, fill_set


def _nr(pos, fraction_shipped: float) -> list:
    """meta.nr rows: [r_lo, r_hi, mean points per Mpc^3 over the whole shell at f = 1]."""
    r = np.linalg.norm(pos, axis=1)
    edges = np.arange(0.0, math.ceil(r.max() / 500.0) * 500.0 + 1.0, 500.0)
    counts, _ = np.histogram(r, edges)
    volume = 4.0 / 3.0 * np.pi * (edges[1:] ** 3 - edges[:-1] ** 3)
    return [[float(lo), float(hi), float(f'{c / fraction_shipped / v:.3e}')]
            for lo, hi, c, v in zip(edges[:-1], edges[1:], counts, volume)]


def _write_web(out: Path, build: str) -> dict:
    real, fill = _web()
    lattice = upc.Lattice((0.0, 0.0, 0.0), WEB_STEP_MPC)
    real_credits = ['desi_dr1', 'sdss_dr17', '6dfgs', '2mrs', 'milliquas']
    for layer, data, fractions, simulated, credit_ids in (
            ('web_real', real, WEB_TIER_EDGES, False, real_credits),
            ('web_fill', fill, FILL_FRACTIONS, True, ['simulated'])):
        tier = tiers.assign_tiers(data['u'], fractions)
        v = lattice.quantise(data['pos'])
        for k, interval in enumerate(tiers.tier_intervals(fractions)):
            m = tier == k
            upc.write_upc(out / f'{layer}_t{k}.upc', layer=layer, tier=k, fraction=interval, unit='Mpc',
                          origin='SSB', lattice=lattice, v=v[m], cls=data['cls'][m], simulated=simulated,
                          source=NOTE, license='CC0-1.0 (synthetic)', credit_ids=credit_ids, build=build)
    shipped = fill['u'] < FILL_FRACTIONS[-1]
    return {'web_real': _nr(real['pos'], 1.0), 'web_fill': _nr(fill['pos'][shipped], FILL_FRACTIONS[-1])}


# ------------------------------------------------------------- stars -------

# name, id, RA, Dec (ICRS, deg), parallax (mas), Gaia DR3 id, HIP, V, M_G, BP-RP, ref
STARS = (
    ('Proxima Centauri', 'proxima_centauri', 217.4289, -62.6795, 768.0665, '5853498713190525696', 70890,
     11.13, 13.38, 3.80, 'Gaia DR3'),
    ('Rigil Kentaurus (Alpha Centauri A)', 'rigil_kentaurus', 219.9021, -60.8340, 754.81, None, 71683,
     0.01, 4.3, None, 'Hipparcos, van Leeuwen 2007 (too bright for Gaia)'),
    ("Barnard's Star", 'barnards_star', 269.4521, 4.6934, 546.9759, '4472832130942575872', 87937,
     9.51, 11.88, 2.83, 'Gaia DR3'),
    ('Sirius', 'sirius', 101.2872, -16.7161, 379.21, None, 32349,
     -1.46, 1.4, None, 'Hipparcos, van Leeuwen 2007 (too bright for Gaia)'),
    ('Vega', 'vega', 279.2347, 38.7837, 130.23, None, 91262,
     0.03, 0.6, None, 'Hipparcos, van Leeuwen 2007 (too bright for Gaia)'),
)
STAR_STEP_PC = 0.004


def _write_stars(out: Path, build: str) -> None:
    n = 9000
    pos = directions(n, 'star/d') * (100.0 * uni(n, 'star/r') ** (1 / 3))[:, None]
    abs_g = np.clip(10.5 + 3.0 * normal(n, 'star/g'), -1.0, 17.0)
    bp_rp = np.clip(0.5 + 0.2 * (abs_g - 4.0) + 0.15 * normal(n, 'star/c'), -0.3, 4.4)
    bp_rp[uni(n, 'star/nocolour') < 0.03] = np.nan            # a few stars have no measured colour
    source = np.full(n, upc.SOURCE['gaia_dr3'])
    named = np.zeros(n, dtype=bool)

    real_pos = np.array([frames.radec_to_xyz(s[2], s[3], 1000.0 / s[4]) for s in STARS])
    pos = np.concatenate([real_pos, pos])
    abs_g = np.concatenate([[s[8] for s in STARS], abs_g])
    bp_rp = np.concatenate([[np.nan if s[9] is None else s[9] for s in STARS], bp_rp])
    source = np.concatenate([[upc.SOURCE['gaia_dr3' if s[5] else 'hipparcos'] for s in STARS], source])
    named = np.concatenate([np.ones(len(STARS), dtype=bool), named])

    lattice = upc.Lattice((0.0, 0.0, 0.0), STAR_STEP_PC)
    v = lattice.quantise(pos)
    cls = upc.make_cls(upc.KIND['star'], source=source)
    first = named | (abs_g < 8.0)                 # tier 0: every named star and every bright one
    for k, m in enumerate((first, ~first)):
        upc.write_upc(
            out / f'stars_near_t{k}.upc', layer='stars_near', tier=k, fraction=None, unit='pc', origin='SSB',
            lattice=lattice, v=v[m], cls=cls[m], simulated=False, source=NOTE,
            license='CC0-1.0 (synthetic)', credit_ids=['gaia_dr3', 'hipparcos'] if k == 0 else ['gaia_dr3'],
            build=build,
            attrs=[upc.Attr('abs_g', upc.to_bins(abs_g[m], upc.SCALE_ABS_G)),
                   upc.Attr('bp_rp', upc.to_bins(bp_rp[m], upc.SCALE_BP_RP))],
            extra={'attr_scales': {'abs_g': upc.SCALE_ABS_G, 'bp_rp': upc.SCALE_BP_RP}})

    items = []
    for name, key, ra, dec, parallax, gaia, hip, mag_v, _, _, ref in STARS:
        dist = round(1000.0 / parallax, 4)
        items.append({'id': f'star:{key}', 'name': name, 'ra': ra, 'dec': dec, 'dist_pc': dist,
                      'xyz_pc': r4(frames.radec_to_xyz(ra, dec, dist)), 'gaia_dr3': gaia, 'hip': hip,
                      'mag_v': mag_v, 'ref': ref})
    items.sort(key=lambda it: it['dist_pc'])
    jsonlayer.write_layer(out / 'stars_named.json', 'stars_named', items, source='Real stars at their '
                          'measured positions (J2000 directions, parallax distances). ' + NOTE,
                          license='CC BY-SA 3.0 IGO (Gaia), fixture', credit_ids=['gaia_dr3', 'hipparcos'],
                          build=build)


# --------------------------------------------------------- Milky Way -------

R0_PC = 8200.0               # Sun to Galactic centre (GRAVITY)
Z_SUN_PC = 20.8              # Sun above the mid-plane (Bennett & Bovy 2019)
BAR_ANGLE_DEG = 27.0         # bar's long axis against the Sun-centre line (Wegg et al. 2015)
MILKYWAY_STEP_PC = 1.2
# Real globular clusters: name, RA, Dec, distance (pc). Harris catalogue values.
GLOBULARS = (('47 Tucanae', 6.0224, -72.0814, 4500.0), ('Omega Centauri', 201.697, -47.4795, 5400.0),
             ('M13', 250.4235, 36.4613, 7400.0))


def _write_milkyway(out: Path, build: str) -> None:
    n = 16000
    which = uni(n, 'mw/comp')
    comp = np.select([which < 0.60, which < 0.72, which < 0.82, which < 0.95], [0, 1, 2, 3], 4)
    phi = 2.0 * np.pi * uni(n, 'mw/phi')
    radius = np.minimum(-np.log(1.0 - uni(n, 'mw/R')) * np.where(comp == 1, 2000.0, 2600.0), 20000.0)
    height = np.where(comp == 1, 900.0, 300.0) * -np.log(1.0 - uni(n, 'mw/z')) * np.sign(uni(n, 'mw/zs') - 0.5)
    # Spiral arms: two logarithmic arms of 12 degrees pitch, 400 pc wide.
    arm = comp == 3
    radius[arm] = 3500.0 + 11000.0 * uni(n, 'mw/armR')[arm]
    phi[arm] = (np.log(radius[arm] / 3500.0) / math.tan(math.radians(12.0))
                + np.pi * (uni(n, 'mw/arm') < 0.5)[arm] + (400.0 * normal(n, 'mw/armw')[arm]) / radius[arm])
    gc = np.stack([radius * np.cos(phi), radius * np.sin(phi), height], axis=1)   # Galactocentric, pc
    # Bar: an elongated Gaussian whose near end lies at positive Galactic longitude.
    bar = comp == 2
    t = math.radians(BAR_ANGLE_DEG)
    long_axis, short_axis = np.array([-math.cos(t), math.sin(t), 0.0]), np.array([math.sin(t), math.cos(t), 0.0])
    g = normal3(n, 'mw/bar')[bar]
    gc[bar] = g[:, :1] * 2000.0 * long_axis + g[:, 1:2] * 700.0 * short_axis + g[:, 2:] * [0.0, 0.0, 500.0]
    # Halo: density falling as r^-3.5 between 1 and 28 kpc.
    halo = comp == 4
    lo, hi = 1000.0 ** -0.5, 28000.0 ** -0.5
    gc[halo] = (directions(n, 'mw/halo') * ((lo + (hi - lo) * uni(n, 'mw/hr')) ** -2.0)[:, None])[halo]
    # Galactocentric -> Galactic axes with the Sun at the origin -> ICRS.
    galactic = gc + [R0_PC, 0.0, -Z_SUN_PC]
    pos = frames.from_frame(frames.ICRS_TO_GALACTIC, galactic)
    cls = upc.make_cls(np.full(n, upc.KIND['model_particle']), source=upc.SOURCE['model'])

    g_pos = np.array([frames.radec_to_xyz(ra, dec, dist) for _, ra, dec, dist in GLOBULARS])
    g_cls = upc.make_cls(np.full(len(GLOBULARS), upc.KIND['star_cluster']), source=upc.SOURCE['lvdb'],
                         distance_independent=True)
    lattice = upc.Lattice((0.0, 0.0, 0.0), MILKYWAY_STEP_PC)
    upc.write_upc(
        out / 'milkyway_model.upc', layer='milkyway_model', tier=0, fraction=(0.0, 1.0), unit='pc',
        origin='SSB', lattice=lattice, v=lattice.quantise(np.concatenate([pos, g_pos])),
        cls=np.concatenate([cls, g_cls]), simulated=False,
        source='A particle model of the Milky Way plus three real globular clusters. ' + NOTE,
        license='CC0-1.0 (synthetic)', credit_ids=['model', 'lvdb'], build=build,
        attrs=[upc.Attr('comp', np.concatenate([comp, np.full(len(GLOBULARS), 5)]).astype(np.uint8))],
        extra={'schematic': True, 'components': list(upc.MILKYWAY_COMPONENTS)})


# ------------------------------------------------------ small bodies -------

EPOCH_TDB_JD = 2461200.5
# name, class, a (AU), e, i, node, peri (deg), H. Approximate published elements.
NAMED_BODIES = (
    ('1 Ceres', 'main_belt', 2.766, 0.0797, 10.59, 80.25, 73.4, 3.3),
    ('134340 Pluto', 'resonant_tno', 39.59, 0.2518, 17.15, 110.29, 113.7, -0.4),
    ('136199 Eris', 'scattered_detached', 67.9, 0.436, 44.0, 36.0, 151.6, -1.2),
    ('90377 Sedna', 'showcase', 506.0, 0.8496, 11.93, 144.2, 311.3, 1.5),
    ('1P/Halley', 'showcase', 17.93, 0.9679, 162.19, 59.1, 112.2, 5.5),
    ('101955 Bennu', 'showcase', 1.126, 0.2037, 6.03, 2.06, 66.2, 20.2),
    ('486958 Arrokoth', 'showcase', 44.58, 0.0419, 2.45, 159.0, 174.4, 11.0),
)
# class, how many, a range (AU), typical e, typical i (deg), H range
BELTS = (('main_belt', 2000, 2.1, 3.3, 0.14, 8.0, 8.0, 15.0), ('neo', 100, 0.8, 2.5, 0.40, 12.0, 14.0, 22.0),
         ('jupiter_trojan', 150, 5.1, 5.3, 0.07, 12.0, 8.0, 14.0), ('hilda', 50, 3.9, 4.05, 0.15, 8.0, 9.0, 15.0),
         ('centaur', 30, 8.0, 28.0, 0.30, 15.0, 7.0, 13.0), ('classical_kbo', 300, 42.0, 47.0, 0.06, 4.0, 4.0, 9.0),
         ('resonant_tno', 100, 39.2, 39.7, 0.20, 10.0, 5.0, 9.0),
         ('scattered_detached', 100, 50.0, 150.0, 0.45, 20.0, 3.0, 9.0))


def _write_smallbodies(out: Path, build: str) -> None:
    cols = {k: [] for k in ('a', 'e', 'inc_deg', 'node_deg', 'peri_deg', 'M_deg', 'H', 'cls')}
    for name, n, a_lo, a_hi, e_typ, i_typ, h_lo, h_hi in BELTS:
        tag = f'sb/{name}'
        cols['a'].append(a_lo + (a_hi - a_lo) * uni(n, tag + '/a'))
        cols['e'].append(np.clip(e_typ * np.sqrt(-2.0 * np.log(1.0 - uni(n, tag + '/e'))) / 1.25, 0.0, 0.95))
        cols['inc_deg'].append(np.clip(i_typ * np.sqrt(-2.0 * np.log(1.0 - uni(n, tag + '/i'))) / 1.25, 0.0, 60.0))
        for key in ('node_deg', 'peri_deg', 'M_deg'):
            cols[key].append(360.0 * uni(n, f'{tag}/{key}'))
        h = h_lo + (h_hi - h_lo) * uni(n, tag + '/H') ** 0.5
        h[uni(n, tag + '/noH') < 0.01] = np.nan                    # a few bodies have no published H
        cols['H'].append(h)
        cols['cls'].append(np.full(n, sbf.CLASS[name]))
    count = sum(len(c) for c in cols['a'])
    names = {}
    for j, (name, cls, a, e, inc, node, peri, h) in enumerate(NAMED_BODIES):
        for key, value in (('a', a), ('e', e), ('inc_deg', inc), ('node_deg', node), ('peri_deg', peri),
                           ('M_deg', 360.0 * float(uni(1, f'sb/named/{name}')[0])), ('H', h),
                           ('cls', sbf.CLASS[cls])):
            cols[key].append(np.array([value]))
        names[count + j] = name
    sbf.write_sbf(out / 'smallbodies.bin', **{k: np.concatenate(v) for k, v in cols.items()},
                  epoch_tdb_jd=EPOCH_TDB_JD, names=names,
                  source='Synthetic belts, plus seven named bodies with their approximate published '
                         'a, e, i, node and perihelion; EVERY mean anomaly is invented. ' + NOTE,
                  license='CC0-1.0 (synthetic)', credit_ids=['jpl_ssd'], build=build)


# -------------------------------------------------------- spacecraft -------

def _sun_geocentric_icrs(jd: float) -> np.ndarray:
    """Low-precision Sun (Astronomical Almanac, 0.01 deg, 1e-4 AU), AU."""
    n = jd - 2451545.0
    g = math.radians((357.528 + 0.9856003 * n) % 360.0)
    lam = math.radians((280.460 + 0.9856474 * n + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g)) % 360.0)
    r = 1.00014 - 0.01671 * math.cos(g) - 0.00014 * math.cos(2 * g)
    eps = math.radians(frames.OBLIQUITY_J2000_DEG)
    return r * np.array([math.cos(lam), math.cos(eps) * math.sin(lam), math.sin(eps) * math.sin(lam)])


def _write_spacecraft(out: Path, build: str) -> None:
    epoch = 2461375.5                                    # 2026-12-01 00:00 TDB
    # Voyager 1: the geocentric Horizons vector quoted in DATA-DESIGN 2.2,
    # moved to the heliocentre (heliocentric = geocentric - Sun's geocentric).
    v1 = np.array([-32.60, -166.33, 36.16]) - _sun_geocentric_icrs(epoch)
    v2 = frames.radec_to_xyz(302.3, -59.2, 145.0)
    items = []
    for name, key, xyz, au_per_year, ref in (
            ('Voyager 1', 'voyager_1', v1, 3.57,
             'Position: JPL Horizons, 2026-12-01 (geocentric vector moved to the heliocentre with a '
             'low-precision Sun, good to 0.01 AU). Velocity: 3.57 AU per year taken as radial; approximate.'),
            ('Voyager 2', 'voyager_2', v2, 3.23,
             'Approximate (about 2 AU and 1 degree), not from Horizons; fixture only.')):
        velocity = xyz / np.linalg.norm(xyz) * au_per_year / 365.25
        items.append({'id': f'spacecraft:{key}', 'name': name, 'xyz_au': jsonlayer.round_list(xyz, 2),
                      'vxyz_au_per_day': jsonlayer.round_list(velocity, 6), 'ref': ref})
    jsonlayer.write_layer(out / 'spacecraft.json', 'spacecraft', items, epoch_tdb_jd=epoch,
                          source='Two real spacecraft at approximately their real positions. ' + NOTE,
                          license='Public domain (NASA/JPL), fixture', credit_ids=['jpl_ssd'], build=build)


# ---------------------------------------------------- curated layers -------

def _write_localvolume(out: Path, build: str) -> None:
    rows = (   # name, id, kind, ra, dec, kpc, err, method, ref, host, MV, rhalf', ellipticity, PA
        ('Large Magellanic Cloud', 'lmc', 'irregular', 80.8942, -69.7561, 49.59, [0.55, 0.55],
         'eclipsing binaries', '2019Natur.567..200P', 'MW', -18.1, None, None, None),
        ('Small Magellanic Cloud', 'smc', 'irregular', 13.1583, -72.8003, 62.44, [0.94, 0.94],
         'eclipsing binaries', '2020ApJ...904...13G', 'MW', -16.8, None, None, None),
        ('Andromeda I', 'andromeda_1', 'dwarf_spheroidal', 11.4167, 38.0408, 745.0, [24.0, 24.0],
         'TRGB', '2012AJ....144....4C', 'M31', -11.7, 3.2, 0.28, 30.0),
        ('Andromeda (M31)', 'm31', 'spiral', 10.6847, 41.2687, 761.0, [11.0, 11.0],
         'Cepheids', '2021ApJ...920...84L', 'M31', None, None, None, None),
        ('Triangulum (M33)', 'm33', 'spiral', 23.4621, 30.6599, 859.0, [27.0, 28.0],
         'compilation', '2014AJ....148...17D', 'M31', None, None, None, None),
    )
    items = [{'id': f'lvdb:{key}', 'name': name, 'kind': kind, 'ra': ra, 'dec': dec, 'dist_kpc': kpc,
              'dist_err_kpc': err, 'dist_method': method, 'dist_ref': ref, 'host': host, 'MV': mv,
              'rhalf_arcmin': rhalf, 'ellipticity': ell, 'pa_deg': pa,
              'xyz_Mpc': r4(frames.radec_to_xyz(ra, dec, kpc / 1000.0)),
              'ref': 'hand-entered for the fixture; MV approximate'}
             for name, key, kind, ra, dec, kpc, err, method, ref, host, mv, rhalf, ell, pa in rows]
    jsonlayer.write_layer(out / 'localvolume.json', 'localvolume', items,
                          source='Five real Local Group galaxies with published distances. ' + NOTE,
                          license='CC0-1.0', credit_ids=['lvdb'], build=build)


def _write_clusters(out: Path, build: str) -> None:
    approx = 'approximate literature value, for ranking tests; fixture only'
    rows = (   # names, id, ra, dec, z, independent distance (Mpc, ref) or None, M500 1e14, catalogues
        (['Virgo Cluster', 'M87'], 'virgo', 187.706, 12.391, 0.0043, (16.5, 'Mei et al. 2007, ApJ 655, 144'),
         None, ['MCXC']),
        (['Fornax Cluster', 'Abell S373'], 'fornax', 54.62, -35.45, 0.0046,
         (20.0, 'Blakeslee et al. 2009, ApJ 694, 556'), None, ['Abell', 'MCXC']),
        (['Norma Cluster', 'Abell 3627'], 'norma', 243.9, -60.9, 0.0157, None, None, ['Abell', 'MCXC']),
        (['Perseus Cluster', 'Abell 426'], 'perseus', 49.95, 41.51, 0.0179, None, 6.1, ['Abell', 'MCXC']),
        (['Coma Cluster', 'Abell 1656'], 'coma', 194.95, 27.98, 0.0231, None, 7.2, ['Abell', 'PSZ2', 'MCXC']),
        (['Shapley core', 'Abell 3558'], 'shapley_core', 201.98, -31.50, 0.048, None, 4.8, ['Abell', 'PSZ2']),
        (['Bullet Cluster', '1E 0657-56'], 'bullet', 104.63, -55.95, 0.296, None, 13.1, ['PSZ2', 'SPT']),
        (['El Gordo', 'ACT-CL J0102-4915'], 'el_gordo', 15.72, -49.25, 0.870, None, 10.8, ['ACT-DR5', 'SPT']),
    )
    items = []
    for names, key, ra, dec, z, independent, mass, catalogs in rows:
        dc = independent[0] if independent else round(cosmo.comoving_distance(z), 1)
        items.append({'id': f'cluster:{key}', 'names': names, 'ra': ra, 'dec': dec, 'z': z,
                      'z_kind': 'spectroscopic', 'dc_Mpc': dc, 'dist_ref': independent[1] if independent else None,
                      'M500_1e14Msun': mass, 'M500_ref': approx if mass else None, 'catalogs': catalogs,
                      'xyz_Mpc': r4(frames.radec_to_xyz(ra, dec, dc))})
    items.sort(key=lambda it: it['dc_Mpc'])
    jsonlayer.write_layer(out / 'clusters.json', 'clusters', items,
                          source='Eight real clusters at their real positions; masses approximate. ' + NOTE,
                          license='CC0-1.0', credit_ids=['curated'], build=build)


def _write_structures(out: Path, build: str) -> None:
    def centre(ra, dec, dc):
        return {'ra': round(float(ra), 4), 'dec': round(float(dec), 4), 'dc_Mpc': round(float(dc), 1)}

    laniakea = frames.frame_lonlat_to_radec(frames.ICRS_TO_GALACTIC, 307.0, 9.0)
    vela = frames.frame_lonlat_to_radec(frames.ICRS_TO_GALACTIC, 272.0, 0.0)
    wall_dc = round(cosmo.comoving_distance(0.073), 1)
    shapley_dc = round(cosmo.comoving_distance(0.048), 1)
    rows = (   # id, name, type, status, centre, shape, extent note, refs, blurb
        ('laniakea', 'Laniakea', 'basin', 'model-derived', centre(*laniakea, 70.0),
         {'kind': 'sphere', 'radius_Mpc': 80.0},
         'approximate; the boundary depends on the model of galaxy motions',
         ['Tully et al. 2014, Nature 513, 71'],
         'The basin of attraction our Galaxy belongs to: galaxies inside it flow toward the same region.'),
        ('bootes_void', 'Boötes Void', 'void', 'established',
         centre(222.5, 46.0, cosmo.comoving_distance(0.05)), {'kind': 'sphere', 'radius_Mpc': 40.0},
         'approximate; about 250 million light-years across',
         ['Kirshner et al. 1981, ApJL 248, L57'],
         'One of the largest known voids: a region with very few galaxies.'),
        ('sloan_great_wall', 'Sloan Great Wall', 'wall', 'established', centre(180.0, 0.0, wall_dc),
         {'kind': 'polyline', 'points_xyz_Mpc': [r4(frames.radec_to_xyz(ra, 0.0, wall_dc))
                                                 for ra in (142.5, 161.25, 180.0, 198.75, 217.5)]},
         'approximate; about 1.4 billion light-years long',
         ['Gott et al. 2005, ApJ 624, 463'],
         'A wall of galaxies over a billion light-years long. Whether it is one bound structure is debated.'),
        ('shapley', 'Shapley Supercluster', 'supercluster', 'established', centre(201.98, -31.50, shapley_dc),
         {'kind': 'ellipsoid', 'axes_Mpc': [25.0, 20.0, 15.0],
          'rot': [jsonlayer.round_list(row, 8) for row in frames.sky_basis(201.98, -31.50)]},
         'approximate; the dense core only',
         ['Raychaudhury 1989, Nature 342, 251'],
         'The largest concentration of galaxies in the nearby universe.'),
        ('vela', 'Vela Supercluster', 'supercluster', 'single-study',
         centre(*vela, cosmo.comoving_distance(0.06)), {'kind': 'sphere', 'radius_Mpc': 57.0},
         'approximate; mostly hidden behind the Milky Way',
         ['Kraan-Korteweg et al. 2017, MNRAS 466, L29'],
         'A supercluster found behind the dust of the Milky Way. Reported in one study so far.'),
        ('huge_lqg', 'Huge Large Quasar Group', 'group', 'debated',
         centre(164.0, 14.0, cosmo.comoving_distance(1.27)), {'kind': 'sphere', 'radius_Mpc': 250.0},
         'approximate; its longest dimension is about 1,200 Mpc',
         ['Clowes et al. 2013, MNRAS 429, 2910', 'Nadathur 2013, MNRAS 434, 398'],
         'A group of 73 quasars. Whether it is a real structure or a chance pattern is disputed.'),
    )
    items = [{'id': f'structure:{key}', 'name': name, 'type': kind, 'status': status, 'center': c,
              'xyz_Mpc': r4(frames.radec_to_xyz(c['ra'], c['dec'], c['dc_Mpc'])), 'shape': shape,
              'extent_note': note, 'refs': refs, 'blurb': blurb}
             for key, name, kind, status, c, shape, note, refs, blurb in rows]
    jsonlayer.write_layer(out / 'structures.json', 'structures', items,
                          source='Six real named structures, one or more of each status. ' + NOTE,
                          license='CC0-1.0', credit_ids=['curated'], build=build)


def _write_landmarks(out: Path, build: str) -> None:
    rows = (   # id, name, category, record, z, z kind, ra, dec, position quality, refs, blurb
        ('mom_z14', 'MoM-z14', 'record', 'most distant spectroscopically confirmed galaxy', 14.44,
         'spectroscopic', 150.0935, 2.2733, 'published', ['Naidu et al. 2025, arXiv:2505.11263'],
         'A galaxy seen 280 million years after the Big Bang, measured with the James Webb Space Telescope.'),
        ('jades_gs_z14_0', 'JADES-GS-z14-0', 'famous', None, 14.32, 'spectroscopic', 53.0829, -27.8556,
         'from-designation', ['Carniani et al. 2024, Nature 633, 318'],
         'The most distant confirmed galaxy until 2025.'),
        ('grb_090429b', 'GRB 090429B', 'famous', None, 9.4, 'photometric', 210.667, 32.171, 'published',
         ['Cucchiara et al. 2011, ApJ 736, 7'],
         'A gamma-ray burst whose distance is estimated from its colours, not yet from a spectrum.'),
        ('grb_090423', 'GRB 090423', 'record', 'most distant gamma-ray burst with a measured spectrum', 8.2,
         'spectroscopic', 148.889, 18.149, 'published', ['Tanvir et al. 2009, Nature 461, 1254'],
         'The explosion of a star only 600 million years after the Big Bang.'),
        ('j0313_1806', 'Quasar J0313-1806', 'famous', None, 7.6423, 'spectroscopic', 48.4327, -18.1101,
         'published', ['Wang et al. 2021, ApJL 907, L1'],
         'A quasar powered by a black hole of 1.6 billion solar masses, 670 million years after the Big Bang.'),
        ('3c_273', '3C 273', 'famous', None, 0.158, 'spectroscopic', 187.2779, 2.0524, 'published',
         ['Schmidt 1963, Nature 197, 1040'],
         'The first quasar ever identified, and the brightest in our sky.'),
    )
    items = []
    for key, name, category, record, z, z_kind, ra, dec, quality, refs, blurb in rows:
        dc = round(cosmo.comoving_distance(z), 1)
        items.append({'id': f'landmark:{key}', 'name': name, 'category': category, 'record': record, 'z': z,
                      'z_kind': z_kind, 'ra': ra, 'dec': dec, 'pos_quality': quality, 'dc_Mpc': dc,
                      'lookback_Gyr': round(cosmo.lookback_time(z), 3),
                      'age_then_Myr': round(1000.0 * cosmo.age(z), 1), 'as_of': AS_OF, 'refs': refs,
                      'blurb': blurb, 'xyz_Mpc': r4(frames.radec_to_xyz(ra, dec, dc))})
    jsonlayer.write_layer(out / 'landmarks.json', 'landmarks', items,
                          source='Six real objects at their published positions and redshifts. ' + NOTE,
                          license='CC0-1.0', credit_ids=['curated'], build=build)


# --------------------------------------------------------- Earth image -----

def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))


def _stored_zlib(raw: bytes) -> bytes:
    """A zlib stream of stored (uncompressed) blocks: the same bytes from any
    zlib version, which a compressed stream is not."""
    out = bytearray(b'\x78\x01')
    for start in range(0, len(raw), 65535):
        block = raw[start:start + 65535]
        out += bytes([1 if start + 65535 >= len(raw) else 0]) + struct.pack('<HH', len(block), len(block) ^ 0xFFFF)
        out += block
    return bytes(out) + struct.pack('>I', zlib.adler32(raw))


def _write_earth(out: Path) -> None:
    """earth_color_128.png: the app's own land mask (Natural Earth, public
    domain) averaged down to 128 x 64 and tinted. Real coastlines, so the
    globe's orientation can be tested; column 0 is longitude -180, row 0 is
    latitude +90, as in assets/earth_land.png."""
    data = LAND_MASK.read_bytes()
    width, height, depth, colour, _, _, interlace = struct.unpack('>IIBBBBB', data[16:29])
    if data[:8] != b'\x89PNG\r\n\x1a\n' or (depth, colour, interlace) != (8, 0, 0):
        raise ValueError(f'{LAND_MASK} is not the 8-bit greyscale mask this tool expects')
    idat, p = b'', 8
    while p < len(data):
        length, tag = struct.unpack('>I4s', data[p:p + 8])
        if tag == b'IDAT':
            idat += data[p + 8:p + 8 + length]
        p += 12 + length
    rows = np.frombuffer(zlib.decompress(idat), dtype=np.uint8).reshape(height, width + 1)
    if rows[:, 0].any():
        raise ValueError(f'{LAND_MASK}: only unfiltered scanlines are supported')
    w, h = 128, 64
    land = rows[:, 1:].reshape(h, height // h, w, width // w).mean(axis=(1, 3)) / 255.0
    ocean, ground = np.array([16.0, 52.0, 110.0]), np.array([86.0, 125.0, 70.0])
    rgb = np.rint(ocean + land[..., None] * (ground - ocean)).astype(np.uint8)
    raw = b''.join(b'\0' + rgb[y].tobytes() for y in range(h))
    png = (b'\x89PNG\r\n\x1a\n' + _png_chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
           + _png_chunk(b'IDAT', _stored_zlib(raw)) + _png_chunk(b'IEND', b''))
    (out / 'earth_color_128.png').write_bytes(png)


# ----------------------------------------------------------- meta parts ----

def _credit(short, text, url, licence):
    return {'short': short, 'text': f'{text} (In this fixture the data are synthetic.)', 'url': url,
            'license': licence}


CREDITS = {
    'natural_earth': _credit('Natural Earth', 'Land outlines: Natural Earth, public domain.',
                             'https://www.naturalearthdata.com/', 'Public domain'),
    'jpl_ssd': _credit('NASA/JPL', 'Small bodies: NASA/JPL Small-Body Database; spacecraft: JPL Horizons.',
                       'https://ssd.jpl.nasa.gov/', 'Public domain (U.S. government work)'),
    'gaia_dr3': _credit('ESA Gaia DR3', 'This work has made use of data from the European Space Agency (ESA) '
                        'mission Gaia, processed by the Gaia Data Processing and Analysis Consortium (DPAC).',
                        'https://www.cosmos.esa.int/gaia', 'CC BY-SA 3.0 IGO'),
    'hipparcos': _credit('Hipparcos', 'Hipparcos, the new reduction: van Leeuwen 2007, A&A 474, 653.',
                         'https://www.cosmos.esa.int/web/hipparcos', 'ESA, with attribution'),
    'model': _credit('Milky Way model', 'A model built from published measurements of the Galaxy\'s structure '
                     '(Bland-Hawthorn & Gerhard 2016; Reid et al. 2019; Wegg et al. 2015).', None, 'CC0-1.0'),
    'lvdb': _credit('Local Volume Database', 'Local Volume Database: Pace 2024.',
                    'https://github.com/apace7/local_volume_database', 'CC0-1.0'),
    'desi_dr1': _credit('DESI DR1', 'DESI Data Release 1: DESI Collaboration 2025.',
                        'https://data.desi.lbl.gov/doc/releases/dr1/', 'CC BY 4.0'),
    'sdss_dr17': _credit('SDSS DR17', 'Sloan Digital Sky Survey DR17: Abdurro\'uf et al. 2022.',
                         'https://www.sdss.org/dr17/', 'Public, with acknowledgement'),
    '6dfgs': _credit('6dFGS', '6dF Galaxy Survey DR3: Jones et al. 2009.', None, 'With citation'),
    '2mrs': _credit('2MRS', '2MASS Redshift Survey: Huchra et al. 2012. Derived positions.', None, 'With citation'),
    'milliquas': _credit('Milliquas', 'Million Quasars catalogue v8: Flesch 2023.', 'https://quasars.org/',
                         'With citation'),
    'simulated': _credit('Simulated', 'Simulated: what the standard cosmological model predicts where no '
                         'survey has looked. Not real galaxies.', None, 'CC0-1.0'),
    'curated': _credit('Curated from the literature', 'Positions and redshifts from the references given '
                       'with each object.', None, 'CC0-1.0'),
}

ACCURACY = {
    'earth_color': 'A cloud-free picture of Earth; the coastlines are real.',
    'smallbodies': 'Computed from each body\'s measured orbit; good to a fraction of a degree near the date of the orbit.',
    'spacecraft': 'From NASA\'s published trajectories, extended in a straight line from the last update.',
    'stars_near': 'Distances from Gaia parallaxes, good to better than 1% within 100 parsecs.',
    'stars_named': 'Distances from measured parallaxes.',
    'milkyway_model': 'A model of our Galaxy built from measurements. Nobody has photographed the Milky Way from outside.',
    'localvolume': 'Distances measured from stars of known brightness, typically good to 5%.',
    'web_real': 'Each galaxy\'s distance comes from its measured redshift; uncertain by a few million light-years.',
    'web_fill': 'Simulated: what the standard cosmological model predicts where no survey has looked. Not real galaxies.',
    'clusters': 'Cluster distances from redshift; masses are estimates.',
    'structures': 'Extents are approximate; see each structure\'s status.',
    'landmarks': 'Distances from the measured redshift under the standard cosmological model.',
}


def _anchors() -> list:
    dc = cosmo.comoving_distance
    c = cosmo.summary()
    rows = (('earth', 'Earth', 6371.0, 'km'), ('moon', 'Moon', 384400.0, 'km'), ('sun', 'Sun', 1.0, 'AU'),
            ('neptune', 'Neptune', 30.1, 'AU'), ('heliopause', 'Heliopause', 120.0, 'AU'),
            ('voyager_1', 'Voyager 1', 173.0, 'AU'), ('oort_cloud', 'Oort cloud (outer edge)', 100000.0, 'AU'),
            ('proxima', 'Proxima Centauri', 1.302, 'pc'), ('stars_100pc', 'Nearby stars', 100.0, 'pc'),
            ('galactic_centre', 'Centre of the Milky Way', 8200.0, 'pc'),
            ('lmc', 'Large Magellanic Cloud', 49590.0, 'pc'), ('m31', 'Andromeda (M31)', 0.761, 'Mpc'),
            ('virgo', 'Virgo Cluster', 16.5, 'Mpc'), ('coma', 'Coma Cluster', round(dc(0.0231), 1), 'Mpc'),
            ('sloan_great_wall', 'Sloan Great Wall', round(dc(0.073), 1), 'Mpc'),
            ('desi_reach', 'Reach of the galaxy surveys', round(dc(1.6), 1), 'Mpc'),
            ('quasar_j0313', 'Quasar J0313-1806', round(dc(7.6423), 1), 'Mpc'),
            ('record_galaxy', 'Most distant galaxy', round(dc(14.44), 1), 'Mpc'),
            ('afterglow', 'Afterglow of the Big Bang', c['D_last_scattering_Mpc'], 'Mpc'),
            ('edge', 'Edge of the observable universe', c['D_particle_horizon_Mpc'], 'Mpc'))
    return [{'id': i, 'label': label, 'r': r, 'unit': unit} for i, label, r, unit in rows]


# ---------------------------------------------------------------- stage ----

def build(ctx) -> dict:
    """Write every fixture file into ctx.out_dir; return the meta.json parts."""
    out, build_id = Path(ctx.out_dir), ctx.build
    nr = _write_web(out, build_id)
    _write_stars(out, build_id)
    _write_milkyway(out, build_id)
    _write_smallbodies(out, build_id)
    _write_spacecraft(out, build_id)
    _write_localvolume(out, build_id)
    _write_clusters(out, build_id)
    _write_structures(out, build_id)
    _write_landmarks(out, build_id)
    _write_earth(out)
    return {'credits': CREDITS, 'accuracy': ACCURACY, 'nr': nr, 'scale_anchors': _anchors(),
            'images': {'earth_color_128.png': {'layer': 'earth_color', 'license': 'Public domain',
                                               'credit_ids': ['natural_earth']}},
            'fixture': True}


def _write_fixture(out: Path, stages, build_id) -> int:
    from . import build as driver        # the driver imports this module as a stage

    if out.exists():
        # Only ever remove what a previous run of this tool wrote.
        stale = [p for p in out.iterdir() if p.name != meta.META_NAME and not BUILD_RE.fullmatch(p.name)]
        if stale:
            print(f'{out} holds files this tool did not write ({stale[0].name}, ...); not touching it', file=sys.stderr)
            return 1
        shutil.rmtree(out)
    # The fixture downloads nothing, so the cache directory is never created.
    summary = driver.run(stages, out, out / 'unused-cache', build=build_id)
    print(f'fixture {summary["build"]}: {summary["files"]} files, {summary["bytes"]} bytes in {out}')
    for layer, count in summary['points'].items():
        print(f'  {layer}: {count}')
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Write the fixture universe (and the galaxy fixture beside it).')
    parser.add_argument('--out', help=f'write only the main fixture, into this directory (default {DEFAULT_OUT})')
    parser.add_argument('--galaxy-out', help='write only the galaxy fixture, into this directory '
                        f'(default {DEFAULT_GALAXY_OUT})')
    args = parser.parse_args(argv)
    jobs = []
    if args.out or not args.galaxy_out:
        jobs.append((Path(args.out or DEFAULT_OUT), MAIN_STAGES, BUILD))
    if args.galaxy_out or not args.out:
        jobs.append((Path(args.galaxy_out or DEFAULT_GALAXY_OUT), ['fixture', 'fixture_galaxy'], GALAXY_BUILD))
    for out, stages, build_id in jobs:
        if GALAXY_IN_MAIN_FIXTURE and out == DEFAULT_GALAXY_OUT:
            continue
        status = _write_fixture(out, stages, build_id)
        if status:
            return status
    return 0


if __name__ == '__main__':
    sys.exit(main())
