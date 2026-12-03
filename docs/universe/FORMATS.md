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
  `credit_ids` (U4, non-empty list of distinct ids), `build` (`u-YYYYMMDD-hhhhhhh`).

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
15 simulated; 10-14 rejected); 12-15 must be zero. Agreement rule: header `simulated` true iff
every point has source 15, false iff none has; meta.json's entry must agree too
(`checkAgainstManifest`). The credit id of a per-point source is the source key (U4).

`decoded_sha256` (meta.json, U5) = sha256 of `points` as little-endian int16, then each further
attribute block's N bytes in header order.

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
Top level: `format (1), build, base ("<build>/", relative to meta.json's URL, U5), fixture?
(true only for the test fixture), cosmology, constants, frames {icrs_to_galactic,
icrs_to_supergalactic, icrs_to_ecliptic} (rows = target axes in ICRS), distance_table {z,
dc_Mpc, lookback_Gyr, age_Gyr} (600 rows: z = 0, then log-spaced 1e-4..1100), nr {web_real?,
web_fill?: [[r_lo, r_hi, points per Mpc^3 at f = 1]]}, scale_anchors [{id, label, r, unit}]
(ascending), cls {kinds, environments, sources}, files, credits {id: {short, text, url|null,
license}}, accuracy {layer: sentence}`.
File entry: `id, path (= id + extension), format (upc1|sbf1|json|image), layer, tier, fraction,
count, unit, origin, simulated, bytes, sha256, license, credit_ids` plus `decoded_sha256` (UPC1)
or `width, height, media_type` (image). `tier` is an integer for UPC1 files and null otherwise
(demo stage). Files are ordered by layer, then tier. Layers and their unit/origin are fixed in
tools/universe/contract.py: earth_color, smallbodies, spacecraft, stars_near, stars_named,
milkyway_model, localvolume, web_real, web_fill (simulated), clusters, structures, landmarks.
Apply the equal-fraction rule only to web_real and web_fill; every web_fill tier boundary is
also a web_real tier boundary.

## 5. JSON layers (U6)
Envelope: `layer, count, unit, frame ("ICRS"), origin, simulated (false), source, license,
credit_ids, build, items` (spacecraft also `epoch_tdb_jd`; heliocentric ICRS, AU, AU/day, U7).
Every item has `id` (lower case `[a-z0-9][a-z0-9_.:+-]*`, at most 64 characters, unique in
its file) and `xyz_<unit>`. Item fields per layer are in tools/universe/jsonlayer.py
(`*_FIELDS`); `xyz` must equal (ra, dec, distance) to 0.05%, and redshift-derived distances and
times must follow from z under the one cosmology.
