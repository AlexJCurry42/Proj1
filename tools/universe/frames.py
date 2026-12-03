"""Frames and coordinates (docs/universe/FORMATS.md 1.1 and 4.3).

Every positional file is ICRS, right-handed Cartesian: +X toward (RA 0,
Dec 0), +Y toward (RA 90, Dec 0), +Z toward the north celestial pole.

The three matrices take ICRS vectors to another frame: v_frame = M @ v_icrs.
Their rows are the target frame's axes written in ICRS, so the transpose
goes back. They are the values of DATA-DESIGN Appendix B, computed there
with astropy 8.0; they are constants here (not recomputed through a library)
so that no dependency upgrade can move a published position. The tests check
them against the directions the appendix quotes.
"""

import numpy as np

ICRS_TO_GALACTIC = np.array([
    [-0.0548756577126, -0.8734370519556, -0.4838350736167],
    [0.4941094371927, -0.4448297212233, 0.7469821839867],
    [-0.8676661375597, -0.1980763372730, 0.4559838136873],
])

ICRS_TO_SUPERGALACTIC = np.array([
    [0.3750155557030, 0.3413588718562, 0.8618801851683],
    [-0.8983204377276, -0.0957271002489, 0.4287851600030],
    [0.2288749093754, -0.9350456902649, 0.2707504994924],
])

# Mean ecliptic of J2000: a rotation about +X by the obliquity 23.4392911 deg.
OBLIQUITY_J2000_DEG = 23.4392911
ICRS_TO_ECLIPTIC = np.array([
    [1.0, 0.0, 0.0],
    [0.0, 0.9174821299150, 0.3977769994440],
    [0.0, -0.3977769994440, 0.9174821299150],
])

MATRICES = {
    'icrs_to_galactic': ICRS_TO_GALACTIC,
    'icrs_to_supergalactic': ICRS_TO_SUPERGALACTIC,
    'icrs_to_ecliptic': ICRS_TO_ECLIPTIC,
}

# Directions quoted in DATA-DESIGN Appendix B, as (RA, Dec) in degrees.
GALACTIC_CENTRE_RADEC = (266.4050, -28.9362)
NORTH_GALACTIC_POLE_RADEC = (192.8595, 27.1283)
NORTH_SUPERGALACTIC_POLE_RADEC = (283.7541, 15.7089)
CMB_APEX_GALACTIC = (264.021, 48.253)            # Planck Collaboration I 2020, A&A 641, A1
CMB_APEX_RADEC = (167.942, -6.944)
HELIOSPHERE_NOSE_ECLIPTIC = (255.7, 5.1)         # McComas et al. 2015
HELIOSPHERE_NOSE_RADEC = (255.04, -17.60)


def unit_vector(lon_deg, lat_deg) -> np.ndarray:
    """Unit vector(s) for longitude and latitude in degrees (RA and Dec in
    ICRS; l and b in Galactic; and so on). Shape (..., 3)."""
    lon, lat = np.radians(lon_deg), np.radians(lat_deg)
    return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], axis=-1)


def radec_to_xyz(ra_deg, dec_deg, distance) -> np.ndarray:
    """(RA, Dec, distance) -> ICRS Cartesian in the distance's unit, (..., 3)."""
    return unit_vector(ra_deg, dec_deg) * np.asarray(distance, dtype=np.float64)[..., None]


def xyz_to_radec(xyz):
    """ICRS Cartesian -> (RA in [0, 360), Dec, distance). At the origin RA and
    Dec are returned as 0."""
    xyz = np.asarray(xyz, dtype=np.float64)
    x, y, z = xyz[..., 0], xyz[..., 1], xyz[..., 2]
    d = np.sqrt(x * x + y * y + z * z)
    ra = np.degrees(np.arctan2(y, x)) % 360.0
    dec = np.degrees(np.arctan2(z, np.hypot(x, y)))
    return ra, dec, d


def to_frame(matrix, xyz_icrs) -> np.ndarray:
    """ICRS vector(s) -> the frame of `matrix`."""
    return np.asarray(xyz_icrs, dtype=np.float64) @ np.asarray(matrix).T


def from_frame(matrix, xyz_frame) -> np.ndarray:
    """Vector(s) in the frame of `matrix` -> ICRS (the matrix is orthonormal,
    so its transpose is its inverse)."""
    return np.asarray(xyz_frame, dtype=np.float64) @ np.asarray(matrix)


def frame_lonlat_to_radec(matrix, lon_deg, lat_deg):
    """Longitude and latitude in another frame (for example Galactic l, b)
    -> ICRS (RA, Dec) in degrees."""
    ra, dec, _ = xyz_to_radec(from_frame(matrix, unit_vector(lon_deg, lat_deg)))
    return ra, dec


def radec_to_frame_lonlat(matrix, ra_deg, dec_deg):
    """ICRS (RA, Dec) -> longitude and latitude in the frame of `matrix`."""
    lon, lat, _ = xyz_to_radec(to_frame(matrix, unit_vector(ra_deg, dec_deg)))
    return lon, lat


def sky_basis(ra_deg, dec_deg) -> np.ndarray:
    """Right-handed axes at a direction on the sky, as the rows of a 3 x 3
    matrix in ICRS: along the line of sight (away from us), toward
    increasing RA (east), toward increasing Dec (north). Usable directly as
    the `rot` of an ellipsoid in structures.json."""
    ra, dec = np.radians(ra_deg), np.radians(dec_deg)
    radial = np.array([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])
    east = np.array([-np.sin(ra), np.cos(ra), 0.0])
    north = np.array([-np.sin(dec) * np.cos(ra), -np.sin(dec) * np.sin(ra), np.cos(dec)])
    return np.stack([radial, east, north])


def angular_separation_deg(ra1, dec1, ra2, dec2):
    """Great-circle angle between two directions, degrees."""
    a, b = unit_vector(ra1, dec1), unit_vector(ra2, dec2)
    cross = np.linalg.norm(np.cross(a, b), axis=-1)
    return np.degrees(np.arctan2(cross, (a * b).sum(axis=-1)))


def matrices_for_meta() -> dict:
    """meta.json -> frames: each matrix as three rows of three numbers."""
    return {name: [[float(x) for x in row] for row in m] for name, m in MATRICES.items()}

