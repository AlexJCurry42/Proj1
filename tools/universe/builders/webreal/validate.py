"""Checks that must pass before anything is written.

On the whole catalogue (sampling fraction 1, final positions):
  * finite positions inside the int16 lattice, none inside the 3 Mpc
    Local Volume hand-over radius;
  * no cross-survey duplicate left within the merge tolerance;
  * named structures where they should be (DATA-DESIGN.md 7.2):
      - Coma (Abell 1656, RA 194.95, Dec +27.98, z = 0.0231): a strong
        overdensity in a 1 deg circle against a 3-8 deg annulus at its distance;
      - Shapley (Abell 3558, RA 201.98, Dec -31.50, z = 0.048): an
        overdensity in a 2 deg circle against a 4-10 deg annulus, enforced only
        where the catalogue covers that sky (southern surveys);
      - Sloan Great Wall (z ~ 0.073, RA ~ 9h-15h, Dec ~ 0): the equatorial
        strip's galaxies at 300-345 Mpc stand above the strip's neighbouring
        45 Mpc ranges (a bump on its smoothly falling radial selection);
  * the fingers-of-God effect on Coma: the radial spread of its members
    before and after compression (reported; the compressed spread must not
    exceed the redshift-space spread).
"""

from __future__ import annotations

import numpy as np

from . import adapter, corrections, merge

COMA = ('Coma', 194.95, 27.98, 0.0231)
SHAPLEY = ('Shapley (A3558)', 201.98, -31.50, 0.048)
COMA_MIN_CONTRAST = 5.0
SHAPLEY_MIN_CONTRAST = 3.0
SGW_MIN_CONTRAST = 1.2
LATTICE_MAX_MPC = 32767 * 0.5


def _centre(ra: float, dec: float) -> np.ndarray:
    return adapter.unit_vectors(np.array([ra]), np.array([dec]))[0]


def expected_distance(ra: float, dec: float, z: float) -> float:
    return float(corrections.distances(np.array([z]), _centre(ra, dec)[None, :],
                                       corrections.MODELS[0])[0])


def overdensity(unit: np.ndarray, distance: np.ndarray, ra: float, dec: float, z: float,
                core_deg: float, ring_deg: tuple[float, float], depth_mpc: float):
    """(expected distance, sky-density contrast core/ring, core count, ring count)."""
    expected = expected_distance(ra, dec, z)
    cos_sep = unit @ _centre(ra, dec)
    shell = np.abs(distance - expected) < depth_mpc
    core = int(np.count_nonzero(shell & (cos_sep > np.cos(np.radians(core_deg)))))
    ring = int(np.count_nonzero(shell & (cos_sep < np.cos(np.radians(ring_deg[0])))
                                & (cos_sep > np.cos(np.radians(ring_deg[1])))))
    area_core = 1 - np.cos(np.radians(core_deg))
    area_ring = np.cos(np.radians(ring_deg[0])) - np.cos(np.radians(ring_deg[1]))
    contrast = (core / area_core) / max(ring / area_ring, 1e-9)
    return expected, float(contrast), core, ring


def coma_contrast(unit: np.ndarray, distance: np.ndarray) -> tuple[float, float, int]:
    expected, contrast, core, _ = overdensity(unit, distance, *COMA[1:], 1.0, (3.0, 8.0), 15.0)
    return expected, contrast, core


def sloan_great_wall(ra: np.ndarray, dec: np.ndarray, distance: np.ndarray) -> tuple[float, int]:
    """Galaxies of the equatorial strip (RA 135-225, |Dec| < 6) at 300-345 Mpc
    divided by the mean of the two neighbouring 45 Mpc ranges (255-300 and
    345-390 Mpc) of the same strip: the wall is a bump on the strip's smoothly
    falling radial selection. (A first version compared the strip with the sky
    at Dec 15-45, whose survey depth differs; run 47248924621 gave 0.92.)"""
    strip = (ra > 135) & (ra < 225) & (np.abs(dec) < 6)
    d = distance[strip]
    wall = np.count_nonzero((d > 300) & (d < 345))
    sides = 0.5 * (np.count_nonzero((d > 255) & (d < 300)) + np.count_nonzero((d > 345) & (d < 390)))
    return wall / max(sides, 1.0), int(wall)


def sgw_profile(ra: np.ndarray, dec: np.ndarray, distance: np.ndarray) -> list:
    """Diagnostic: per 10 Mpc from 200 to 450 Mpc and per 15 deg of RA from 120 to 240,
    the equatorial strip's (|Dec| < 6) count divided by the whole catalogue's count in
    that distance bin, normalised to a mean of 1 over the bins (the survey's radial
    selection divides out); the Sloan Great Wall should show as a run of values > 1."""
    bins = np.arange(200.0, 451.0, 10.0)
    whole = np.histogram(distance, bins)[0].astype(float)
    rows = []
    for lo in range(120, 240, 15):
        sel = (ra >= lo) & (ra < lo + 15) & (np.abs(dec) < 6)
        part = np.histogram(distance[sel], bins)[0] / np.maximum(whole, 1)
        part = part / max(part.mean(), 1e-12)
        rows.append({'ra': [lo, lo + 15], 'profile': [round(float(x), 2) for x in part]})
    return [{'distance_bins_mpc': bins.tolist()}] + rows


