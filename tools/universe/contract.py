"""The vocabulary every file of a build shares (docs/universe/FORMATS.md 1).

One place for the allowed units, origins and layers, so a header, a JSON
envelope and the meta.json manifest cannot each grow their own spelling.
"""

import re
from dataclasses import dataclass

# Length unit of a file's coordinates. The engine reads it from each file.
UNITS = ('km', 'AU', 'pc', 'Mpc')

# Where a file's coordinates are measured from.
ORIGINS = ('geocentre', 'heliocentre', 'SSB')

# Axes of point coordinates. Every positional file is ICRS; SBF1 elements
# alone are referred to the ecliptic (they are orbital elements, not points).
FRAME_ICRS = 'ICRS'
FRAME_ECLIPTIC = 'ecliptic-J2000'

ID_RE = re.compile(r'[a-z0-9][a-z0-9_]*')         # layer ids, credit ids, attribute names
BUILD_RE = re.compile(r'u-[0-9]{8}-[0-9a-f]{7}')  # u-YYYYMMDD-<7 hex of the input hash>
FILE_RE = re.compile(r'[a-z][a-z0-9_]*\.(upc|bin|json|jpg|png)')
# A published file's path under universe/: the build that first wrote it, then
# its name. The header's `build` names that folder, so unchanged data keeps
# its URL (and its bytes) from one publish to the next.
STAMPED_PATH_RE = re.compile(r'(u-[0-9]{8}-[0-9a-f]{7})/([a-z][a-z0-9_]*\.(?:upc|bin|json|jpg|png))')

# The fraction boundaries of DATA-DESIGN A6. Tier k holds u in [F[k], F[k+1]).
TIER_FRACTIONS = (0.0, 0.05, 0.10, 0.20, 0.40, 1.00)

# The fraction edges BOTH web layers (web_real and web_fill) are written at:
# the design's F with 0.01 added below 0.05, so the first open of the map is
# light (decision 45: tier 0 of the real web and the fill together about
# 5 MB, against 25 MB at 0.05), and the two tiers too large for one file split
# at 0.30 and 0.70. Fixed, so every fill edge is a real-web edge whatever the
# counts are (the equal-fraction rule; assemble re-checks it).
WEB_TIER_EDGES = (0.0, 0.01, 0.05, 0.10, 0.20, 0.30, 0.40, 0.70, 1.00)


@dataclass(frozen=True)
class Layer:
    """What a build's files for one layer must look like."""
    id: str
    format: str            # 'upc1' | 'sbf1' | 'json' | 'image' | 'tiles1'
    unit: str | None       # None for images and tiles
    origin: str
    simulated: bool
    tiering: str | None    # upc1 only: 'uniform' | 'priority' | 'single' | 'regions'
    required: bool         # must be present in a complete (publishable) build


