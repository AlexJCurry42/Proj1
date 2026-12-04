# Universe map (v119): contract updates since the design documents

Approved by the project manager. These supersede DATA-DESIGN.md Part A and
ENGINE-DESIGN.md section 1 where they differ. The data-foundation lead is
implementing them in tools/universe/, js/universe/upc.js and
docs/universe/FORMATS.md, which becomes the normative reference when merged.

## U1. Named per-point attribute blocks (UPC1)
A UPC1 file may carry, after the `cls` block, any number of additional named
blocks with `enc: "u8"` (exactly N raw bytes, one per point, in point order).
`parseUPC(buffer)` returns `{ header, count, points: Int16Array(4N), attrs }`
where `attrs` maps a block name to a `Uint8Array(N)`. Readers skip blocks they
do not know. `header.attr_scales` maps a block name to
`{min, max, max_bin, missing?}`: value = min + bin / max_bin * (max - min);
`missing`, when given, is greater than `max_bin`, and every stored bin is
either at most `max_bin` or equal to `missing`.
Blocks in use: star files `abs_g` (absolute G magnitude; min -5, max 20,
max_bin 255) and `bp_rp` (Gaia BP-RP; min -0.5, max 4.5, max_bin 254,
missing 255); Milky Way model `comp` (0 thin disc, 1 thick disc, 2 bar/bulge,
3 spiral arm, 4 halo, 5 globular cluster).

## U2. Header extras
Required header fields are checked; any other top-level field is tolerated
and preserved (UPC1 headers, SBF1 headers and JSON layer envelopes alike).
Defined extras: `attr_scales` (U1) and `schematic: true` (the file is a
model, not measurements).

## U3. `cls` bit 7 = "environment classified"
Bits 3-4 (environment: 0 void, 1 wall, 2 filament, 3 node) are meaningful
only where bit 7 is set. Points that could not be classified (sampling too
sparse, roughly beyond 1,000 Mpc) have bit 7 clear and must NOT be treated as
void: the engine applies environment weights only where bit 7 is set.
Unassigned kind (7) and source (10-14) values and bits 12-15 are rejected by
both decoders.

## U4. Credits
`credit_id` (one string) becomes `credit_ids` (a list) in file headers and
manifest entries. Credit ids for per-point surveys equal the source keys
(`desi_dr1`, `sdss_dr17`, `6dfgs`, `2mrs`, `milliquas`, ..., `simulated`), so
a tapped point's `cls` source maps straight to `meta.credits`.

## U5. Manifest and tiers
- `meta.base` is relative to meta.json's own URL (for example
  `"u-20270115-3f2a9c1/"`); resolve files as `new URL(base + path, metaUrl)`.
- Manifest entries gain `format` (`upc1` | `sbf1` | `json` | `image`) and, for
  UPC1, `decoded_sha256`.
- No "t4a/t4b" part files. A tier too large for one file is split by fraction
  into more tiers (for example [0.40, 0.70) and [0.70, 1.00)); a file is
  always identified by (layer, tier).
- All tiers of one layer share ONE lattice (centre and step), validated, so a
  per-layer GPU buffer with one centre and step is safe.
- Star tiers are by priority, not a uniform sample: their `fraction` is null.

## U6. JSON layers
All JSON layers share one envelope: `layer, count, unit, frame, origin,
simulated, source, license, credit_ids, build, items`. Every item has `id`
and an `xyz_<unit>` position. `spacecraft.json` uses `items` (not `bodies`).
Cluster `z_kind` uses the full words `spectroscopic` / `photometric`, like
landmarks.

## U7. Solar System files
- `spacecraft.json` is HELIOCENTRIC ICRS (not geocentric): a geocentric vector
  cannot be extrapolated linearly (Earth's orbital acceleration bends it by
  about 0.13 AU in a month); a heliocentric one can.
- SBF1 holds closed orbits only (e < 1, stored as e = q / 65536; periodic
  angles use 360 / 65536 so the code wraps). Interstellar objects go in
  spacecraft.json as state vectors.
- SBF1's header names showcase bodies: `named: [{index, name}]`.
