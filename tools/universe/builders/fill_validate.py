"""Checks that fail the fill build, and the diagnostics it reports.

Gating checks (DATA-DESIGN.md 3.4 step 8, the project manager's additions):
  mask          no shipped point where completeness >= 0.7
  void          no shipped point inside a planted measured void (synthetic input)
  density       fill density in fully unmeasured sky within 10% of n_t, per shell
                with enough volume for such a test to be meaningful
  clumpiness    counts in cells of the shipped fill (fully unmeasured sky) against
                the real catalogue's, |ratio - 1| <= 0.15 where the two estimates
                are precise enough (combined standard error <= 0.05)
  power         large-scale power today against linear theory, per level
  honesty       every written file: layer web_fill, simulated true, every point
                source 15, credit "simulated"
  budget        the tiers are the real web's (contract.WEB_TIER_EDGES), tier 0
                at most fill_output.TIER0_MAX_BYTES, the whole fill at most
                TOTAL_MAX_BYTES, no file over MAX_FILE_BYTES (decision 45)
  determinism   the same seed gives the same points (checked by the caller)
Diagnostics: the hand-over at the edge of the real data (total density by
completeness band), the density profile, a slab image.
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

import numpy as np

from tools.universe import upc
from tools.universe.contract import WEB_TIER_EDGES

from . import cic as cic_mod
from . import fill_output, fill_target

DENSITY_TOLERANCE = 0.10
DENSITY_MIN_VOLUME = 2.0e7          # Mpc^3 of fully unmeasured volume in a shell (cosmic variance < ~3%)
CIC_TOLERANCE = 0.15
CIC_MAX_STANDARD_ERROR = 0.05
POWER_TOLERANCE = 0.10


class FillValidationError(Exception):
    pass


def _result(name, passed, detail, gating=True):
    return {'check': name, 'passed': bool(passed), 'gating': gating, 'detail': detail}


def check_mask(xyz, target):
    c = target.completeness_at(xyz) if len(xyz) else np.zeros(0)
    bad = int((c >= fill_target.MASK_COMPLETENESS).sum())
    return _result('mask', bad == 0, {'points': int(len(xyz)), 'points_where_completeness_ge_0.7': bad,
                                      'max_completeness_at_a_point': float(c.max()) if len(c) else 0.0})


def check_void(xyz, void):
    if not void:
        return None
    centre, radius = np.asarray(void['centre_mpc']), float(void['radius_mpc'])
    inside = int((np.linalg.norm(xyz - centre, axis=1) < radius).sum())
    return _result('void', inside == 0, {'void': void, 'fill_points_inside': inside})


def check_density(xyz, t, f_max, target):
    """Shipped fill density in pixels with completeness 0, per real shell."""
    ic = target.ic
    r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
    unmeasured = target.completeness_at(xyz) == 0
    shell = target.shell_of(r)
    rows, worst = [], 0.0
    for k in range(len(ic.n_target)):
        lo, hi = ic.edges[k], ic.edges[k + 1]
        frac = float((ic.completeness[k] == 0).mean())
        vol = 4.0 / 3.0 * math.pi * (hi ** 3 - lo ** 3) * frac
        rr = np.linspace(lo, hi, 101)
        n_t = float(np.sum(target.density(rr) * rr ** 2) / np.sum(rr ** 2))
        expected = n_t * vol * f_max
        if vol < DENSITY_MIN_VOLUME or expected < 1000:
            continue
        got = int(((shell == k) & unmeasured).sum())
        ratio = got / expected
        worst = max(worst, abs(ratio - 1))
        rows.append([float(lo), float(hi), round(n_t, 9), got, round(expected, 1), round(ratio, 4)])
    return _result('density', worst <= DENSITY_TOLERANCE,
                   {'tolerance': DENSITY_TOLERANCE, 'shells_tested': len(rows), 'worst_deviation': round(worst, 4),
                    'rows [r_lo, r_hi, n_t, shipped, expected, ratio]': rows})


def check_clumpiness(xyz, target, f_max):
    """Counts in cells of the shipped fill where nothing is measured against
    the real catalogue's values from the interchange."""
    cic = target.ic.cic
    if not cic:
        return _result('clumpiness', True, {'note': 'no counts-in-cells in the interchange: not tested'}, False)
    sky = target.sky

    def unmeasured(centres):
        return sky.at(centres) == 0

    rows, ok, tested = [], True, 0
    for i in range(len(cic['cic_sigma2'])):
        lo, hi, cell = (float(cic[k][i]) for k in ('cic_r_lo_mpc', 'cic_r_hi_mpc', 'cic_cell_mpc'))
        real = float(cic['cic_sigma2'][i])
        try:
            res = cic_mod.counts_in_cells(xyz, lo, hi, cell, centre_ok=unmeasured)
        except ValueError as err:
            rows.append({'r_lo': lo, 'r_hi': hi, 'note': str(err)})
            continue
        se_fill = _sigma2_se(res.sigma2, res.mean_count, res.n_cells)
        se_real = _sigma2_se(real, float(cic['cic_mean_count'][i]), int(cic['cic_n_cells'][i]))
        ratio = res.sigma2 / real if real > 0 else float('nan')
        se = math.hypot(se_fill / real, se_real / real) if real > 0 else float('inf')
        gate = se <= CIC_MAX_STANDARD_ERROR
        passed = abs(ratio - 1) <= CIC_TOLERANCE
        if gate:
            tested += 1
            ok &= passed
        rows.append({'r_lo': lo, 'r_hi': hi, 'cell': cell, 'sigma2_real': round(real, 4),
                     'sigma2_fill': round(res.sigma2, 4), 'ratio': round(ratio, 4), 'standard_error': round(se, 4),
                     'fill_cells': res.n_cells, 'fill_mean_count': round(res.mean_count, 3),
                     'gating': gate, 'within_tolerance': passed})
    return _result('clumpiness', ok, {'tolerance': CIC_TOLERANCE, 'max_standard_error_to_gate': CIC_MAX_STANDARD_ERROR,
                                      'shells_gating': tested, 'rows': rows})


