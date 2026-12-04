"""The fixture's galaxy-model layers: milkyway_stars, milkyway_sim,
andromeda_stars, andromeda_sim (FORMATS.md section 2a). SYNTHETIC.

A build stage (build(ctx)) run after make_fixture's own, so that

    python -m tools.universe.make_fixture

writes tests/fixtures/universe-galaxy/: the whole fixture plus these four
layers, a few thousand points each, every header field and flag as the
contract requires. Like the rest of the fixture the points are generated
from the seed with integer hashing, the same bytes on every machine. The
"real" layers here are synthetic too: their cls source is the real survey's
(gaia_dr3, phat) only so the engine can be built against the exact shape of
the real files; every header's `source` says SYNTHETIC.

It is a separate fixture for now because the engine (js/universe/data.js,
upc.js) does not yet accept these layers; when it does, make_fixture runs
this stage into tests/fixtures/universe itself (GALAXY_IN_MAIN_FIXTURE).
"""

import math
from pathlib import Path

import numpy as np

from . import frames, regions, upc
from .builders.galaxy_geometry import InclinedDisc
from .contract import GALAXY_COMPONENTS, GALAXY_SCALES
from .make_fixture import (BAR_ANGLE_DEG, NOTE, R0_PC, Z_SUN_PC, _credit, directions, normal, normal3, uni)

STEP_PC = 1.0
# Lattice centres: the Galactic centre (frames.GALACTIC_CENTRE_RADEC at R0) and M31.
MW_CENTRE = tuple(float(x) for x in frames.radec_to_xyz(*frames.GALACTIC_CENTRE_RADEC, R0_PC))
# M31 for the fixture: the position and distance the localvolume checks use, and a
# disc at PA 38 deg, inclination 77 deg, north-west side near (the real builder cites its values).
M31_RA, M31_DEC, M31_PC, M31_PA, M31_INCL, M31_NEAR_PA = 10.6847, 41.2690, 761000.0, 38.0, 77.0, 308.0
M31_DISC = InclinedDisc(M31_RA, M31_DEC, M31_PC, M31_PA, M31_INCL, M31_NEAR_PA)
M31_CENTRE = tuple(float(x) for x in M31_DISC.centre)

FIXTURE_SEED = 23
BAND = 'hst_acs_f814w_vega'
COLOUR_SYSTEM = 'hst_acs_f475w_minus_f814w_vega'
DEPTH_MODEL = (f'SYNTHETIC: each star placed where its line of sight meets a thin disc through M31 '
               f'(position angle {M31_PA:g} deg, inclination {M31_INCL:g} deg, north-west side near). ')

CREDITS = {
    'phat': _credit('PHAT', 'Panchromatic Hubble Andromeda Treasury: Dalcanton et al. 2012; Williams et al. 2014.',
                    None, 'With citation'),
}
ACCURACY = {
    'milkyway_stars': 'Real stars at the distances their Gaia parallaxes give, good to 10 percent.',
    'milkyway_sim': 'Simulated: stars drawn from a model of our Galaxy where no star is measured. Not real stars.',
    'andromeda_stars': ('Real stars at their measured places on the sky; how far each lies in front of or behind '
                        'the disc is modelled.'),
    'andromeda_sim': 'Simulated: stars drawn from a model of Andromeda. Not real stars.',
}


def _bins(name, values):
    return upc.to_bins(values, GALAXY_SCALES[name])


def _priority(mag):
    """Indices that put the brightest first (ties by index, so the order is fixed)."""
    return np.lexsort((np.arange(len(mag)), mag))


def _write(out, build, layer, xyz, cls, attrs, mag, tier_sizes, simulated, credit_ids, licence, extra):
    order = _priority(mag)
    lattice = upc.Lattice(MW_CENTRE if layer.startswith('milkyway') else M31_CENTRE, STEP_PC)
    return regions.write_region_layer(
        out, layer=layer, xyz=xyz[order], tier_sizes=tier_sizes, lattice=lattice, cls=cls[order],
        attrs={k: v[order] for k, v in attrs.items()}, simulated=simulated, source=NOTE, license=licence,
        credit_ids=credit_ids, build=build, extra=extra)


def _colour_for(abs_mag, name):
    """A synthetic colour that reddens with faintness, a few without a colour."""
    n = len(abs_mag)
    c = np.clip(0.8 + 0.12 * (abs_mag - 2.0) + 0.3 * normal(n, f'{name}/c'), -0.4, 4.0)
    c[uni(n, f'{name}/nocol') < 0.03] = np.nan
    return c


