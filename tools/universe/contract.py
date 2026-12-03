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

# The fraction boundaries of DATA-DESIGN A6. Tier k holds u in [F[k], F[k+1]).
TIER_FRACTIONS = (0.0, 0.05, 0.10, 0.20, 0.40, 1.00)


@dataclass(frozen=True)
class Layer:
    """What a build's files for one layer must look like."""
    id: str
    format: str            # 'upc1' | 'sbf1' | 'json' | 'image'
    unit: str | None       # None for images
    origin: str
    simulated: bool
    tiering: str | None    # upc1 only: 'uniform' | 'priority' | 'single'
    required: bool         # must be present in a complete (publishable) build


# Order here is the order of files in meta.json.
LAYERS = {layer.id: layer for layer in (
    Layer('earth_color',    'image', None,  'geocentre',   False, None,       True),
    Layer('smallbodies',    'sbf1',  'AU',  'heliocentre', False, None,       True),
    Layer('spacecraft',     'json',  'AU',  'heliocentre', False, None,       True),
    Layer('stars_near',     'upc1',  'pc',  'SSB',         False, 'priority', True),
    Layer('stars_bright',   'upc1',  'pc',  'SSB',         False, 'priority', False),
    Layer('stars_named',    'json',  'pc',  'SSB',         False, None,       True),
    Layer('milkyway_model', 'upc1',  'pc',  'SSB',         False, 'single',   True),
    Layer('localvolume',    'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('web_real',       'upc1',  'Mpc', 'SSB',         False, 'uniform',  True),
    Layer('web_fill',       'upc1',  'Mpc', 'SSB',         True,  'uniform',  True),
    Layer('clusters',       'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('structures',     'json',  'Mpc', 'SSB',         False, None,       True),
    Layer('landmarks',      'json',  'Mpc', 'SSB',         False, None,       True),
)}

FORMAT_BY_EXTENSION = {'upc': 'upc1', 'bin': 'sbf1', 'json': 'json', 'jpg': 'image', 'png': 'image'}
