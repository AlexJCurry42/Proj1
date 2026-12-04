"""Geometry of a thin inclined disc seen on the sky (numpy only).

Andromeda's stars have measured sky positions but no individual distances
(decision 23). Each is placed where its line of sight meets the plane of a
thin disc through M31's centre, with the disc's published inclination and
position angle; the offset from M31's distance along that line is the
star's modelled depth (`depth_pc`, positive = farther than the centre).

    disc = InclinedDisc(ra0, dec0, distance_pc, pa_deg, incl_deg, near_side_pa_deg)
    xyz, depth = disc.place(ra_deg, dec_deg)          # ICRS pc from the SSB, and depth
    xyz = disc.to_icrs(x_major, y_minor_in_plane, z_up) # a disc-frame point (model particles)

Conventions. Position angle `pa_deg` of the major axis, from north through
east. `incl_deg` 90 = edge on. `near_side_pa_deg` is the position angle of
the half of the minor axis that is nearer to us (for M31 the north-west
side); the disc's in-plane y axis points to the far side.
"""

from __future__ import annotations

import math

import numpy as np


def radec_unit(ra_deg, dec_deg) -> np.ndarray:
    ra, dec = np.radians(np.asarray(ra_deg, dtype=np.float64)), np.radians(np.asarray(dec_deg, dtype=np.float64))
    return np.stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)], axis=-1)


class InclinedDisc:
    def __init__(self, ra_deg: float, dec_deg: float, distance_pc: float, pa_deg: float, incl_deg: float,
                 near_side_pa_deg: float):
        self.distance = float(distance_pc)
        self.los = radec_unit(ra_deg, dec_deg)                      # towards the centre
        ra, dec = math.radians(ra_deg), math.radians(dec_deg)
        east = np.array([-math.sin(ra), math.cos(ra), 0.0])
        north = np.cross(self.los, east)
        pa = math.radians(pa_deg)
        self.major = math.sin(pa) * east + math.cos(pa) * north     # on the sky, at PA pa_deg
        near = math.radians(near_side_pa_deg)
        near_dir = math.sin(near) * east + math.cos(near) * north
        if abs(float(near_dir @ self.major)) > 1e-6:
            raise ValueError('the near side must lie on the minor axis (PA +- 90 degrees)')
        far_sky = -near_dir
        i = math.radians(incl_deg)
        # In-plane y: towards the far side, foreshortened on the sky by cos i and receding by sin i.
        self.y_axis = math.cos(i) * far_sky + math.sin(i) * self.los
        self.normal = np.cross(self.major, self.y_axis)
        self.centre = self.los * self.distance

    def place(self, ra_deg, dec_deg) -> tuple[np.ndarray, np.ndarray]:
        """Where each line of sight meets the disc plane: (xyz pc from the SSB, depth pc)."""
        u = radec_unit(ra_deg, dec_deg).reshape(-1, 3)
        t = float(self.centre @ self.normal) / (u @ self.normal)
        return u * t[:, None], t - self.distance

    def to_icrs(self, x, y, z) -> np.ndarray:
        """Disc-frame coordinates (pc; x along the major axis, y in the plane towards
        the far side, z along the normal) to ICRS positions from the SSB."""
        x, y, z = (np.asarray(a, dtype=np.float64) for a in (x, y, z))
        return (self.centre + x[..., None] * self.major + y[..., None] * self.y_axis
                + z[..., None] * self.normal)

    def depth_of(self, xyz) -> np.ndarray:
        """Distance from the SSB minus the centre's: how far behind (+) or in front (-)."""
        return np.linalg.norm(np.asarray(xyz, dtype=np.float64), axis=-1) - self.distance