# Order here is the order of files in meta.json.
LAYERS = {layer.id: layer for layer in (
    Layer('earth_color',    'image', None,  'geocentre',   False, None,       True),
    Layer('moon_color',     'image', None,  'geocentre',   False, None,       False),
    Layer('saturn_color',   'image', None,  'geocentre',   False, None,       False),
    # the Sun's real full-disc picture of one date (builders/sundisc.py; js/universe/sun.js SUN_DISC_LAYER)
    Layer('sun_disc',       'image', None,  'heliocentre', False, None,       False),
    # Saturn's rings' radial optical-depth profile from a Cassini occultation (builders/rings.py; one row of RGBA8,
    # js/universe/layers/rings.js RINGS_PROFILE_LAYER)
    Layer('saturn_rings',   'image', None,  'geocentre',   False, None,       False),
    # tiles1 body folders (FORMATS.md 6): named in meta.json's `tiles` list, never in `files`;
    # published at universe/tiles/<body>/ (tiles1.py).
    Layer('earth_tiles',    'tiles1', None, 'geocentre',   False, None,       False),
    Layer('moon_tiles',     'tiles1', None, 'geocentre',   False, None,       False),
    # planet maps (bodytiles.PLANET_MAPS; venus = Magellan radar, venusclouds = cloud tops; sun only from a
    # synoptic map, none pinned)
    *(Layer(f'{body}_tiles', 'tiles1', None, 'geocentre', False, None, False)
      for body in ('mercury', 'venus', 'venusclouds', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
                   'sun')),
    Layer('smallbodies',    'sbf1',  'AU',  'heliocentre', False, None,       True),
    Layer('spacecraft',     'json',  'AU',  'heliocentre', False, None,       True),
    Layer('stars_near',     'upc1',  'pc',  'SSB',         False, 'priority', True),
    Layer('stars_bright',   'upc1',  'pc',  'SSB',         False, 'priority', False),
    Layer('stars_named',    'json',  'pc',  'SSB',         False, None,       True),
    Layer('milkyway_model', 'upc1',  'pc',  'SSB',         False, 'single',   True),
    Layer('milkyway_stars', 'upc1',  'pc',  'SSB',         False, 'regions',  False),
    Layer('milkyway_sim',   'upc1',  'pc',  'SSB',         True,  'regions',  False),
    Layer('andromeda_stars', 'upc1', 'pc',  'SSB',         False, 'regions',  False),
    Layer('andromeda_sim',  'upc1',  'pc',  'SSB',         True,  'regions',  False),
    Layer('localvolume',    'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('web_real',       'upc1',  'Mpc', 'SSB',         False, 'uniform',  True),
    Layer('web_fill',       'upc1',  'Mpc', 'SSB',         True,  'uniform',  True),
    Layer('clusters',       'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('structures',     'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('landmarks',      'json',  'Mpc', 'SSB',         False, None,       True),
)}

FORMAT_BY_EXTENSION = {'upc': 'upc1', 'bin': 'sbf1', 'json': 'json', 'jpg': 'image', 'png': 'image'}

# What an image cannot say itself, handed over by its builder's fragment (`images`) and kept in its meta.json
# entry: every image its layer, licence and credits; some layers more (FORMATS.md 4). The Sun's full-disc
# picture: `date` (ISO 8601 UTC, when it was taken) and `disc` {cx, cy, r} (the disc's centre as shares of the
# picture's width and height from its top-left corner, its radius as a share of the width), which
# js/universe/sun.js parseSunDisc reads. Saturn's rings' profile: `profile` {format, inner_km, outer_km,
# colour_illustrative} (rings.js RING_PROFILE_FORMAT, the radial range of its one row in km, and that its colour is
# illustrative), which js/universe/layers/rings.js ringProfileMeta reads.
IMAGE_INFO_KEYS = ('layer', 'license', 'credit_ids')
IMAGE_EXTRA_KEYS = {'sun_disc': ('date', 'disc'), 'saturn_rings': ('profile',)}


def image_info_keys(layer: str) -> tuple:
    return IMAGE_INFO_KEYS + IMAGE_EXTRA_KEYS.get(layer, ())


# ------------------------------------------------ the galaxy-model layers --
#
# FORMATS.md section 2a. Tiered by priority (brightest first, fraction null).
# Tier 0 is one all-sky file (region null); every further tier is split into
# sky regions: HEALPix NESTED pixels at the layer's order, of the direction
# from the SSB in ICRS (tools/universe/healpix.py). All tiers of a layer
# share one lattice: milkyway_* centred on the Galactic centre, andromeda_*
# on M31, step 1 pc (int16 reaches 32.8 kpc either side of the centre).

@dataclass(frozen=True)
class GalaxyLayer:
    """What a galaxy-model layer's files carry beyond the UPC1 basics."""
    healpix_order: int     # the order of every region file of the layer
    attrs: tuple           # the u8 blocks after cls, in this order
    scaled: tuple          # those of them with an attr_scales entry (GALAXY_SCALES)
    kind: str              # every point's cls kind (upc.KIND key)
    source: str            # every point's cls source (upc.SOURCE key)
    header: tuple          # top-level header fields required besides healpix_order and region


_ANDROMEDA_HEADER = ('depth', 'depth_model', 'band', 'colour_system')
_SIM_HEADER = ('model', 'components', 'seed')

GALAXY_LAYERS = {
    'milkyway_stars': GalaxyLayer(1, ('abs_g', 'bp_rp'), ('abs_g', 'bp_rp'), 'star', 'gaia_dr3',
                                  ('selection',)),
    'milkyway_sim': GalaxyLayer(1, ('abs_g', 'bp_rp', 'comp'), ('abs_g', 'bp_rp'), 'star', 'simulated',
                                ('selection', 'completeness') + _SIM_HEADER),
    'andromeda_stars': GalaxyLayer(6, ('abs_mag', 'colour', 'depth_pc'), ('abs_mag', 'colour', 'depth_pc'),
                                   'star', 'phat', ('selection',) + _ANDROMEDA_HEADER),
    'andromeda_sim': GalaxyLayer(6, ('abs_mag', 'colour', 'comp'), ('abs_mag', 'colour'), 'star', 'simulated',
                                 ('selection',) + _SIM_HEADER + _ANDROMEDA_HEADER),
}

# The u8 scales of the galaxy layers: value = min + bin / max_bin * (max - min).
# abs_g reaches -10, not the -5 of stars_near: giants several kpc away are brighter than -5.
GALAXY_SCALES = {
    'abs_g': {'min': -10.0, 'max': 15.0, 'max_bin': 255},
    'bp_rp': {'min': -0.5, 'max': 4.5, 'max_bin': 254, 'missing': 255},
    'abs_mag': {'min': -10.0, 'max': 6.0, 'max_bin': 255},
    'colour': {'min': -1.0, 'max': 5.0, 'max_bin': 254, 'missing': 255},
    'depth_pc': {'min': -30000.0, 'max': 30000.0, 'max_bin': 254},
}

# Values of comp (the milkyway_model list, shared; in andromeda_sim value 3 is
# the star-forming ring and arms).
GALAXY_COMPONENTS = ('thin_disc', 'thick_disc', 'bar_bulge', 'spiral_arm', 'halo', 'globular_cluster')

# Size budget of the four layers together (decision 23 and the brief): the
# real stars come first and the simulated layers shrink to fit.
GALAXY_BUDGET = {'bytes': 40_000_000, 'tier0_bytes': 1_000_000, 'tier0_points': 60_000,
                 'real_stars': 1_100_000}


# ------------------------------------------- tiles1: planet surface tiles --
#
# FORMATS.md section 6. The channels a body folder may hold and the encoding of
# the `aux` channel (relief), shared by the writer (builders/bodytiles.py,
# builders/bodyrelief.py); js/universe/relief.js repeats these numbers and
# tests/unit.mjs checks it against a fixture this writer made.

TILES1_CHANNELS = ('color', 'aux', 'earthx', 'clouds')
TILES1_EXTENSION = {'color': 'jpg', 'aux': 'png'}

# aux: 8-bit RGB PNG, no colour management (the bytes are data, not sRGB).
#   R, G = the tangent-space normal's x (along T, the face's right axis made
#          tangent to the sphere) and y (along B = N x T, about the face's up
#          axis): v = 128 + round(127 x) clipped to 1..255; x = (v - 128) / 127,
#          so 0 and +-1 are exact. z = sqrt(max(0, 1 - x^2 - y^2)) (outward).
#   B    = height above the body's reference sphere: h_m = offset_m + scale_m * B,
#          offset_m and scale_m per body in index.json (channels.aux.height).
AUX_NORMAL_ZERO = 128
AUX_NORMAL_UNIT = 127
# Relief is stored at true scale: slopes come from heights in metres on a
# sphere of the body's real radius. A display exaggeration, if ever applied, is
# a named setting of the renderer, flagged on the card; the data never carry one.
AUX_VERTICAL_EXAGGERATION = 1.0