def _milkyway_stars(out, build):
    n = 4000
    # Around the Sun, 100 pc to 3 kpc, flattened like a disc.
    r = 100.0 + 2900.0 * uni(n, 'mws/r') ** 0.6
    d = directions(n, 'mws/d') * [1.0, 1.0, 0.25]
    d /= np.linalg.norm(d, axis=1)[:, None]
    gal = d * r[:, None]
    xyz = frames.from_frame(frames.ICRS_TO_GALACTIC, gal)
    abs_g = np.clip(1.0 + 2.5 * normal(n, 'mws/g'), -8.0, 12.0)
    app = abs_g + 5.0 * np.log10(r / 10.0)
    cls = upc.make_cls(np.full(n, upc.KIND['star']), source=upc.SOURCE['gaia_dr3'])
    attrs = {'abs_g': _bins('abs_g', abs_g), 'bp_rp': _bins('bp_rp', _colour_for(abs_g, 'mws'))}
    extra = {'selection': 'SYNTHETIC: 4,000 invented stars between 100 pc and 3 kpc, brightest first.'}
    return _write(out, build, 'milkyway_stars', xyz, cls, attrs, app, (800, 1600, 1600), False,
                  ['gaia_dr3'], 'CC0-1.0 (synthetic)', extra)


def _milkyway_sim(out, build):
    n = 6000
    which = uni(n, 'mwm/comp')
    comp = np.select([which < 0.58, which < 0.70, which < 0.82, which < 0.95], [0, 1, 2, 3], 4)
    phi = 2.0 * np.pi * uni(n, 'mwm/phi')
    radius = np.minimum(-np.log(1.0 - uni(n, 'mwm/R')) * np.where(comp == 1, 2000.0, 2600.0), 20000.0)
    height = np.where(comp == 1, 900.0, 300.0) * -np.log(1.0 - uni(n, 'mwm/z')) * np.sign(uni(n, 'mwm/zs') - 0.5)
    arm = comp == 3
    radius[arm] = 3500.0 + 11000.0 * uni(n, 'mwm/armR')[arm]
    phi[arm] = (np.log(radius[arm] / 3500.0) / math.tan(math.radians(12.0))
                + np.pi * (uni(n, 'mwm/arm') < 0.5)[arm] + (400.0 * normal(n, 'mwm/armw')[arm]) / radius[arm])
    gc = np.stack([radius * np.cos(phi), radius * np.sin(phi), height], axis=1)
    bar = comp == 2
    t = math.radians(BAR_ANGLE_DEG)
    long_axis, short_axis = np.array([-math.cos(t), math.sin(t), 0.0]), np.array([math.sin(t), math.cos(t), 0.0])
    g = normal3(n, 'mwm/bar')[bar]
    gc[bar] = g[:, :1] * 2000.0 * long_axis + g[:, 1:2] * 700.0 * short_axis + g[:, 2:] * [0.0, 0.0, 500.0]
    halo = comp == 4
    lo, hi = 1000.0 ** -0.5, 28000.0 ** -0.5
    gc[halo] = (directions(n, 'mwm/halo') * ((lo + (hi - lo) * uni(n, 'mwm/hr')) ** -2.0)[:, None])[halo]
    xyz = frames.from_frame(frames.ICRS_TO_GALACTIC, gc + [R0_PC, 0.0, -Z_SUN_PC])
    keep = np.linalg.norm(xyz, axis=1) > 100.0              # the 100 pc around the Sun is stars_near's (H7)
    xyz, comp = xyz[keep], comp[keep]
    m = len(xyz)
    abs_g = np.clip(0.5 + 2.0 * normal(m, 'mwm/g'), -8.0, 12.0)
    cls = upc.make_cls(np.full(m, upc.KIND['star']), source=upc.SOURCE['simulated'])
    attrs = {'abs_g': _bins('abs_g', abs_g), 'bp_rp': _bins('bp_rp', _colour_for(abs_g, 'mwm')),
             'comp': comp.astype(np.uint8)}
    extra = {'selection': 'SYNTHETIC: 6,000 points, brightest first.',
             'model': 'SYNTHETIC test model (thin and thick disc, bar, two arms, halo). ' + NOTE,
             'completeness': 'SYNTHETIC: nothing within 100 pc of the Sun (stars_near holds it).',
             'components': list(GALAXY_COMPONENTS), 'seed': FIXTURE_SEED}
    return _write(out, build, 'milkyway_sim', xyz, cls, attrs, abs_g, (1500, 4500), True,
                  ['simulated'], 'CC0-1.0', extra)