def _sigma2_se(sigma2, mean, cells):
    """Standard error of the cic statistic (Gaussian approximation of the
    variance of a sample variance, shot noise included)."""
    if not (mean > 0 and cells > 1):
        return float('inf')
    return math.sqrt(2.0 / cells) * (abs(sigma2) + 1.0 / mean)


def check_power(level_stats):
    rows, ok = [], True
    for s in level_stats:
        pc = s['power_check']
        allowed = POWER_TOLERANCE + 2.0 * pc['standard_error']
        passed = abs(pc['ratio_theory'] - 1.0) <= allowed
        ok &= passed
        rows.append({**pc, 'allowed_deviation': round(allowed, 4), 'passed': passed})
    return _result('power', ok, {'tolerance': f'{POWER_TOLERANCE} + 2 standard errors of the finite number of modes',
                                 'levels': rows})


def check_files(paths):
    """Re-read every written file: the three honesty marks agree."""
    problems, points = [], 0
    for p in paths:
        pf = upc.read_upc(p)
        h = pf.header
        points += pf.count
        if h['layer'] != 'web_fill' or h['simulated'] is not True or list(h['credit_ids']) != ['simulated']:
            problems.append(f'{Path(p).name}: header {h["layer"]}, simulated {h["simulated"]}, {h["credit_ids"]}')
        if not upc.cls_is_simulated(pf.cls).all():
            problems.append(f'{Path(p).name}: a point is not source 15')
    return _result('honesty', not problems, {'files': len(paths), 'points': points, 'problems': problems})


def check_budget(entries):
    """The written tiers against the first-open budget and the real web's edges."""
    entries = sorted(entries, key=lambda e: e['tier'])
    edges = [entries[0]['fraction'][0]] + [e['fraction'][1] for e in entries] if entries else []
    sizes = [e['bytes'] for e in entries]
    problems = []
    if not entries or edges != list(WEB_TIER_EDGES[:len(edges)]):
        problems.append(f'tier edges {edges} are not the real web\'s {list(WEB_TIER_EDGES)} from 0')
    if sizes and sizes[0] > fill_output.TIER0_MAX_BYTES:
        problems.append(f'tier 0 is {sizes[0]} bytes, over {fill_output.TIER0_MAX_BYTES}')
    if sum(sizes) > fill_output.TOTAL_MAX_BYTES:
        problems.append(f'the fill is {sum(sizes)} bytes, over {fill_output.TOTAL_MAX_BYTES}')
    if any(b > fill_output.MAX_FILE_BYTES for b in sizes):
        problems.append(f'a file is over {fill_output.MAX_FILE_BYTES} bytes')
    return _result('budget', not problems, {'edges': edges, 'bytes': sizes, 'total': sum(sizes),
                                            'tier0_max': fill_output.TIER0_MAX_BYTES,
                                            'total_max': fill_output.TOTAL_MAX_BYTES, 'problems': problems})


