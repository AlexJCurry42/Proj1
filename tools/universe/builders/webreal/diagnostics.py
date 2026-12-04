"""Diagnostic images of a build (never published; set aside by the assemble step).

  slab_<name>.png      galaxies in a thin slab, coloured by environment tag
  coverage_<r>.png     the coverage model (left) beside the raw observed ratio
                       (right) for one shell, equirectangular RA/Dec

Written with a minimal PNG encoder (zlib + struct), so no plotting library is
needed on the runner.
"""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

import numpy as np

from tools.universe.builders import skyshells
from . import density

# Environment colours: void, wall, filament, node; unclassified grey.
ENV_RGB = np.array([[60, 90, 200], [80, 200, 200], [255, 170, 40], [255, 40, 40]], dtype=np.uint8)
UNCLASSIFIED_RGB = np.array([110, 110, 110], dtype=np.uint8)


def write_png(path: Path, rgb: np.ndarray) -> None:
    """Write an (H, W, 3) uint8 image as an 8-bit RGB PNG."""
    height, width, _ = rgb.shape
    raw = b''.join(b'\x00' + rgb[row].tobytes() for row in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (struct.pack('>I', len(data)) + kind + data
                + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF))
    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def slab_image(path: Path, xyz: np.ndarray, cls: np.ndarray, axis: int = 2, half_thickness: float = 10.0,
               extent: float = 500.0, pixels: int = 1000) -> dict:
    """Galaxies with |coordinate `axis`| < half_thickness, viewed face on; returns counts."""
    keep = np.abs(xyz[:, axis]) < half_thickness
    a, b = [i for i in range(3) if i != axis]
    p, c = xyz[keep], cls[keep]
    col = ((p[:, a] + extent) / (2 * extent) * pixels).astype(np.int64)
    row = ((extent - p[:, b]) / (2 * extent) * pixels).astype(np.int64)
    inside = (col >= 0) & (col < pixels) & (row >= 0) & (row < pixels)
    col, row, c = col[inside], row[inside], c[inside]
    classified = ((c >> 7) & 1) == 1
    env = (c >> 3) & 3
    image = np.zeros((pixels, pixels, 3), dtype=np.uint8)
    # Unclassified first, then void, wall, filament, node, so denser classes stay visible.
    order = np.argsort(np.where(classified, env + 1, 0), kind='stable')
    colours = np.where(classified[:, None], ENV_RGB[env], UNCLASSIFIED_RGB)
    image[row[order], col[order]] = colours[order]
    write_png(path, image)
    counts = np.bincount(np.where(classified, env + 1, 0), minlength=5)
    return {'path': path.name, 'points': int(inside.sum()),
            'unclassified/void/wall/filament/node': counts.tolist()}


def coverage_summary(coverage: density.Coverage) -> dict:
    """Numbers the fill builder needs to judge the interchange, logged by the build:
    sky fraction at completeness >= 0.7 / >= 0.3 per shell, the inner shells' target
    densities, and observed / model counts by completeness band (all shells to 2,000 Mpc),
    which says whether real points fall below the model in partly covered sky."""
    e, c, obs = coverage.edges, coverage.completeness, coverage.observed_ratio
    shells = [k for k in range(len(e) - 1) if e[k] in (0, 25, 50, 100, 200, 300, 500, 1000, 1500, 2000,
                                                       3000, 5000)]
    sky = {f'{e[k]:.0f}-{e[k + 1]:.0f}': [round(float((c[k] >= 0.7).mean()), 3),
                                          round(float((c[k] >= 0.3).mean()), 3)] for k in shells}
    near = {f'{e[k]:.0f}-{e[k + 1]:.0f}': float(f'{coverage.n_target[k]:.4g}') for k in range(6)}
    inner = e[1:] <= 2000.0
    bands = {}
    for lo, hi in ((0.05, 0.3), (0.3, 0.5), (0.5, 0.7), (0.7, 0.9), (0.9, 1.01)):
        sel = (c[inner] >= lo) & (c[inner] < hi)
        model = float(c[inner][sel].sum())
        bands[f'{lo}-{hi}'] = round(float(obs[inner][sel].sum()) / model, 3) if model > 0 else None
    return {'sky_fraction_C>=0.7_and_C>=0.3': sky, 'n_target_inner_shells': near,
            'observed_over_model_by_C_band_to_2000Mpc': bands}


def _corr(a: np.ndarray, b: np.ndarray) -> float | None:
    """Pearson correlation, None when either map is constant."""
    if np.std(a) == 0 or np.std(b) == 0:
        return None
    return float(np.corrcoef(a, b)[0, 1])


def coverage_image(path: Path, coverage: density.Coverage, shell: int, width: int = 720) -> dict:
    """Model completeness (left) and the literal observed ratio (right), both clipped to [0, 1.5]."""
    height = width // 2
    ra = (np.arange(width) + 0.5) / width * 360.0
    dec = 90.0 - (np.arange(height) + 0.5) / height * 180.0
    rr, dd = np.meshgrid(np.radians(ra), np.radians(dec))
    xyz = np.stack([np.cos(dd) * np.cos(rr), np.cos(dd) * np.sin(rr), np.sin(dd)], axis=-1).reshape(-1, 3)
    pix = skyshells.pixel_index(xyz, density.NSIDE)
    panels = []
    for values in (coverage.completeness[shell], coverage.observed_ratio[shell]):
        grey = np.clip(values[pix] / 1.5, 0, 1).reshape(height, width)
        panels.append((grey[:, ::-1] * 255).astype(np.uint8))    # RA increasing to the left
    image = np.concatenate([panels[0], np.full((height, 4), 128, np.uint8), panels[1]], axis=1)
    write_png(path, np.repeat(image[:, :, None], 3, axis=2))
    lo, hi = coverage.edges[shell], coverage.edges[shell + 1]
    return {'path': path.name, 'shell_mpc': [float(lo), float(hi)],
            'model_mean': float(coverage.completeness[shell].mean()),
            'observed_mean': float(coverage.observed_ratio[shell].mean()),
            'model_vs_observed_corr': _corr(coverage.completeness[shell],
                                            coverage.observed_ratio[shell])}
