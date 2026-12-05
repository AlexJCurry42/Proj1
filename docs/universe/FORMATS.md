# Universe map (v119): data formats as implemented

Short normative reference (demo stage). Reference implementation: tools/universe/
(Python writers and readers) and js/universe/upc.js, js/universe/sbf.js (the app's
decoders). Contract updates U1 to U7 (CONTRACT-UPDATES.md) are implemented as stated.
Where this file and DATA-DESIGN.md Part A differ, this file wins.

## 1. Common rules
- Frame ICRS, right-handed: +X to (RA 0, Dec 0), +Y to (RA 90, Dec 0), +Z north celestial pole.
  Units `km`, `AU`, `pc`, `Mpc`; origins `geocentre`, `heliocentre`, `SSB`. Every file states them.
- UPC1 and SBF1 share one framing: 4-byte ASCII magic, uint32 LE header length H (a multiple
  of 4), H bytes of UTF-8 JSON padded with spaces (0x20); the body starts at 8 + H.
  (SBF1 therefore has no "magic + count" prefix: its count is in the header.)
- Header extras (U2): unknown TOP-LEVEL fields are tolerated and preserved. Objects nested in a
  binary header (`lattice`, `attrs[i]`, `attr_scales.<name>`, SBF1 `classes[i]`, `named[i]`) have
  exactly their defined fields. JSON layer envelopes and items may carry extra fields.
- Provenance fields in every header and envelope: `simulated`, `source`, `license`,
  `credit_ids` (U4, non-empty list of distinct ids), `build` (`u-YYYYMMDD-hhhhhhh`): the build
  that first wrote the file, which is also the folder it is published in (section 4).

## 2. UPC1 point files
```
0      4   "UPC1"
4      4   uint32 LE H
8      H   JSON header, space padded
8+H    P   positions: per point 3 zigzag LEB128 varints (dx, dy, dz) against the previous
           point (the first against 0,0,0); P = header.posBytes; then 0-3 zero bytes to 4
...        attrs[0] = cls: varint pairs (run length >= 1, 16-bit value), zero-padded to 4
...        attrs[1..]: enc "u8", exactly N bytes each, zero-padded to 4
```
Required header fields: `layer, tier, fraction, count (>= 1), unit, frame ("ICRS"), origin,
lattice {center: [x,y,z] float64, step > 0}, order ("morton"), posBytes, attrs [{name, enc,
bytes}], simulated, source, license, credit_ids, build`. Position = center + v * step, v int16.
- Order: ascending 48-bit Morton key of (v + 32768), bit i of x/y/z at key bit 3i/3i+1/3i+2;
  ties by cls, then by the further attribute bytes (so the bytes depend only on the content).
- Canonical encoding is required: varints in their shortest form (positions at most 3 bytes,
  cls at most 5), consecutive cls runs hold different values. Total length must equal
  8 + H + all blocks with padding exactly; padding bytes are zero.
- `fraction`: [lo, hi) for uniformly sampled layers (web_real, web_fill); null for star tiers
  (by priority, U5); [0, 1] for the single-file milkyway_model. All tiers of a layer share one lattice (U5).
- Defined extras: `attr_scales` {name: {min, max, max_bin, missing?}}: value = min + bin /
  max_bin * (max - min); `missing` > max_bin; a stored byte is <= max_bin or == missing.
  `schematic: true` = a model, not measurements. Blocks in use: stars `abs_g` (-5..20,
  max_bin 255), `bp_rp` (-0.5..4.5, max_bin 254, missing 255); Milky Way `comp` (0 thin disc,
  1 thick disc, 2 bar/bulge, 3 spiral arm, 4 halo, 5 globular cluster).
- An attribute block whose enc is not "u8", or whose length is not N, is rejected.
- `parseUPC(buffer)` returns `{ header, count, points: Int16Array(4N) of x, y, z, cls, attrs:
  {name: Uint8Array(N)} }`; it throws on anything malformed.