def gate(results):
    failed = [r for r in results if r and r['gating'] and not r['passed']]
    if failed:
        raise FillValidationError('fill validation failed: ' + '; '.join(
            f'{r["check"]}: {r["detail"]}' for r in failed)[:4000])


# ------------------------------------------------------------ diagnostics --

BANDS = (0.0, 1e-9, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01)


def handover(fill_xyz, real_xyz, f, target, r_lo=100.0, r_hi=2000.0):
    """Total density (real + fill) over n_t by completeness band, measured from
    the points at the same sampling fraction f, against the design curve
    C + max(0, 1 - C/0.7): shows whether the seam has a gap or doubling."""
    ic = target.ic
    npix = ic.completeness.shape[1]
    rows = []
    vol = 4.0 / 3.0 * np.pi * np.diff(ic.edges ** 3) / npix
    shells = [k for k in range(len(ic.n_target)) if ic.edges[k] >= r_lo and ic.edges[k + 1] <= r_hi]

    def counts(xyz):
        r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
        k = target.shell_of(r)
        from . import skyshells
        pix = skyshells.pixel_index(xyz, ic.nside)
        ok = k >= 0
        out = np.zeros(ic.completeness.shape)
        np.add.at(out, (k[ok], pix[ok]), 1.0)
        return out

    real_c, fill_c = counts(real_xyz), counts(fill_xyz)
    for a, b in zip(BANDS[:-1], BANDS[1:]):
        real_n = fill_n = expect = 0.0
        cells = 0
        for k in shells:
            sel = (ic.completeness[k] >= a) & (ic.completeness[k] < b)
            cells += int(sel.sum())
            expect += ic.n_target[k] * vol[k] * sel.sum() * f
            real_n += real_c[k, sel].sum()
            fill_n += fill_c[k, sel].sum()
        if cells == 0 or expect == 0:
            continue
        mid = 0.5 * (a + min(b, 1.0))
        rows.append({'completeness': [a, min(b, 1.0)], 'pixel_shells': cells,
                     'real_over_target': round(real_n / expect, 3), 'fill_over_target': round(fill_n / expect, 3),
                     'total_over_target': round((real_n + fill_n) / expect, 3),
                     'design_total': round(mid + max(0.0, 1 - mid / fill_target.MASK_COMPLETENESS), 3)})
    return rows


def slab_png(path, fill_xyz, real_xyz=None, half_thickness=12.0, extent=1500.0, pixels=900):
    """A slab |z| < half_thickness through the observer: real points in warm
    white, fill in grey-violet (as the app draws them), on black. Pure numpy
    PNG writer, so the build needs no plotting library."""
    img = np.zeros((pixels, pixels, 3), dtype=np.float64)
    for xyz, colour in ((fill_xyz, (0.62, 0.55, 0.78)), (real_xyz, (1.0, 0.9, 0.75))):
        if xyz is None or not len(xyz):
            continue
        s = xyz[np.abs(xyz[:, 2]) < half_thickness]
        ij = np.floor((s[:, :2] + extent) / (2 * extent) * pixels).astype(np.int64)
        ok = (ij >= 0).all(axis=1) & (ij < pixels).all(axis=1)
        h = np.zeros((pixels, pixels))
        np.add.at(h, (pixels - 1 - ij[ok, 1], ij[ok, 0]), 1.0)
        for c in range(3):
            img[:, :, c] += h * colour[c]
    img = np.clip(np.sqrt(img / 3.0), 0, 1)
    raw = (img * 255).astype(np.uint8)
    rows = b''.join(b'\x00' + raw[i].tobytes() for i in range(pixels))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', pixels, pixels, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b''))
    Path(path).write_bytes(png)
    return str(path)