def _andromeda_disc_sky(n, name):
    """Sky positions of synthetic disc stars (exponential disc, 5 kpc scale length)."""
    radius = np.minimum(-np.log(1.0 - uni(n, f'{name}/R')) * 5000.0, 25000.0)
    phi = 2.0 * np.pi * uni(n, f'{name}/phi')
    xyz = M31_DISC.to_icrs(radius * np.cos(phi), radius * np.sin(phi), np.zeros(n))
    return frames.xyz_to_radec(xyz)[:2]


def _andromeda_stars(out, build):
    n = 3000
    ra, dec = _andromeda_disc_sky(n, 'm31s')
    xyz, depth = M31_DISC.place(ra, dec)
    abs_mag = np.clip(-4.0 + 1.5 * normal(n, 'm31s/m'), -9.5, 2.0)
    cls = upc.make_cls(np.full(n, upc.KIND['star']), source=upc.SOURCE['phat'])
    attrs = {'abs_mag': _bins('abs_mag', abs_mag), 'colour': _bins('colour', _colour_for(abs_mag, 'm31s')),
             'depth_pc': _bins('depth_pc', depth)}
    extra = {'selection': 'SYNTHETIC: 3,000 invented stars on the disc, brightest first.',
             'depth': 'modelled', 'depth_model': DEPTH_MODEL + NOTE, 'band': BAND, 'colour_system': COLOUR_SYSTEM}
    return _write(out, build, 'andromeda_stars', xyz, cls, attrs, abs_mag, (800, 2200), False,
                  ['phat'], 'CC0-1.0 (synthetic)', extra)


def _andromeda_sim(out, build):
    n = 4000
    which = uni(n, 'm31m/comp')
    comp = np.select([which < 0.55, which < 0.80, which < 0.92], [0, 2, 3], 4)
    radius = np.minimum(-np.log(1.0 - uni(n, 'm31m/R')) * 5000.0, 25000.0)
    radius = np.where(comp == 3, 10000.0 + 800.0 * normal(n, 'm31m/ring'), radius)
    phi = 2.0 * np.pi * uni(n, 'm31m/phi')
    z = 300.0 * normal(n, 'm31m/z')
    local = np.stack([radius * np.cos(phi), radius * np.sin(phi), z], axis=1)
    bulge = comp == 2
    local[bulge] = normal3(n, 'm31m/b')[bulge] * 1000.0
    halo = comp == 4
    local[halo] = directions(n, 'm31m/h')[halo] * (2000.0 + 25000.0 * uni(n, 'm31m/hr')[halo] ** 2)[:, None]
    xyz = M31_DISC.to_icrs(local[:, 0], local[:, 1], local[:, 2])
    abs_mag = np.clip(-3.0 + 1.5 * normal(n, 'm31m/m'), -9.5, 4.0)
    cls = upc.make_cls(np.full(n, upc.KIND['star']), source=upc.SOURCE['simulated'])
    attrs = {'abs_mag': _bins('abs_mag', abs_mag), 'colour': _bins('colour', _colour_for(abs_mag, 'm31m')),
             'comp': comp.astype(np.uint8)}
    extra = {'selection': 'SYNTHETIC: 4,000 points, brightest first.',
             'model': 'SYNTHETIC test model (disc, bulge, ring, halo). ' + NOTE,
             'components': list(GALAXY_COMPONENTS), 'seed': FIXTURE_SEED,
             'depth': 'modelled', 'depth_model': DEPTH_MODEL + NOTE, 'band': BAND, 'colour_system': COLOUR_SYSTEM}
    return _write(out, build, 'andromeda_sim', xyz, cls, attrs, abs_mag, (1000, 3000), True,
                  ['simulated'], 'CC0-1.0', extra)


def build(ctx) -> dict:
    out = Path(ctx.out_dir)
    for writer in (_milkyway_stars, _milkyway_sim, _andromeda_stars, _andromeda_sim):
        writer(out, ctx.build)
    return {'credits': CREDITS, 'accuracy': ACCURACY, 'fixture': True}
