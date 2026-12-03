"""Lookups on the (distance shell x HEALPix pixel) grid of the interchange file.

The real-web builder describes its coverage as arrays of shape
[K shells, 12 * nside**2 pixels] (``completeness.npz``: HEALPix RING ordering,
ICRS, shells bounded by ``shell_edges_mpc``). Both builders need the value of
such an array at Cartesian positions; this module is that one lookup, and the
two selectors built on it that ``cic`` and ``environment`` take as callables.

Positions are ICRS Cartesian in Mpc, observer at the origin (DATA-DESIGN.md A1:
+X to RA 0, +Y to RA 90 deg, +Z to the north celestial pole), which is exactly
the vector convention of HEALPix, so no rotation is involved.
"""

from __future__ import annotations

import numpy as np

OUTSIDE = -1  # shell index of a radius outside [edges[0], edges[-1])


def shell_index(r, shell_edges_mpc):
    """Index k of the shell with edges[k] <= r < edges[k + 1]; OUTSIDE elsewhere."""
    edges = np.asarray(shell_edges_mpc, dtype=np.float64)
    r = np.asarray(r)
    k = np.searchsorted(edges, r, side="right") - 1
    k[(k < 0) | (k >= len(edges) - 1)] = OUTSIDE
    return k


def pixel_index(xyz, nside):
    """HEALPix RING pixel of each direction. The origin itself maps to pixel 0."""
    import healpy  # imported here so the pure helpers above work without it

    xyz = np.asarray(xyz)
    x, y, z = (np.asarray(xyz[:, i], dtype=np.float64) for i in range(3))
    at_origin = (x == 0) & (y == 0) & (z == 0)
    if at_origin.any():
        z = np.where(at_origin, 1.0, z)
    return healpy.vec2pix(nside, x, y, z)


class ShellSkyMap:
    """A [K, npix] array addressed by position.

    ``at(xyz)`` returns the value in the shell and pixel containing each
    position, and ``outside`` for positions beyond the radial range.
    """

    def __init__(self, shell_edges_mpc, values, nside, outside=0.0):
        self.edges = np.asarray(shell_edges_mpc, dtype=np.float64)
        self.values = np.asarray(values)
        self.nside = int(nside)
        self.outside = outside
        n_shells, n_pix = len(self.edges) - 1, 12 * self.nside**2
        if self.values.shape != (n_shells, n_pix):
            raise ValueError(
                f"values has shape {self.values.shape}, expected {(n_shells, n_pix)} "
                f"for {n_shells} shells at nside {self.nside}")
        if np.any(np.diff(self.edges) <= 0):
            raise ValueError("shell edges must increase strictly")

    def at(self, xyz, shell=None):
        """Values at ``xyz``; pass ``shell`` to reuse indices already computed."""
        xyz = np.asarray(xyz)
        if shell is None:
            shell = shell_index(np.sqrt(np.einsum("ij,ij->i", xyz, xyz, dtype=np.float64)), self.edges)
        pix = pixel_index(xyz, self.nside)
        inside = shell != OUTSIDE
        out = np.full(len(xyz), self.outside, dtype=self.values.dtype)
        out[inside] = self.values[shell[inside], pix[inside]]
        return out

    __call__ = at


def well_covered(shell_edges_mpc, completeness, nside, threshold=0.8):
    """Selector for ``cic.counts_in_cells``: True where completeness > threshold."""
    sky = ShellSkyMap(shell_edges_mpc, completeness, nside, outside=0.0)
    return lambda xyz: sky.at(xyz) > threshold


def expected_density(shell_edges_mpc, n_target, completeness, nside, fraction=1.0):
    """Expected number density (per Mpc^3) of a catalogue sampled at ``fraction``.

    This is the field ``environment.classify_environment`` divides by:
    target density times completeness in the pixel and shell of each position.
    """
    n_target = np.asarray(n_target, dtype=np.float64)
    product = (np.asarray(completeness, dtype=np.float64) * (fraction * n_target)[:, None]).astype(np.float32)
    return ShellSkyMap(shell_edges_mpc, product, nside, outside=0.0).at