`cls` (16 bits): bits 0-2 kind (0 galaxy, 1 red, 2 blue, 3 quasar, 4 star, 5 star cluster,
6 model particle; 7 rejected); 3-4 environment (0 void, 1 wall, 2 filament, 3 node), meaningful
only with bit 7 set, and must be zero when bit 7 is clear; 5 group-compressed; 6
redshift-independent distance; 7 environment classified (U3); 8-11 source (0 desi_dr1,
1 sdss_dr17, 2 6dfgs, 3 2mrs, 4 milliquas, 5 2dfgrs, 6 gaia_dr3, 7 hipparcos, 8 lvdb, 9 model,
10 phat (the Panchromatic Hubble Andromeda Treasury, andromeda_stars), 15 simulated; 11-14
rejected); 12-15 must be zero. Agreement rule: header `simulated` true iff
every point has source 15, false iff none has; meta.json's entry must agree too
(`checkAgainstManifest`). The credit id of a per-point source is the source key (U4).

`decoded_sha256` (meta.json, U5) = sha256 of `points` as little-endian int16, then each further
attribute block's N bytes in header order.

## 2a. The galaxy-model layers (decisions 23, 38, 42)
Four UPC1 layers, pc, origin SSB, tiering `regions` (tools/universe/contract.py `GALAXY_LAYERS`,
`GALAXY_SCALES`; writer tools/universe/regions.py):

| Layer | simulated | cls kind, source (every point) | u8 blocks after cls | HEALPix order | Lattice centre (step 1 pc) |
|---|---|---|---|---|---|
| `milkyway_stars` | false | 4 star, 6 gaia_dr3 | `abs_g`, `bp_rp` | 1 (48 regions) | the Galactic centre |
| `milkyway_sim` | true | 4 star, 15 simulated | `abs_g`, `bp_rp`, `comp` | 1 | the Galactic centre |
| `andromeda_stars` | false | 4 star, 10 phat | `abs_mag`, `colour`, `depth_pc` | 6 (0.92 deg pixels) | M31 |
| `andromeda_sim` | true | 4 star, 15 simulated | `abs_mag`, `colour`, `comp` | 6 | M31 |

- **Tiers by brightness, regions by sky.** Fraction null. Points are ranked brightest first;
  tier 0 is ONE all-sky file (`<layer>_t0.upc`, region null), the light overview loaded with the
  map. Each further tier k holds the next points in rank and is split into one file per HEALPix
  NESTED pixel (`<layer>_t<k>_r<pixel, zero-padded>.upc`) of the direction from the SSB, ICRS
  (RA as longitude), at the layer's order; empty regions have no file. The region of a point is
  that of its stored (quantised) position. More real stars later are more or larger tiers: the
  format does not change. All tiers share one lattice (U5): int16 at 1 pc reaches 32.8 kpc.