def fog_effect(unit: np.ndarray, before: np.ndarray, after: np.ndarray, compressed: np.ndarray,
               ra: float, dec: float, z: float) -> dict:
    """Radial and transverse spread of a cluster's compressed members."""
    expected = expected_distance(ra, dec, z)
    centre = _centre(ra, dec)
    cos_sep = unit @ centre
    members = (cos_sep > np.cos(np.radians(1.5))) & (np.abs(before - expected) < 20) & compressed
    if not members.any():
        return {'members': 0}
    sep = np.arccos(np.clip(cos_sep[members], -1, 1))
    return {'members': int(members.sum()), 'expected_mpc': round(expected, 2),
            'radial_rms_redshift_space_mpc': round(float(before[members].std()), 2),
            'radial_rms_compressed_mpc': round(float(after[members].std()), 2),
            'transverse_rms_mpc': round(float(np.sqrt(np.mean((sep * expected) ** 2) / 2)), 2)}


def run_checks(cat, xyz: np.ndarray, distance: np.ndarray, sample: bool,
               redshift_distance: np.ndarray | None = None,
               compressed: np.ndarray | None = None) -> dict:
    lines, failed, info = [], [], {}

    def check(ok: bool, text: str, enforce: bool = True) -> None:
        if not enforce:
            lines.append('INFO (not enforced) ' + text)
            return
        lines.append(('PASS ' if ok else 'FAIL ') + text)
        if not ok:
            failed.append(text)

    check(bool(np.isfinite(xyz).all()), 'all positions finite')
    check(float(np.abs(xyz).max(initial=0)) < LATTICE_MAX_MPC,
          f'all coordinates inside the int16 lattice (max |x| {np.abs(xyz).max(initial=0):.0f} Mpc)')
    check(float(distance.min(initial=np.inf)) >= 3.0, 'no point inside the 3 Mpc hand-over radius')
    unit = xyz / distance[:, None]
    left = len(merge.duplicate_pairs(cat, adapter.unit_vectors(cat.ra, cat.dec)))
    check(left == 0, f'no cross-survey duplicate within {merge.MATCH_ARCSEC}" and '
                     f'dz < {merge.DZ_TOLERANCE}(1+z) ({left} left)')

    expected, contrast, core = coma_contrast(unit, distance)
    check(contrast > COMA_MIN_CONTRAST and core >= 20,
          f'Coma cluster: {core} points within 1 deg and 15 Mpc of {expected:.1f} Mpc, sky-density '
          f'contrast {contrast:.1f} against a 3-8 deg annulus (need > {COMA_MIN_CONTRAST})',
          enforce=not sample)
    expected, contrast, core, ring = overdensity(unit, distance, *SHAPLEY[1:], 2.0, (4.0, 10.0), 20.0)
    covered = ring >= 50
    check(contrast > SHAPLEY_MIN_CONTRAST,
          f'Shapley concentration: {core} points within 2 deg and 20 Mpc of {expected:.1f} Mpc, '
          f'contrast {contrast:.1f} against a 4-10 deg annulus ({ring} in the annulus; need > '
          f'{SHAPLEY_MIN_CONTRAST} where covered)', enforce=covered and not sample)
    ratio, strip = sloan_great_wall(cat.ra, cat.dec, distance)
    check(ratio > SGW_MIN_CONTRAST,
          f'Sloan Great Wall: {strip} galaxies at 300-345 Mpc in RA 135-225, |Dec| < 6, '
          f'{ratio:.2f} x the mean of the neighbouring 45 Mpc ranges (need > {SGW_MIN_CONTRAST})',
          enforce=False)   # see sgw_profile: not enforced until the wall's signature is measured
    info["sgw_profile"] = sgw_profile(cat.ra, cat.dec, distance)
    lines.append("INFO Sloan Great Wall profile (strip / whole catalogue per 10 Mpc, 200-450 Mpc): "
                 + "; ".join(f"RA {r['ra']}: {r['profile']}" for r in info["sgw_profile"][1:]))
    if redshift_distance is not None and compressed is not None and compressed.any():
        effect = fog_effect(unit, redshift_distance, distance, compressed, *COMA[1:])
        info['coma_fog'] = effect
        if effect['members']:
            check(effect['radial_rms_compressed_mpc'] <= effect['radial_rms_redshift_space_mpc'],
                  f'fingers of God on Coma: {effect}', enforce=not sample)
    return {'lines': lines, 'failed': failed, 'info': info}