- **Header fields (top level, all required):** `healpix_order` (int, the table's) and `region`
  (null in tier 0, else the pixel); `selection` (what was chosen and why, the brightness order);
  `attr_scales` exactly `GALAXY_SCALES` for the scaled blocks: `abs_g` -10..15 (max_bin 255;
  wider than stars_near's -5..20 because giants kpc away are brighter than -5), `bp_rp` -0.5..4.5
  (254, missing 255), `abs_mag` -10..6 (255), `colour` -1..5 (254, missing 255), `depth_pc`
  -30000..30000 (254). `comp` is unscaled: 0 thin disc, 1 thick disc, 2 bar/bulge, 3 spiral arm
  (in Andromeda: the star-forming ring and arms), 4 halo, 5 globular cluster.
  Simulated layers also: `model` (the structural model, with citations), `components` (the comp
  list), `seed` (int; the draw is deterministic); milkyway_sim also `completeness` (the rule that
  keeps it only where the real stars are incomplete). Both andromeda layers also: `depth`
  (`"modelled"`), `depth_model` (the disc model: inclination, position angle, near side, with
  sources), `band` (what `abs_mag` is in, e.g. `hst_acs_f814w_vega`) and `colour_system` (what
  `colour` is, e.g. `hst_acs_f475w_minus_f814w_vega`). `depth_pc` is the modelled offset along
  the line of sight from M31's distance, positive = farther.
- **meta.json entries** of these layers carry two more fields, `healpix_order` and `region`
  (the header's), so the engine can choose regions near the eye without fetching headers. A
  (layer, tier, region) names one file; tier 0 has exactly one file.
- Real and simulated never share a file: the validator holds every point to its layer's one kind
  and one source, and every region file's points to its pixel.

## 3. SBF1 small bodies
Framing as section 1, magic "SBF1". Header: `layer ("smallbodies"), count, epoch_tdb_jd, unit
("AU"), frame ("ecliptic-J2000"), origin ("heliocentre"), classes [{id, key, count}] for all 9
classes, named [{index, name}] ascending (U7), simulated (false), source, license, credit_ids,
build`. Then 16 bytes per body, little-endian: float32 a (AU, > 0); uint16 e = q/65536 (closed
orbits only, U7); uint16 i; uint16 node, peri, M = q * 360/65536 deg; uint8 H; uint8 class (0 main
belt, 1 NEO, 2 Jupiter trojan, 3 Hilda, 4 Centaur, 5 classical KBO, 6 resonant TNO,
7 scattered/detached, 8 showcase). Order: class, then H byte.
- **H byte (decided):** byte = round((H + 2) * 10) clamped to 0..254, so H = byte / 10 - 2 covers
  -2.0 to 23.4 in 0.1 steps (Pluto and Eris have negative H); 255 means "no H".
- **Inclination (decided):** keeps i = q * 180/65535 deg (0 and 180 both exact; inclination is not
  periodic), while node, peri and M use 360/65536 so their codes wrap (U7).

## 4. meta.json (universe/meta.json, the only fixed path)
Top level: `format (1), build, base ("", relative to meta.json's URL, U5), fixture?
(true only for the test fixture), cosmology, constants, frames {icrs_to_galactic,
icrs_to_supergalactic, icrs_to_ecliptic} (rows = target axes in ICRS), distance_table {z,
dc_Mpc, lookback_Gyr, age_Gyr} (600 rows: z = 0, then log-spaced 1e-4..1100), nr {web_real?,
web_fill?: [[r_lo, r_hi, points per Mpc^3 at f = 1]]}, scale_anchors [{id, label, r, unit}]
(ascending), cls {kinds, environments, sources}, files, credits {id: {short, text, url|null,
license}}, accuracy {layer: sentence}`, tiles? (body tiles, section 6; their layers count for
`credits` and `accuracy`).
Paths: a file lives at universe/<stamp>/<name>, <stamp> being the build that first wrote it; a
later build that leaves the file unchanged names the same path, so a URL's bytes never change
and a publish adds only changed files and deletes only those meta.json no longer names
(tools/universe/publish.py). `build` is the id of the whole set (from its content). A meta.json
written before stamps has base "<build>/" and bare names; readers still accept it.
File entry: `id, path ("<stamp>/" + id + extension, where <stamp> is the file's header `build`),
format (upc1|sbf1|json|image), layer, tier, fraction,
count, unit, origin, simulated, bytes, sha256, license, credit_ids` plus `decoded_sha256` (UPC1)
or `width, height, media_type` (image). `tier` is an integer for UPC1 files and null otherwise
(demo stage). Files are ordered by layer, then tier, then id. Layers and their unit/origin are fixed in
tools/universe/contract.py: earth_color, moon_color, smallbodies, spacecraft, stars_near, stars_bright, stars_named,
milkyway_model, milkyway_stars, milkyway_sim (simulated), andromeda_stars, andromeda_sim (simulated),
localvolume, web_real, web_fill (simulated), clusters, structures, landmarks. Region-tiered layers
add `healpix_order` and `region` to their entries (section 2a).
The image layers (earth_color, moon_color) are equirectangular JPEG or PNG, 2:1, centred on
longitude 0, top row north; the Moon's longitude 0 is the mean sub-Earth point (built by
tools/universe/builders/globes.py, which names them in `images` of its manifest fragment).
The image layer `sun_disc` (tools/universe/builders/sundisc.py; js/universe/sun.js parseSunDisc) is ONE real
full-disc picture of the Sun (SDO HMI continuum, limb-darkened as measured, grey JPEG, at most 2048 px, solar
north up, outside 1.02 radii black). Its entry adds `date` (ISO 8601 UTC, YYYY-MM-DDTHH:MM:SSZ, when it was
taken) and `disc` {cx, cy, r}: the disc's centre as shares of the width and height from the top-left corner
(pixel i spans [i, i+1)) and its radius as a share of the width (contract.IMAGE_EXTRA_KEYS; the fragment's
`images` entry carries them and gather keeps them).
The image layer `saturn_rings` (tools/universe/builders/rings.py; js/universe/layers/rings.js ringProfileMeta,
setProfile) is Saturn's rings' radial profile from ONE Cassini radio occultation (PDS Ring-Moon Systems Node): a PNG
of one row (height 1) of RGBA8 texels, texel i covering [i, i+1) / width of the radial range; rgb an ILLUSTRATIVE
linear colour by region, a = 1 - exp(-normal optical depth) (0 where the occultation has no samples). Its entry adds
`profile` {format (rings.js RING_PROFILE_FORMAT, the exact string), inner_km, outer_km (the range, km from Saturn's
centre: rings.js RING_INNER_KM, RING_OUTER_KM), colour_illustrative (true)}. The app takes it only when all of these
match its own and `simulated` is false; it is fetched once Saturn is approached (scene.js SCENE_APPROACH_LAYERS),
never at first open, and draws both the rings and their shadow on Saturn's globe.
Apply the equal-fraction rule only to web_real and web_fill; every web_fill tier boundary is
also a web_real tier boundary. Both are written at the edges 0, .01, .05, .10, .20, .30, .40, .70, 1.0
(contract.WEB_TIER_EDGES); the fill stops at 0.10.

## 5. JSON layers (U6)
Envelope: `layer, count, unit, frame ("ICRS"), origin, simulated (false), source, license,
credit_ids, build, items` (spacecraft also `epoch_tdb_jd`; heliocentric ICRS, AU, AU/day, U7).
Every item has `id` (lower case `[a-z0-9][a-z0-9_.:+-]*`, at most 64 characters, unique in
its file) and `xyz_<unit>`. Item fields per layer are in tools/universe/jsonlayer.py
(`*_FIELDS`); `xyz` must equal (ra, dec, distance) to 0.05%, and redshift-derived distances and
times must follow from z under the one cosmology.

## 6. tiles1: planet surface tiles (cube-sphere quadtree)
Writer tools/universe/builders/bodytiles.py (tests: builders/tests/test_bodytiles.py); reader
js/universe/bodytiles.js, bodystream.js. Published by the build pipeline (tools/universe/tiles1.py,
tests/test_tiles_publish.py) as below.

**In a build.** A body folder is published at the fixed path `universe/tiles/<body>/` (not in a
<stamp>/ folder) and named in meta.json's `tiles` list, one entry per layer `<body>_tiles`
(earth_tiles, moon_tiles; contract.py, format `tiles1`), ordered by layer:
`{id (= layer), layer, body, format "tiles1", path "tiles/<body>/index.json" (relative to meta.json),
bytes, sha256 (of index.json), count (tile files), tile_bytes, tiles_sha256, simulated (the index's;
false), license, credit_ids}`. `tiles_sha256` = sha256 of the lines `<path in the body folder>\0<sha256
of the file>\n`, one per tile, in sorted path order; the builder also writes it into index.json, so a
changed tile always changes the index (sw.js forgets a body's cached tiles when its index changes).
The folder holds exactly index.json and the tiles its presence bitmaps name (validate.py and
check_build.mjs refuse anything missing or extra). These are the one exception to "a URL's bytes
never change": publish.py replaces a body folder's changed files and deletes the tiles the new index
no longer names. The builder hands a body over in `manifest-bodytiles-<body>.json`: `{credits,
accuracy: {<body>_tiles}, tiles: {<body>_tiles: {dir (the folder, relative to the fragment), license,
credit_ids, count, tile_bytes, tiles_sha256, index_sha256, ...}}}`; gather reuses a body from the
published build or an earlier run like any layer. Tiles cut from a `--from-file` picture carry the
licence "test picture" and are refused by `--forbid-fixture`; a relief channel without a pinned,
licensed source gets no fragment.

**Body-fixed frame.** Right-handed, unit sphere: +X = (longitude 0, latitude 0), +Y = (longitude
90 E, latitude 0), +Z = the north pole. Longitude is east-positive. Earth: longitude 0 Greenwich;
Moon: mean Earth / polar axis frame, longitude 0 the mean sub-Earth point (as the equirectangular
sources, section 4). lon = atan2(y, x), lat = atan2(z, hypot(x, y)).

**Faces.** Index, centre c, right axis r (tile x and pixel column grow along it), up axis u (tile y
and pixel row grow along -u, row 0 at the top). r x u = c, so every face reads unmirrored from outside.

| face | c | r | u | what it shows |
|---|---|---|---|---|
| 0 | +X | +Y | +Z | longitude 0 at the centre, north up, east right |
| 1 | +Y | -X | +Z | longitude 90 E at the centre, north up |
| 2 | -X | -Y | +Z | longitude 180 at the centre, north up |
| 3 | -Y | +X | +Z | longitude 90 W at the centre, north up |
| 4 | +Z | +Y | -X | north pole at the centre; up = towards longitude 180, right = towards 90 E; its bottom edge meets face 0's top edge |
| 5 | -Z | +Y | +X | south pole at the centre; up = towards longitude 0, right = towards 90 E; its top edge meets face 0's bottom edge |

**Equal-angle (tangent) mapping.** Face coordinates a (right), b (up) in [-1, 1].
- Inverse (face, a, b) -> direction: d = normalize(c + tan(pi a / 4) r + tan(pi b / 4) u).
- Forward direction d -> (face, a, b): face = the face maximising d . c (ties: the lowest index);
  a = (4 / pi) atan2(d . r, d . c), b = (4 / pi) atan2(d . u, d . c).
- Along a face's centre lines texels are exactly 90 / (254 * 2^L) degrees; elsewhere they are at
  most sqrt(2) smaller in one direction (at edge midpoints).

**Levels and tiles.** A face at level L is N = 254 * 2^L px square, cut into 2^L x 2^L tiles of
256 x 256 px: 254 x 254 px of picture plus a 1 px border all round. Tile x counts columns from the
left (a = -1), y rows from the top (b = +1). Face pixel (i, j) (column, row; centre at
a = 2 (i + 0.5) / N - 1, b = 1 - 2 (j + 0.5) / N) sits in tile (x, y) = (floor(i / 254),
floor(j / 254)) at tile pixel (i - 254 x + 1, j - 254 y + 1). For a reader: with
u_f = (a + 1) / 2 * N and v_f = (1 - b) / 2 * N (0..N), the texture coordinates in tile (x, y)
are s = (u_f - 254 x + 1) / 256, t = (v_f - 254 y + 1) / 256 (t = 0 at the image's top row);
bilinear filtering is then seamless inside [1/256, 255/256].
- **Border.** Tile pixel column 0 / 255 and row 0 / 255 copy the neighbouring face pixel: inside
  a face, the next tile's edge picture pixel; across a cube edge, the neighbour face's edge pixel
  at the same position along the shared edge (found by projecting the point on the edge level with
  the border pixel onto the neighbour face; e.g. face 0's left border is face 3's right column,
  face 0's top border is face 4's bottom row, face 1's top border is face 4's right column read
  bottom to top). Equivalently: pad each N x N face to (N + 2) x (N + 2) with those borders and
  the four corners of the padded face set to the face's own corner pixel; tile (x, y) is then
  padded rows 254 y .. 254 y + 255, columns 254 x .. 254 x + 255 (tile corners elsewhere are the
  diagonal neighbour, or a pixel of the neighbour face's edge row, as the cut gives them).
- **Top level.** The largest L with 254 * 2^L <= H / 2 for an equirectangular W x H = 2H x H
  source (texels along the centre lines not finer than the source's 180 / H degrees): Earth
  (8192 x 4096) L = 3, Moon (27360 x 13680) L = 4. The builder's `--max-level` caps it lower.
  Level L - 1 is the 2 x 2 box average of level L; the top level is an area average of the source
  (each pixel's footprint covered with bilinear samples from a box-filtered source pyramid, so the
  poles do not alias; near a pole a pixel spanning many source columns gets up to 4096 samples
  across its longitude rather than a coarser pyramid level, so latitude is not blurred there).
  Filtering is in the stored sRGB values (as globes.py).

**Files.** Per body, relative to the body folder `<body>/` (`earth`, `moon`):
- `<body>/index.json`
- `<body>/<channel>/<L>/<face>/<y>_<x>.<extension>`, face 0-5, decimal, no padding.
Channel `color`: baseline JPEG, quality 85, sRGB (no ICC profile), extension `jpg`.
Channel `aux` (relief; writer builders/bodyrelief.py, constants contract.py `AUX_*`, reader
js/universe/relief.js and its GLSL twin shaders/relief.js): 8-bit RGB PNG, extension `png`, DATA
(decode with no colour conversion). Same faces, tiles, 1 px borders and level numbering as `color`;
its levels are 0..min(colour top, the height raster's own top level, `--aux-max-level`), so a
reader takes aux from the nearest ancestor that has it. Per pixel, at unit direction d on face f
with right axis r: tangent frame T = normalize(r - (r.d) d), B = d x T, N = d.
- R, G: the surface normal's T and B components, v = 128 + round(127 x) (clipped 1..255),
  x = (v - 128) / 127; z = sqrt(max(0, 1 - x^2 - y^2)) (outward). Border pixels hold the
  neighbouring face's normal re-expressed in THIS face's frame, so filtering is seamless.
- B: height above the reference sphere, h_m = height.offset_m + height.scale_m * B.
- The normal of every level is computed from that level's heights (2 x 2 box averages of the
  level above): positions P = (R + h) d with R the body's real radius in metres, n = (P[right] -
  P[left]) x (P[up] - P[down]) across face edges too, less the same stencil's bias on the bare
  sphere. True scale: vertical exaggeration 1; any display exaggeration is a named, flagged
  renderer setting (relief.js DISPLAY_EXAGGERATION), never in the data.
Channel `earthx` (Earth only: night lights, water, simulated mask; writer builders/bodyearthx.py through
`bodytiles.py --body earth --earthx`, reader js/universe/bodystream.js resolveExtra and shaders/bodies.js
EARTHX_CHUNK): 8-bit RGB PNG, extension `png`, DATA (no colour conversion). Same faces, tiles, borders
and level numbering as `color`; its levels are 0..min(colour top, the finer of its two sources' top
levels, `--earthx-max-level`) (the coarser source is resampled bilinearly to that level; a reader
takes earthx from the nearest ancestor that has it). Per texel, each an area average (levels below
the top: 2 x 2 box averages, of the linear quantities):
- R: night lights, relative radiance = (R / 255)^2 (square-root coded). 1 is the source's brightest
  lights (its 99.99th percentile above a floor); the source is a display picture (NASA's Earth at
  night 2012, a composite of that year's cloud-free nights; its date is in the index), so this is its linear brightness above the
  floor (`lights.floor_linear`), not calibrated radiance.
- G: water, the fraction of the texel that is sea or lake, G / 255. From a pinned land/water product,
  or, while none is pinned, DERIVED from the Blue Marble colour map by the rule in `water.rule`
  (`water.derived` true, said on the card).
- B: simulated, the fraction of the texel whose lights or water are simulated (filled, not measured),
  B / 255; 0 for measured data and for data derived from measurements by a stated rule. "Real data
  only" leaves out every texel with B > 0. The channel's `simulated_fraction` is filled from B.
Channel `clouds` (Earth only: cloud cover, ONE snapshot; writer builders/bodyclouds.py through
`bodytiles.py --body earth --clouds`, reader js/universe/bodystream.js selectChannel / resolveExtra and
shaders/bodies.js CLOUD_*): 8-bit GREY PNG (colour type 0), extension `png`, DATA (no colour conversion).
Same faces, tiles, borders and level numbering as `color`; its levels are 0..min(colour top, the cloud
picture's own top level). Per texel: cover = V / 255, the cloud cover (opacity), 0 clear, 1 opaque: the
source picture's grey value taken as opacity (NASA's Blue Marble cloud mosaic is a white-on-black picture
made to be laid over the surface map), area-averaged; levels below the top are 2 x 2 box averages. Not a
measured optical depth. `date` (YYYY, YYYY-MM or YYYY-MM-DD) is the snapshot's date as the source states
it; the app draws the clouds where they are at that date and, flagged simulated, turns the layer slowly
about the axis with the app clock ("Real data only" stops it). A cover DERIVED from a true-colour daily
mosaic (NASA GIBS; bodyclouds.COVER_RULE, bright and colourless pixels) says `derived: true`, `rule`,
`fill_rule`, `ice_rule`, `fill_date` (gaps filled from the day before, or null), `nodata_percent`,
`filled_percent`, `ice_masked_percent` (of the sphere's area; no data and the ice sheets are left clear),
`cover_where_seen`; its `snapshot` says it is a mosaic of one UTC day's passes, not one instant, and its
source carries `layer`, `mosaic_sha1` (of the decoded mosaic, for the record: GIBS may reprocess, a change is a
build warning) and `reprocessing`. Unknown channels are ignored by readers.
There are no per-tile checksums in the index; meta.json carries the index's sha256 and one digest
over every tile (`tiles_sha256`, above).

**index.json.**
```
{ "format": "tiles1", "body", "frame" (text), "projection": "cube-equal-angle",
  "faces": ["+X","+Y","-X","-Y","+Z","-Z"], "tile_px": 256, "border_px": 1, "face_px_level0": 254,
  "source_level_max" (the top level the source supports), "simulated": false,
  "source": {title, url, sha1, bytes, size, license, credit_id, credit, accuracy},
  "channels": { "<channel>": {
      "extension", "media_type", "quality", "colour_space",
      "levels": [0, ..., top]  (ascending, contiguous from 0),
      "presence": {"<L>": base64 bitmap}, "tiles": {"<L>": count}, "bytes": {"<L>": total bytes},
      "simulated_fraction": null } } }
aux adds: "encoding" (text), "height": {offset_m, scale_m, reference_radius_m, min_m, max_m},
  "vertical_exaggeration": 1, "source_level_max", "source": {title, url, label, sha1, bytes, size,
  values (how the raw numbers became metres), license, credit_id, credit, accuracy, pinned}
earthx adds: "encoding" (text), "lights": {date (the composite's year), relative_to, floor_linear,
  peak_linear, percentiles_linear, lit_fraction, source_level_max}, "water": {derived, rule,
  fraction_of_surface, source_level_max}, "source_level_max", and instead of one source,
  "sources": {"lights": {title, url, sha1, bytes, size, date, license, credit_id, credit, accuracy,
  pinned}, "water": {... as the colour's source when derived, with derived true, rule, accuracy}};
  a body fragment credits every source of every channel and is refused while any is unpinned.
clouds adds: "encoding" (text), "date" (the snapshot's), "snapshot" (text), "cover_fraction" (mean cover over
  the sphere), "source_level_max", "source": {title, url, sha1, bytes, size, date, license, credit_id, credit,
  accuracy, pinned}
```
- Presence bitmap of level L: 6 * 4^L bits, bit k = face * 4^L + y * 2^L + x; bit k is bit (k & 7)
  (least significant first) of byte k >> 3. A set bit means the file exists; the files on disk
  are exactly the set bits (the builder writes every tile of every listed level today).
- `simulated_fraction` (reserved): null means no tile holds simulated content. Later a channel
  that fills gaps with modelled pixels sets `{"<L>": base64 of one uint8 per tile in bit order,
  value = round(255 * fraction of simulated pixels)}`. Unknown top-level and channel fields are tolerated.
- **Planet maps** (`mercury`, `venus` = Magellan radar, labelled radar; `venusclouds` = Venus's cloud
  tops, which super-rotate; `mars`, `jupiter`, `saturn`, `uranus`, `neptune`, `pluto`; layers
  `<body>_tiles`; the Sun only from a real equirectangular synoptic map, none pinned: a full disc is
  not a map): `color` only, cut by `bodytiles.py --body <body>` from a Commons original pinned in
  `PLANET_MAPS` (sha1, longitude convention turned to east-positive centred on 0, planetographic
  latitude resampled to planetocentric). Levels capped per body (Mercury, Mars 4; the rest 3) and by a
  byte budget (25 MB / 6 MB; over it, one level lower), about 92 MB for all, so universe/ stays under
  the 300 MB that gather enforces (`MAX_BUILD_BYTES`). Areas the source has no data for (black, or a
  stated flat fill, in 8 x 8 px blocks at least 90% such) are left as they are, never painted, and
  reported: the index's `"coverage": {note, unimaged_percent (of the sphere's area), unimaged_rule,
  longitude_source, latitude_source, budget_bytes, label?}`, and per tile the colour channel's
  `"unimaged_fraction"` (as `simulated_fraction`; null when none). `simulated` stays false.
- Contact sheet (not part of the format): `<body>_contact.png` next to the body folder, the six
  level-2 faces (or the top level, if lower) as a cross: faces 3, 0, 1, 2 left to right
  (longitude 90 W, 0, 90 E, 180) with face 4 above and face 5 below face 0; with aux also
  `<body>_aux_contact.png`, a hillshade of the same faces (Sun low in the local east); with earthx
  `earth_earthx_contact.png`, the lights warm on black over dim blue water; with clouds
  `earth_clouds_contact.png`, the cover as grey.
