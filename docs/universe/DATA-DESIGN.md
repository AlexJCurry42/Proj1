# Universe map v119: data and science design

Owner of this document: the data and science architect. Companion: ENGINE-DESIGN.md (rendering, navigation, interface, performance, tests).
Date: 3 December 2026. Base code: `integrate-v118` (js/cosmos3d.js, js/desidata.js, js/desiworker.js, tools/fetch_desi_web.py).

How to read the evidence marks used throughout:

- **[V: run]** verified from a GitHub-hosted runner by `tools/probe-universe.mjs` (workflow `universe-probe.yml`), with the Actions run id. Logs are saved in `scratchpad/universe/evidence/run-<id>.log`.
- **[L]** computed locally in the scratch folder with the script named (Python 3.11, numpy 2.4, scipy 1.17, astropy 8.0, camb 2.0.5, healpy); outputs saved next to the script.
- **[U]** specified but NOT verified (host unreachable from the runner, file path not confirmed, or a number taken from the literature that I could not re-check). Every [U] item has a fallback or is placed in a later stage.

Probe runs (all on branch `claude/deep-sky-atlas-81s2ak`, workflow `universe-probe.yml`, 3 Dec 2026):

| Id used here | Run id | Groups | Outcome |
|---|---|---|---|
| R1-dl | 47040374466 | datalab | Data Lab TAP timed out then returned 502 on every query |
| R1-hea | 47040381481 | heasarc | HEASARC refuses CSV ("Unsupported format: csv") |
| R1-gaia | 47040388390 | gaia | ESA Gaia archive HTTP 429 "anonymous queue full (50)" on every query |
| R1-irsa | 47040395439 | irsa, vizier | IRSA fine; VizieR TAP unreachable (CDS connect timeout, CfA mirror not in DNS); CDS FTP 404 |
| R1-desi | 47040402687 | desi, surveys | DESI public server fine; SDSS SAS fine; 2MRS, 6dFGS files fine; EDD TLS chain incomplete |
| R1-loc | 47040409233 | local, clusters, quasars | LVDB (GitHub) fine; eRASS1, ACT DR5, SPT, Milliquas fine; McConnachie site 403/timeout; redMaPPer host gone |
| R1-sol | 47040416561 | solar, earth, sims, zenodo | JPL SBDB and Horizons fine; MPC timeout; NASA eoimages timeout; Manticore page fine |
| R2 | 47040772612 | followup | DESI mocks, VACs, licence; SPT products; Milliquas readme; Commons Earth image; IRSA Gaia DR3 counts |
| R2-hea | 47040779436 | heasarc (VOTable) | 0 rows parsed (see R4) |
| R3 | 47041792852 | round3 | IRSA Gaia 100 pc counts; DESI VAC contents; eROSITA acknowledgement; LVDB file heads |
| R4 | 47042239935 | round4 | Data Lab back (intermittent: 2 of 5 queries timed out); HEASARC answers in binary VOTable (decoded in `evidence/R4-heasarc-decoded.txt`); DESI file sizes; ESA Gaia still 429 |

---

## Part A. The data contract (what the engine can rely on)

### A1. One frame, one origin, stated units

- **Frame for every file:** ICRS equatorial, right-handed Cartesian. +X points to (RA 0°, Dec 0°), +Y to (RA 90°, Dec 0°), +Z to the north celestial pole. This is the frame `data/desi_web.bin` already uses, so Earth's rotation axis is the map's +Z, as today.
- **Origin:** every file states `origin` in its header: `"geocentre"` (Earth and Moon layer), `"heliocentre"` (Solar System layer, computed on device) or `"SSB"` (Solar System barycentre: stars, the Milky Way and everything beyond). Earth-centre and SSB differ by at most 1.02 AU = 4.9e-6 pc, which matters only inside the Solar System scale. The engine therefore places SSB-origin layers at Earth's position minus Earth's heliocentric vector while the camera is inside about 0.1 pc, and may treat the three origins as identical beyond that. Distances shown to the public beyond the Solar System are "from Earth"; that is correct to 5 parts in a million at the nearest star and exact for every practical purpose beyond.
- **Units per layer** (the unit is in each header; the engine must never assume one):

| Layer | Unit | Why |
|---|---|---|
| Earth, Moon | km | radii and the Moon's distance are known to metres; float64 on the CPU |
| Solar System | AU (IAU 2012: 149,597,870.700 km exactly) | on-device ephemeris works in AU |
| Stars, Milky Way | pc (IAU 2015: 1 pc = 648,000/π AU = 3.085677581e13 km) | Gaia parallaxes are in mas; 1/parallax is in kpc |
| Local Group and beyond | Mpc | catalogue distances are in Mpc |

- **Display constants** (in `meta.json`, one source of truth): c = 299,792.458 km/s; light-year = 9,460,730,472,580.8 km (Julian year × c, IAU); 1 pc = 3.261563777 ly; 1 Mpc = 3.261563777 million ly; 1 Gpc = 3.2615638 billion ly.
- **Matrices** shipped in `meta.json` (computed with astropy 8.0 [L: work/frames.py]): ICRS→Galactic, ICRS→Supergalactic, ICRS→ecliptic J2000; full values in Appendix B. Check values: Galactic centre direction RA 266.4050°, Dec −28.9362°; north Galactic pole RA 192.8595°, Dec +27.1283°.
- **Time:** every positional layer is static except the Earth–Moon–Solar System layer and spacecraft, which take the app clock (`js/clock.js`). Galaxies are drawn where they are "now" in comoving coordinates; see section 6 for what the app must say about that.

### A2. Entry point: `universe/meta.json`

The only file at a fixed path. Small (about 60 KB uncompressed, GitHub Pages serves JSON gzip-compressed). It is loaded on entering the mode and contains:

```jsonc
{
  "format": 1,
  "build": "u-20270115-3f2a9c1",            // build id = date + short hash of all inputs
  "base": "universe/u-20270115-3f2a9c1/",  // immutable directory holding this build's files
  "cosmology": { "name": "Planck 2018 TT,TE,EE+lowE+lensing", "H0": 67.36, "Om": 0.3153,
                 "Tcmb": 2.7255, "Neff": 3.046, "mnu_eV": 0.06, "age_Gyr": 13.796,
                 "z_last_scattering": 1089.92, "D_last_scattering_Mpc": 13870.7,
                 "D_particle_horizon_Mpc": 14151.2, "ref": "Planck Collaboration VI 2020, A&A 641, A6" },
  "constants": { "c_kms": 299792.458, "au_km": 149597870.7, "pc_km": 30856775814913.673,
                 "ly_km": 9460730472580.8, "earth_radius_km": 6371.0, "moon_radius_km": 1737.4, "sun_radius_km": 695700 },
  "frames": { "icrs_to_galactic": [[...],[...],[...]], "icrs_to_supergalactic": [...], "icrs_to_ecliptic": [...] },
  "distance_table": { "z": [...600 values, log-spaced 1e-4..1100 plus 0...],
                      "dc_Mpc": [...], "lookback_Gyr": [...], "age_Gyr": [...] },
  "nr": { "web_real": [[r_lo, r_hi, n_per_Mpc3_at_f1], ...], "web_fill": [...] },   // for density-aware brightness
  "scale_anchors": [ {"id": "earth", "r": 6371, "unit": "km", "label": "Earth"}, ... ],  // section 7.4
  "files": [ { "id": "web_real_t0", "path": "web_real_t0.upc", "bytes": 3712345, "sha256": "...",
               "count": 820000, "layer": "web_real", "tier": 0, "fraction": [0, 0.05],
               "unit": "Mpc", "origin": "SSB", "simulated": false, "license": "CC BY 4.0",
               "credit_id": "desi_dr1" }, ... ],
  "credits": { "desi_dr1": { "short": "DESI DR1", "text": "...", "url": "https://data.desi.lbl.gov/doc/releases/dr1/" }, ... },
  "accuracy": { "web_real": "...public sentence...", ... }          // section 6
}
```

The engine never hard-codes a file name: it reads `files`, chooses tiers, and fetches `base + path`. A new build writes a new `base` directory, so every large file has a unique URL and the service worker may cache it as immutable (cache key = URL); only `meta.json` is revalidated. This is the hosting contract for "large files are not re-downloaded on every visit or deploy" (engine section 7).

### A3. Binary point format `UPC1` (Universe Point Chunk)

One format for every point layer (real galaxies, simulated fill, stars, the Milky Way model). It generalises DSW2 (`js/desidata.js`): same Morton-ordered zigzag-varint deltas, plus a JSON header and typed attribute blocks, and a SIGNED centred lattice so values map directly onto WebGL `SHORT`.

```
offset  bytes  content
0       4      magic "UPC1"
4       4      uint32 LE  H = header length in bytes (multiple of 4)
8       H      UTF-8 JSON header, padded with spaces to H
8+H     P      position block: 3 zigzag varints per point (dx, dy, dz), deltas against the previous
               point in Morton order; the first point's deltas are against (0,0,0). P = header.posBytes
...     pad    0-3 zero bytes to the next multiple of 4
...     A_i    attribute block i (header.attrs[i].bytes), each followed by zero padding to 4 bytes
```

Header fields (all required unless marked):

| Field | Meaning |
|---|---|
| `layer`, `tier`, `fraction` | layer id; tier index; the half-open sampling interval [f_lo, f_hi) this chunk holds (A6) |
| `count` | number of points N |
| `unit`, `frame`, `origin` | as A1 |
| `lattice.center` | float64 [x, y, z] in `unit` |
| `lattice.step` | float64 `unit` per lattice step. World position = center + v × step, v = int16 triple |
| `order` | `"morton"`: Morton key of (v + 32768) per axis, ascending |
| `posBytes` | length of the position block |
| `attrs` | list of `{name, enc, bytes}`; `enc` is `"rle-u16"` (pairs of varints: run length, value) or `"u8"` (N raw bytes) |
| `simulated` | boolean; true only for fill files (also bit-coded per point, A4) |
| `source`, `license`, `credit_id`, `build` | provenance |

Decoding: identical inner loop to `parseV2` in `js/desidata.js`, writing straight into an `Int16Array(4N)` of x, y, z, cls (the 4th component carries the 16-bit attribute word, A4), so the existing 8-byte-stride GPU layout and worker transfer stay unchanged. Validation: `8 + H + P + padding + Σ(A_i + padding) == byteLength`, varint block consumed exactly, `count` matches; anything else throws and the engine treats the file as missing (as today).

Positional error from quantisation is at most step/2 per axis (√3·step/2 in 3-D); the steps below are chosen so that this is always far below the intrinsic error of the measurement (A5).

### A4. The 16-bit attribute word `cls`

| Bits | Field | Values |
|---|---|---|
| 0–2 | kind | 0 galaxy (unclassified), 1 red/quiescent galaxy (DESI LRG or red-sequence), 2 blue/star-forming galaxy (DESI ELG), 3 quasar, 4 star, 5 star cluster, 6 model particle (Milky Way model), 7 reserved |
| 3–4 | environment | 0 void, 1 wall/sheet, 2 filament, 3 node (cluster/group core); section 4 |
| 5 | group-compressed | 1 = radial position compressed to its group's distance (fingers-of-God correction, 2.6) |
| 6 | redshift-independent distance | 1 = distance from a standard candle/ruler, not from redshift |
| 7 | reserved | 0 |
| 8–11 | source | 0 DESI DR1, 1 SDSS DR17 (main, BOSS, eBOSS), 2 6dFGS, 3 2MRS, 4 Milliquas compilation, 5 2dFGRS, 6 Gaia DR3, 7 Hipparcos, 8 LVDB, 9 published model (Milky Way), 15 SIMULATED |
| 12–15 | reserved | 0 |

Rule the engine must enforce: source 15 means simulated; any point with source 15 is drawn in the simulated style and hidden by the real-only switch. Fill files carry source 15 on every point AND `simulated: true` in the header AND live in different files; the three must agree or the engine refuses the file (a cheap guard against a pipeline bug mixing the two).

### A5. Output files (Stage 1 unless marked)

Counts and bytes are estimates from the measured shipped subsample (3,000,000 points in 10,079,013 bytes = 3.36 B/pt, `data/PROVENANCE.json`) and the local prototype [L]; the first pipeline run replaces them with exact values in `meta.json`. "When" refers to the loading order in section 5.

| File (in `base`) | Layer | Layout, unit, origin | Ordering | Expected N | Bytes (est.) | Lattice step / error | Who loads, when |
|---|---|---|---|---|---|---|---|
| `meta.json` (fixed path) | all | JSON | – | – | 60 KB (≈15 KB gz) | – | everyone, on entry |
| `earth_color_2k.jpg` | Earth | 2048×1024 equirectangular, sRGB JPEG | – | – | ≈0.6 MB | 19.6 km/px | phone, on entry |
| `earth_color_4k.jpg` | Earth | 4096×2048 JPEG | – | – | ≈2.0 MB | 9.8 km/px | tablet/desktop, on entry |
| `assets/earth_land.png` (exists) | Earth | 4096×2048 L8 mask | – | – | 64 KB | 4.9 km/px | kept for red-light mode |
| `smallbodies.bin` | Solar System | SBF1: header + 16 B/body orbital elements (2.2) | by class, then H | ≈93,500 | ≈1.5 MB | elements, see 2.2 | all tiers, when the camera passes 0.5 AU |
| `spacecraft.json` | Solar System | JSON state vectors, AU, AU/day, geocentric ICRS | – | 5 | 3 KB | 1e-6 AU | all, with smallbodies |
| `stars_near_t0.upc` | stars | UPC1, pc, SSB | Morton | ≈60,000 (all named + M_G < 8) | ≈0.4 MB | 0.004 pc / ±0.0035 pc | all, when camera > 1,000 AU |
| `stars_near_t1.upc` | stars | UPC1, pc | Morton | ≈312,000 | ≈2.0 MB | same | tablet/desktop; phone on demand |
| `stars_named.json` | stars | JSON | – | ≈300 | 40 KB | float | all, with t0 |
| `milkyway_model.upc` | Milky Way | UPC1, pc, SSB | Morton | 300,000 | ≈1.6 MB | 1.2 pc | all, when camera > 50 pc |
| `localvolume.json` | Local Group/Volume | JSON, kpc distances + xyz Mpc | by distance | ≈1,300 | ≈0.5 MB (≈0.15 MB gz) | float | all, when camera > 5 kpc |
| `web_real_t0.upc` … `t4b.upc` | real galaxies and quasars | UPC1, Mpc, SSB | Morton per file | 16.5 M total at f = 1 (A6) | ≈66 MB total | 0.5 Mpc / ±0.43 Mpc (3-D) | by tier (A6) |
| `web_fill_t0.upc` … `t3.upc` | SIMULATED fill | UPC1, Mpc, SSB | Morton per file | ≈14 M at f = 0.40 | ≈52 MB total | 0.5 Mpc | by tier, only while the fill is switched on |
| `clusters.json` | clusters | JSON | by D_C | ≈26,000 | ≈2.6 MB (≈0.8 MB gz) | float | all, when camera > 20 Mpc |
| `structures.json` | named structures | JSON | – | ≈60 | 30 KB | float | all, with clusters |
| `landmarks.json` | record holders and famous objects | JSON | – | ≈45 | 25 KB | float | all, on entry (labels, journey) |
| `voids_desivast.json` (Stage 2) | voids | JSON | – | ≈1,500 | ≈0.3 MB | float | desktop, on demand |
| `filaments_real.bin` (Stage 2) | filament spines | FIL1 polylines (4.3) | – | ≈40,000 segments | ≈1.5 MB | 0.5 Mpc | on demand |
| `stars_disc.upc` (Stage 2) | Gaia disc sample | UPC1, pc | Morton | 1,000,000 | ≈5 MB | 0.1 pc | desktop, when camera > 300 pc |

All files are under 50 MB (GitHub warns at 50 MB and refuses 100 MB); `web_real_t4` is split into `t4a`/`t4b` for that reason.

### A6. Tiers and the density-matching rule

Every real and every simulated point gets a deterministic uniform number u in [0, 1) (a hash of its source id, or of its simulation index). Tier k holds the points with u in [F_k, F_k+1), with F = 0, 0.05, 0.10, 0.20, 0.40, 1.00. Loading tiers 0..k therefore gives an unbiased uniform subsample at fraction f = F_k+1, and each tier file is self-contained (own Morton order, decodable alone).

The rule that keeps the real/simulated seam free of a brightness step: **when the fill is on, real and fill must be drawn at the same fraction f.** The fill is generated only up to f = 0.40 (tiers 0–3), so:

| Fraction f | Real points | Fill points | Total | Real bytes | Fill bytes | Suggested use (engine decides) |
|---|---|---|---|---|---|---|
| 0.05 | 0.83 M | 1.75 M | 2.6 M | 3.7 MB | 7 MB | first paint, every device |
| 0.10 | 1.65 M | 3.5 M | 5.2 M | 7.4 MB | 13 MB | phone |
| 0.20 | 3.3 M | 7.0 M | 10.3 M | 14 MB | 26 MB | tablet |
| 0.40 | 6.6 M | 14 M | 20.6 M | 27 MB | 52 MB | desktop, fill on |
| 1.00 | 16.5 M | – | 16.5 M | 66 MB | – | desktop, REAL ONLY |

Real-only mode may use f = 1 on a capable device; turning the fill on drops real back to the fill's maximum fraction. (Point counts at f = 1 are the estimate in 2.7: DESI DR1 ≈14.0 M usable + SDSS ≈1.3 M unique + 6dFGS/2MRS/Milliquas ≈1.2 M unique. The fill-to-real ratio of 2.1 is measured [L: work/desi_stats.py]: at the shipped subsample's density, covering the sky outside DESI's 31.2% footprint out to r = 7,000 Mpc needs 6.58 M fill points per 3.0 M real.)

`meta.json → nr` gives n(r) at f = 1 for both layers in 25–100 Mpc shells so the engine can scale per-point brightness with local sampling density (the web thins with distance because surveys see only bright galaxies far away; brightness compensation must be a stated, global function of r, never per region).

### A7. JSON layer schemas

`localvolume.json` (one object per galaxy or star cluster):
```jsonc
{ "id": "lvdb:andromeda_1", "name": "Andromeda I", "kind": "dwarf_spheroidal",   // kinds: spiral, irregular, dwarf_spheroidal, dwarf_irregular, ultra_faint, globular_cluster, host
  "ra": 11.4167, "dec": 38.0408, "dist_kpc": 745, "dist_err_kpc": [24, 24],
  "dist_method": "TRGB", "dist_ref": "2012AJ....144....4C",
  "host": "M31",                       // MW, M31, M33, LMC, field
  "MV": -11.7, "rhalf_arcmin": 3.2, "ellipticity": 0.28, "pa_deg": 30,
  "xyz_Mpc": [0.5341, 0.1077, 0.4598], "ref": "LVDB v1.1.3 (Pace 2024)" }
```
`clusters.json`: `{ "id", "names": ["Abell 1656", "Coma", "PSZ2 G057.92+88.35", ...], "ra", "dec", "z", "z_kind": "spec"|"phot", "dc_Mpc", "M500_1e14Msun"|null, "M500_ref", "catalogs": ["eRASS1","PSZ2","MCXC","ACT-DR5","SPT","Abell"], "xyz_Mpc": [..] }`.
`structures.json`: `{ "id", "name", "type": "supercluster|wall|filament|void|basin|proto-supercluster|ring", "status": "established|debated|single-study|model-derived", "center": {"ra","dec","dc_Mpc"}, "shape": {"kind": "sphere|ellipsoid|polyline", "radius_Mpc"|"axes_Mpc"+"rot"|"points_xyz_Mpc"}, "extent_note": "approximate; ...", "refs": [...], "blurb": "≤ 200 characters, public text" }`.
`landmarks.json`: `{ "id", "name", "category": "record|famous", "record": "most distant spectroscopically confirmed galaxy"|null, "z", "z_kind": "spectroscopic|photometric|candidate", "ra", "dec", "pos_quality": "published|from-designation", "dc_Mpc", "lookback_Gyr", "age_then_Myr", "as_of": "2026-12-03", "refs": [...], "blurb" }`.
`spacecraft.json`: `{ "epoch_tdb_jd", "bodies": [{ "name": "Voyager 1", "xyz_au": [...], "vxyz_au_per_day": [...], "ref": "JPL Horizons" }] }` (geocentric ICRS; linear extrapolation is good to 0.01 AU per month).
`smallbodies.bin` (SBF1): 8-byte magic+count, uint32 header length, JSON header `{epoch_jd, count, classes:{...}, source}`, then per body: float32 a (AU), uint16 e×65535, uint16 i/180×65535, uint16 Ω/360×65535, uint16 ω/360×65535, uint16 M/360×65535, uint8 H×10 (clamped), uint8 class (0 main belt, 1 NEO, 2 Jupiter trojan, 3 Hilda, 4 Centaur, 5 classical KBO, 6 resonant TNO, 7 scattered/detached, 8 named showcase object). Angle quantisation 0.0055°.

### A8. What the data side assumes from the engine (to reconcile with ENGINE-DESIGN.md)

1. The engine keeps positions in the GPU as int16 lattice values plus per-file `center` and `step` uniforms (camera-relative rendering is the engine's business; the data never exceeds int16 per file).
2. The engine exposes `heliocentric(body, date)` by reusing `js/planets.js` (needs a one-line export of the existing heliocentric function; the data side does not ship planet positions).
3. The engine renders source 15 visibly differently, labels it "Simulated" in the legend and tap card, and the real-only switch hides it (owner decision 1). Tapping a simulated point must never open a card that looks like a catalogue entry.
4. The engine chooses f per device and honours the A6 rule.
5. Schematic layers (heliosphere shape, Oort cloud, Milky Way model) are drawn in a "schematic" style and labelled as such; the data marks them (`kind` 6 or a `schematic: true` flag in JSON).

---

## Part B. Layer-by-layer specification

### 2.1 Earth and the Moon

- **What is real:** Earth's shape (mean radius 6,371.0 km; equatorial 6,378.137 km, polar 6,356.752 km, WGS 84) and orientation (axis = +Z exactly); the existing land mask (Natural Earth 1:10 M, public domain, 28.96% land against Earth's 29.2%, `tools/make_earth_mask.py`); the Moon's position from `computeMoonPosition` in `js/planets.js` (Astronomical Almanac low-precision series, about 0.3° in longitude, distance to roughly 1%); Moon radius 1,737.4 km; mean Earth–Moon distance 384,400 km (semi-major axis 384,399 km). The map's +Z is the ICRS (J2000) pole; Earth's actual axis today points 0.36° away because of precession, invisible at globe scale, so the card need not mention it.
- **Earth's rotation:** today's globe does not spin and its meridian is illustrative. In v119 the meridian should be real: rotate by Greenwich sidereal angle from `gmstDeg` (`js/astro.js`) at the app clock time, so the day side faces the Sun (computeSunPosition). This costs nothing in data.
- **Higher-resolution imagery, recommended and licensed:** NASA Visible Earth "Blue Marble" land surface mosaic, public domain. The original NASA host (eoimages.gsfc.nasa.gov) timed out from the runner [V: R1-sol]; the identical NASA image is on Wikimedia Commons as `File:Whole world - land and oceans 12000.jpg`, 24,000 × 12,000 px, 20,037,009 bytes, licence "Public domain", credit "NASA – Visible Earth", served with `Access-Control-Allow-Origin: *` [V: R2, R3]. A one-off tool `tools/make_earth_color.py` downsamples it (Lanczos, sRGB) to 4096×2048 and 2048×1024 JPEG (quality 85), records the source sha256 in PROVENANCE, and is not on a schedule (the image does not change). Credit line: "Earth: NASA Visible Earth (Blue Marble)". Clouds are deliberately absent (the mosaic is cloud-free); say "cloud-free composite" in the card.
- **Moon texture (Stage 2, [U]):** NASA SVS CGI Moon Kit (LRO, public domain); not probed.

### 2.2 The Solar System

| Element | Kind | Source | Notes |
|---|---|---|---|
| Sun, 8 planets, Pluto | computed positions from fitted orbital elements | `js/planets.js` (JPL "Keplerian Elements for Approximate Positions of the Major Planets", valid 1800–2050, arcminute level) | live at the app clock |
| Planet radii | measured | IAU WGCCRE / NASA fact sheets: Mercury 2,439.7; Venus 6,051.8; Earth 6,371.0; Mars 3,389.5; Jupiter 69,911; Saturn 58,232; Uranus 25,362; Neptune 24,622; Pluto 1,188.3; Sun 695,700 km | in `meta.constants.bodies` |
| Orbits | elements (exact ellipses of the same elements) | same | drawn as curves |
| Asteroids and the main belt | real orbital elements of real objects; positions computed | JPL Small-Body Database Query API: `https://ssd-api.jpl.nasa.gov/sbdb_query.api?fields=spkid,full_name,a,e,i,om,w,ma,epoch,H&sb-kind=a&sb-cdata={"AND":["H|LT|15"]}` | **85,045** asteroids with H < 15 [V: R1-sol]; 895,910 numbered asteroids exist in total [V: R1-sol]. Sample row: `1 Ceres a 2.766 e 0.0797 i 10.59 … epoch JD 2461200.5` |
| Kuiper belt and beyond | real elements | same API, `sb-class=TNO` | **8,445** TNOs [V: R1-sol]; sample `15760 Albion a 44.13 e 0.0712` |
| Spacecraft (Voyager 1 and 2, Pioneer 10 and 11, New Horizons) | measured trajectories | JPL Horizons API (`ssd.jpl.nasa.gov/api/horizons.api`, VECTORS, CENTER 500@399, REF_PLANE FRAME) | Voyager 1 on 2026-12-01 00:00 TDB: X −32.60, Y −166.33, Z 36.16 AU geocentric ICRS, i.e. 173.0 AU [V: R1-sol] |
| Termination shock, heliopause | measured at two points, shape schematic | Voyager 1 crossed the termination shock at 94 AU (Dec 2004) and the heliopause at 121.6 AU (25 Aug 2012); Voyager 2 at 84 AU (2007) and 119.0 AU (5 Nov 2018) (Stone et al. 2005 Science 309, 2017; 2008 Nature 454, 71; 2013 Science 341, 150; 2019 Nat. Astron. 3, 1013) | draw a schematic surface with the nose toward the interstellar upwind direction, ecliptic λ 255.7°, β 5.1° (McComas et al. 2015, ApJS 220, 22) = RA 255.04°, Dec −17.60° [L]; mark the two crossing points as measured |
| Oort cloud | schematic, never observed | Oort 1950 (BAN 11, 91); inner edge 2,000–5,000 AU, outer 100,000–200,000 AU (model-dependent) | drawn as a faint schematic shell; card says "inferred from the orbits of long-period comets; no Oort-cloud object has been seen in place" |

Processing (`tools/fetch_smallbodies.py`, monthly with the existing schedule): two SBDB queries (H < 15 asteroids; all TNOs), plus a hand list of showcase objects (Halley, 2I/Borisov, 'Oumuamua, Sedna, Arrokoth, Bennu) by designation; validation: count within ±5% of the previous run, Ceres a within 2.76–2.77 AU, Pluto absent from the asteroid set and present in the TNO set. Licence: JPL data are U.S. government work; credit "Small bodies: NASA/JPL Small-Body Database; spacecraft: JPL Horizons".

Accuracy: two-body propagation from the osculating epoch (SBDB's standard epoch, here JD 2461200.5) is good to well under a degree for main-belt objects within about a year of epoch; refreshing monthly keeps the epoch recent. The engine solves Kepler's equation in a worker (93,500 bodies take a few ms) for the app time; positions are therefore "computed from measured orbits", which is what the card says. MPC's `MPCORB.DAT.gz` timed out from the runner [V: R1-sol] and is not needed.

### 2.3 The Sun's neighbourhood: nearby stars

- **Choice:** Gaia DR3 astrometry within 100 pc (the selection used by the Gaia Catalogue of Nearby Stars, GCNS: Gaia Collaboration, Smart et al. 2021, A&A 649, A6, 331,312 objects), plus Hipparcos (new reduction, van Leeuwen 2007) for the roughly 200 brightest stars Gaia saturates on, plus a named-star list.
- **Access verified:** the ESA Gaia archive answered HTTP 429 "anonymous queue full" to every query on 3 Dec 2026, the day after the scheduled Gaia DR4 release [V: R1-gaia, R2, R4]. IRSA's Gaia DR3 mirror works: `gaia_dr3_source` with `parallax > 10` has **574,531** rows and with `parallax > 10 AND parallax_over_error > 10` **372,226** rows [V: R3]. The GCNS table itself (`external.gaiaedr3_gcns_main_1` at ESA) is [U]. Design: query IRSA for `parallax > 10 AND parallax_over_error > 10 AND ruwe < 1.4` (the GCNS paper's own probabilistic selection is better at the 100 pc edge but needs the ESA table; switch to it when the ESA archive answers). CDS/VizieR copies are unavailable (R1-irsa).
- **Hipparcos:** no IRSA table [V: R3]; HEASARC `hipnewcat` (van Leeuwen 2007 new reduction) has **117,955** rows [V: R4, binary VOTable decoded]. The pipeline takes from it only the stars within 100 pc that have no Gaia DR3 parallax (the brightest, G ≲ 3, which Gaia saturates on), matched by the IRSA/ESA Hipparcos–Gaia best-neighbour table.
- **Columns used:** source_id, ra, dec, parallax, parallax_error, phot_g_mean_mag, bp_rp, ruwe. Distance = 1/parallax (fine at parallax/error > 10, bias below 1%). Position epoch J2016.0; proper motion moves the nearest stars by arcseconds over decades, irrelevant at map scale.
- **Output:** `stars_near_t0/t1.upc`, unit pc, origin SSB, lattice step 0.004 pc (±100 pc in int16 range); `cls` kind 4 (star); colour and brightness go in a second attribute block `phot` (`u8` BP−RP bin 0–255 over −0.5…4.5 and `u8` absolute G bin over −5…20). T0 = every named star and every star with M_G < 8 (about 60,000; the stars a viewer will want), T1 = the rest.
- **Named stars:** IAU Working Group on Star Names list [U: host not probed] → `stars_named.json` with Gaia DR3 and HIP ids; fallback is a hand-curated list of about 300 names with references (the bundled `data/brightstars.json` has no distances and is not usable for 3-D).
- **Licence:** Gaia data are CC BY-SA 3.0 IGO (ESA). The derived star file inherits share-alike: its header and the credits say so. Acknowledgement text (required): "This work has made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC, https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national institutions, in particular the institutions participating in the Gaia Multilateral Agreement."
- **Systematics to tell the viewer:** faint red dwarfs are complete to 100 pc only in recent surveys; brown dwarfs are under-represented; a few stars have no Gaia parallax.
- **Wider disc (Stage 2):** `stars_disc.upc`, 1,000,000 stars sampled uniformly by `random_index` from Gaia DR3 stars with parallax/error > 10 within 3 kpc: IRSA counts **93,847** such stars in a 1/1000 random_index slice [V: R2], so the full set is about 94 million and a 1-in-94 sample is the file. The card must say that interstellar dust hides most of the disc beyond a few kpc in the plane, so the sample is a lopsided bubble, not the shape of the Galaxy. Gaia DR4 (scheduled for 2 Dec 2026) would improve this; its tables were not visible to the probe (ESA queue full), so DR4 is a Stage 2 refresh [U].

### 2.4 The Milky Way as a whole

Nobody has seen the Milky Way from outside. Options weighed:

| Option | Verdict |
|---|---|
| Licensed illustration (e.g. NASA/JPL-Caltech R. Hurt) | rejected as the primary layer: a 2-D picture cannot be flown around, and an artist's arm layout presents a guess as an image |
| Real Gaia data | only covers a few kpc around the Sun (dust); adopted as an overlay, not the whole Galaxy |
| **Particle model from published structure parameters** | **adopted**: true scale, true orientation, every parameter citable, honest label |

`tools/build_milkyway.py` (deterministic seed, no network) samples 300,000 particles:

| Component | Parameters (Galactocentric) | Reference |
|---|---|---|
| Sun's position | R0 = 8.2 kpc (GRAVITY 2019: 8.178 ± 0.013 ± 0.022 kpc, A&A 625, L10; GRAVITY 2021: 8.275 ± 0.009 ± 0.033 kpc, A&A 647, A59 — the two differ by 1%, say "about 26,700 light-years"); z☉ = +20.8 pc (Bennett & Bovy 2019, MNRAS 482, 1417) | |
| Thin disc | exponential, scale length 2.6 ± 0.5 kpc, scale height 300 ± 50 pc | Bland-Hawthorn & Gerhard 2016, ARA&A 54, 529 |
| Thick disc | scale length 2.0 kpc, scale height 900 ± 180 pc, 12% of the thin disc's local density | same |
| Bar/bulge | bar half-length 5.0 kpc, long axis 27° ± 2° from the Sun–centre line, leading end at positive Galactic longitude | Wegg, Gerhard & Portail 2015, MNRAS 450, 4050 |
| Spiral arms | log-spiral segments with the published pitch angles, kinks and widths for the Norma–Outer, Scutum–Centaurus–OSC, Sagittarius–Carina, Local and Perseus arms | Reid et al. 2019, ApJ 885, 131 (Table 2) — values to be copied into the tool with the table citation [U: numbers not transcribed here] |
| Stellar halo | power law ρ ∝ r^−3.5, sparse (5% of particles) | Bland-Hawthorn & Gerhard 2016 |
| Globular clusters | real positions (Harris catalogue as compiled in LVDB `gc_harris.csv`, 91,854 bytes [V: R1-loc]) | drawn as real points (source 8) |

Placement: Galactocentric → Galactic (Sun at x = −R0, offset by z☉) → ICRS by the matrix in Appendix B, origin at the SSB. `cls` kind 6 (model particle), source 9. The card and legend say: "A model of our Galaxy built from measurements. Nobody has photographed the Milky Way from outside; its arms are mapped from inside, and their exact layout is still debated." The disc radius is model-dependent; the popular "100,000 light-years across" is a convention (stars thin out gradually; the disc has no edge).

### 2.5 The Local Group and the Local Volume (redshift-independent distances)

- **Primary source: the Local Volume Database (LVDB)**, Pace (2024), GitHub `apace7/local_volume_database`, licence **CC0-1.0**, latest release **v1.1.3 on 2026-12-02** with assets `comb_all.csv` (877,909 B), `comb_all.ecsv`, `comb_all.fits`; data directory files `dwarf_mw.csv`, `dwarf_m31.csv`, `dwarf_local_field.csv`, `dwarf_local_field_distant.csv`, `gc_harris.csv`, `gc_dwarf_hosted.csv` … [V: R1-loc, R3]. Columns verified in R3 include `ra, dec, name, host, confirmed_real, confirmed_galaxy, rhalf, ellipticity, position_angle, distance_modulus (+errors), ref_distance, apparent_magnitude_v, M_V, distance, distance_em, distance_ep, distance_host`. It is a maintained superset of McConnachie (2012, AJ 144, 4), whose own site answered 403/timeout [V: R1-loc]. Fetch over raw.githubusercontent.com or the release asset (both [V]); pin the release tag in the workflow (as the repository already pins its other GitHub sources) and diff on bump.
- **Distances** come from each object's own distance modulus (TRGB, RR Lyrae, Cepheids, horizontal branch); keep `ref_distance`. Hosts that LVDB does not list as entries (Milky Way, M31, M33, LMC, SMC) get a hand list with references: LMC 49.59 kpc (Pietrzyński et al. 2019, Nature 567, 200), SMC 62.44 kpc (Graczyk et al. 2020, ApJ 904, 13), M31 761 ± 11 kpc (Li et al. 2021, ApJ 920, 84), M33 about 850 kpc [U: choose a TRGB reference].
- **Beyond about 3 Mpc to 40 Mpc** the right source is **Cosmicflows-4** (Tully et al. 2023, ApJ 944, 94; 55,877 galaxies in 38,065 groups). It is NOT reachable today: its home, the Extragalactic Distance Database, serves an incomplete TLS certificate chain (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) and its plain-http port timed out [V: R1-desi, R3]; the VizieR/CDS copies are down [V: R1-irsa, R2]. Stage 1 therefore uses LVDB to its limit plus the redshift layer (2.6) with group compression, and Stage 2 adds CF4 when either EDD fixes its chain or CDS returns (the pipeline may also pin EDD's intermediate certificate explicitly; that is a small, reviewable code change). The Updated Nearby Galaxy Catalogue (Karachentsev et al. 2013, AJ 145, 101) host `sao.ru` has the same TLS problem [V: R1-loc].
- **Why not redshift here:** within about 10 Mpc peculiar velocities (±200–300 km/s) are as large as the Hubble flow (H0 × 3 Mpc ≈ 200 km/s), so redshift distances are wrong by up to 100%; M31 is even approaching us.

### 2.6 The nearby all-sky web (to about 400 Mpc)

Sources, all merged into the real web files (A5), each point tagged with its source bits:

| Survey | What | Access (verified) | Size / count | Licence / terms |
|---|---|---|---|---|
| **2MRS** v2.4 (Huchra et al. 2012, ApJS 199, 26) | 44,599 galaxies, K_s ≤ 11.75, all sky at \|b\| ≥ 5° (8° toward the bulge) | preferred: HEASARC TAP table `twomassrsc`, **44,599** rows over https [V: R4]; fallback `http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz` 39,501,956 B [V: R1-desi] (its https has a certificate name mismatch [V]; plain http with a pinned sha256 is acceptable for a frozen file) | 44,599 | readme: cite Huchra et al.; "**Please do not redistribute any of these files**" [V: R2] — see owner decision 6 |
| CfA redshift catalogue ZCAT (Huchra et al.) | bright nearby galaxies, used only to fill bright galaxies the fibre surveys miss | HEASARC `zcat`, **58,738** rows [V: R4] | | cite Huchra et al. 1999 [U: exact reference] |
| **6dFGS** DR3 (Jones et al. 2004, 2005, 2009, MNRAS 399, 683) | southern sky \|b\| > 10°, K ≤ 12.65 | `http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz` 5,467,545 B [V: R1-desi] | 124,647 redshifts in DR3 [U: count from the paper; quality cut q ≥ 3 leaves about 110,000] | cite the three papers [U: no explicit licence found] |
| **SDSS DR17** main + BOSS + eBOSS (Abdurro'uf et al. 2022, ApJS 259, 35) | north and equatorial | Data Lab `sdss_dr17.specobj` [U today: Data Lab down in R1-dl]; fallback `https://data.sdss.org/sas/dr17/sdss/spectro/redux/specObj-dr17.fits` 6,741,023,040 B [V: R1-desi] streamed column-wise; DR16Q `DR16Q_v4.fits` 1,718,484,480 B [V] | ≈ 4 M good spectra, ≈ 1.3 M not already in DESI DR1 [U: estimate] | public; SDSS-IV acknowledgement text required |
| **DESI DR1 BGS** (z < 0.6) | dense north/equatorial | as 2.7 | part of DESI | CC BY 4.0 |
| 2dFGRS (Colless et al. 2001) | two strips | `www.2dfgrs.net` answers but its data paths returned 404/empty pages [V: R1-desi, R2] | 245,591 | Stage 2 [U] |

Processing (`tools/build_web_real.py`):

1. **Quality:** DESI `zwarn = 0`, `spectype ∈ {GALAXY, QSO}`, **`zcat_primary = true`** (DR1 `zpix` holds one row per survey/program coadd, so the same object can appear more than once; the current `fetch_desi_web.py` does not filter on this, so a few per cent of today's points are duplicates — fix in v119); SDSS `zwarning = 0`, `class ∈ {GALAXY, QSO}`, `sciencePrimary = 1`; 6dFGS quality q ≥ 3; 2MRS all; Milliquas spectroscopic redshifts only (section 2.9).
2. **De-duplication across surveys:** match on the sphere within 3″ and |Δz| < 0.002(1 + z); keep the redshift with the best precision (DESI > SDSS > 6dFGS > 2MRS > Milliquas). Without this, overlapping surveys draw doubled points.
3. **Frame:** convert each heliocentric/barycentric redshift to the CMB rest frame, (1 + z_CMB) = (1 + z_hel)(1 + v·n̂/c), with the Sun's CMB velocity v = 369.82 km/s toward (l, b) = (264.021°, 48.253°) (Planck Collaboration I 2020, A&A 641, A1) = RA 167.942°, Dec −6.944° [L]. The current pipeline skips this, which shifts nearby galaxies by up to 5.5 Mpc in a dipole pattern; it matters below z ≈ 0.05.
4. **Distance:** D_C(z_CMB) for the A2 cosmology (radiation and the 0.06 eV neutrino included: at z = 3.5 this changes D_C by 1.6 Mpc relative to today's matter + Λ integrator [L: work/cosmo.py]).
5. **Fingers of God:** in redshift space a cluster's member galaxies spread along the line of sight into a spike pointing at Earth (their orbital speeds of ~1,000 km/s read as ±15 Mpc). A viewer will read those spikes as real filaments aimed at us. Correction: a friends-of-friends group finder on the merged catalogue below z = 0.2 (transverse linking length scaled with the local mean galaxy separation and a radial-to-transverse ratio of 10, following Tempel et al. 2014, A&A 566, A1), then each member of a group with at least 4 members is moved radially so that the group's radial spread equals its transverse spread (bit 5 set). DESI's own DR1 group catalogue VAC exists for cross-checking (`bgs-groups-dr1-v1.0.fits`, and the Yang et al. `gfinder` VAC) [V: R3]. The milder "Kaiser" flattening of walls along the line of sight is not corrected and is stated in the accuracy text.
6. **Local Volume hand-over:** galaxies within 3 Mpc of LVDB entries (same object by 30″ match) are removed from the web file so a galaxy never appears twice at two distances.

### 2.7 The deep web

- **DESI DR1** (DESI Collaboration et al. 2025, arXiv:2503.14745), licence **CC BY 4.0** with required citation and acknowledgement text [V: R2, file `dr1/LICENSE.md`]. DESI DR2 exists on the server but answers **401 Authorization Required** (not public; DESI papers say early 2027) [V: R1-desi]. Primary access stays NOIRLab Astro Data Lab TAP `desi_dr1.zpix` as today. Data Lab is **intermittent**: on 3 Dec 2026 it timed out and then returned 502 on every query in the morning [V: R1-dl], answered two hours later but still timed out on 2 of 5 light queries [V: R4] (it worked on 16 Sep 2026: `PROVENANCE.json` run 35045841315). Verified in R4: the `desi_dr1` schema has `zpix`, `ztile`, `target`, `photometry` and a ready cross-match to SDSS (`x1p5__zpix__sdss_dr17__specobj`, useful for de-duplication); `zpix` columns include `zcat_primary`, `deltachi2`, `random_id`, `bgs_target`, `desi_target`, `mean_fiber_ra/dec`, `spectype`, `zwarn`. **TAP-free fallback, verified reachable:** the DESI server's own redshift catalogues, `https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/zall-pix-iron.fits` (22,371,272,640 B), or per program `zpix-main-dark.fits` (11,289,738,240 B), `zpix-main-bright.fits` (9,425,099,520 B), `zpix-main-backup.fits` (1,561,864,320 B), `zpix-sv3-bright.fits` (737,565,120 B) [V: R1-desi, R4]. A runner can stream a FITS binary table row by row and keep only ra, dec, z, zwarn, spectype, zcat_primary, targetid and the target bits without storing the file [U: download throughput not measured; budget 30 minutes]. Implement both paths; prefer TAP (banded by `random_id` as today, with retries), fall back to streaming.
- **How many points:** all of them. In a 1% `random_id` band, `zwarn = 0`, spectype GALAXY or QSO, 0.001 ≤ z ≤ 3.5 gives **162,691** rows [V: R4], i.e. ≈ 16.3 M rows in all; DR1 has 18.7 M unique objects of which about 13.1 M galaxies and 1.6 M quasars (DESI DR1 paper), so on the order of 10% of `zpix` rows are repeat observations removed by `zcat_primary` (the exact count timed out in R4 [U]). Expect ≈ 14 M unique usable DESI points. With no download cap, the map should be the whole DESI DR1, tiered (A6), not a 3 M subsample.
- **Galaxy type:** keep the DESI target class (`bgs_target`, `desi_target` bits) to set `kind`: LRG → red (1), ELG → blue (2), BGS → galaxy (0), QSO → quasar (3). This lets the engine colour the web by population, which is real information (red galaxies crowd into the nodes, blue ones trace filaments).
- **Redshift range:** z ≤ 3.5 today; raise to z ≤ 5.0 for spectype QSO only, with a validation check that QSOs at z > 4 are < 1% of QSOs (spurious high-z fits are DESI's known failure mode) [U: fraction to measure].
- **SDSS/BOSS/eBOSS** add area and quasars where DR1's first-year footprint has holes; 6dFGS and 2MRS add the southern low-z sky. GAMA (DR4 reachable [V: R1-desi]) and 2dFGRS add little area beyond DESI and SDSS and are Stage 2.
- **What the viewer would otherwise misread:** (a) the radial thinning (mean spacing in the shipped subsample: 6.3 Mpc at 100 Mpc, 9.9 Mpc at 400 Mpc, 16 Mpc at 1,000 Mpc, 38 Mpc at 2,000 Mpc, 55 Mpc at 4,000 Mpc [L: work/desi_stats.py]) means the web is visible as a web only to about 1.5 Gpc; beyond that the points are a sparse sampling of bright galaxies and quasars and must not be described as filaments; (b) the footprint edges are survey boundaries, not structure; (c) the empty band along the Milky Way (0% of the DESI footprint lies at |b| < 10° [L]) is dust, not a void.

### 2.8 Galaxy clusters as their own layer

| Catalogue | Count | Access (verified) | Redshifts |
|---|---|---|---|
| **eRASS1** primary (Bulbul et al. 2024, A&A 685, A106; Kluge et al. 2024, A&A 688, A210) | 12,247 optically confirmed, western Galactic hemisphere only | `https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/BulbulE_DR1/erass1cl_primary_v3.2.fits` 48 MB (tgz 23 MB) [V: R1-loc] | photometric, some spectroscopic |
| eRASS1 superclusters (Liu et al. 2024, A&A 683, A130) | 1,338 | `…/LiuA_DR1/erass1sc.fits` 132 KB [V: R1-loc] | used for structures.json |
| **ACT DR5** (Hilton et al. 2021, ApJS 253, 3) | 4,195 | `https://lambda.gsfc.nasa.gov/data/suborbital/ACT/ACT_dr5/DR5_cluster-catalog_v1.1.fits` 10,612,800 B [V: R1-loc] | mixed spec/phot |
| ACT DR6 (arXiv:2507.21459) | 10,040 | LAMBDA product page answers [V: R2] but the FITS path is not in its HTML and two guessed paths 404 [V: R2] | Stage 2 [U] |
| **SPT-SZ 2500d** (Bocquet et al. 2019, ApJ 878, 55; catalogue of Bleem et al. 2015, ApJS 216, 27) | 677 candidates [U: count from Bleem 2015] | `https://pole.uchicago.edu/public/data/sptsz-clusters/2500d_cluster_sample_Bocquet19.fits` 141,120 B [V: R1-loc] | |
| SPT-3G deep joint (arXiv:2503.17271) | [U] | `…/spt3g_deep_cluster_sample/SPT3G_pol_Deep_joint_catalog.fits` 129,600 B [V: R3] | |
| SPTpol 500d, SPT-3G 1500d | | hosted on anl.box.com links [V: R2] | not fetchable without a browser; skip |
| **Planck PSZ2** (Planck Collaboration XXVII 2016, A&A 594, A27) | 1,653 | `https://irsa.ipac.caltech.edu/data/Planck/release_2/catalogs/HFI_PCCS_SZ-union_R2.08.fits.gz` 155,324 B [V: R1-irsa]; also IRSA TAP table `com_pccs2_sz_union` [V] | |
| MCXC (Piffaretti et al. 2011, A&A 534, A109) | 1,743 | HEASARC TAP `mcxc`, **1,743** rows; columns name, alt_name, other_names, ra, dec, lii … [V: R4] | spectroscopic (from literature) |
| MCXC-II (Sadibekova et al. 2024, A&A 688, A187) | 2,221 | VizieR only (down) [U] | Stage 2 |
| Abell/ACO (Abell, Corwin & Olowin 1989, ApJS 70, 1) | 5,250 incl. supplementary | HEASARC TAP `abell`, **5,250** rows [V: R4] | many without z: those are shown as names on the sky only when matched to another catalogue |
| Planck PSZ2 at HEASARC | 1,653 | HEASARC `plancksz2`, **1,653** rows [V: R4] (second source for PSZ2) | |
| ACT and SPT at HEASARC | | tables `actszclust`, `sptszgalcl` exist [V: R4]; row counts not taken | backup copies |
| redMaPPer SDSS (Rykoff et al. 2014, ApJ 785, 104) | 26,111 | host `risa.stanford.edu` no longer resolves [V: R1-loc] | dropped |
| Manticore-Local clusters (McAlpine et al. 2025, MNRAS 540, 716) | named local clusters with posterior distances | `https://digitaltwin.fysik.su.se/downloads/manticore-local-clusters.csv` 8,687 B, columns verified [V: R2] | used to cross-check names and distances of local clusters only |

Merge (`tools/build_clusters.py`): match within max(2′, 0.5 × θ500) and |Δz| < 0.02(1 + z); prefer spectroscopic z; keep every catalogue name; M500 from the SZ or X-ray catalogue with its reference (masses are model-dependent: state "estimated mass"). Distances from z (clusters are far enough that peculiar velocity is < 5% beyond 60 Mpc; the few nearer clusters, Virgo and Fornax, use redshift-independent distances: Virgo 16.5 Mpc, Mei et al. 2007, ApJ 655, 144; Fornax 20.0 Mpc, Blakeslee et al. 2009, ApJ 694, 556). Expected unique clusters ≈ 22,000–26,000 [U]. Emphasis on reach: ACT and SPT clusters extend beyond z = 1.5; the clusters layer lists, for the journey, the most distant confirmed clusters (section 7.1).

### 2.9 The high-redshift reach: quasars and record holders

- **Quasars:** DESI DR1 QSOs (in the web files, kind 3) plus **Milliquas v8 "Final Edition"** (Flesch 2023, Open J. Astrophys. 6, 49): 1,021,800 objects of which 907,144 type-I QSOs/AGN, complete from the literature to 30 June 2023 [V: R2 readme]; file `https://quasars.org/milliquas.fits.zip` 42,036,570 B [V: R2]; also HEASARC TAP table `milliquas`, **1,021,800** rows [V: R4] (preferred: queryable, https, NASA archive). Keep only objects with a spectroscopic redshift and not flagged as candidates (the readme's own type and redshift-quality codes; the 66,026 radio/X-ray candidates are excluded) and de-duplicate against DESI/SDSS. Milliquas adds the southern and pre-DESI quasars that make the quasar shell all-sky. Terms: cite Flesch 2023 [U: no explicit licence text read].
- **Record holders and landmarks:** `landmarks.json`, hand-curated (section 7.1), each with z, the kind of redshift, position, reference and an as-of date. It is edited by people and reviewed like code, never scraped.

### 2.10 Named large-scale structures

`structures.json`, hand-curated (section 7.2), with a `status` that the engine shows: established; debated; single-study; model-derived. Extended structures are drawn as soft labelled regions, never as hard outlines, and the blurb gives the reference. Systematic catalogues back the curated list: eRASS1 superclusters (1,338, [V]), DESIVAST voids (DESI DR1 VAC, eight void catalogues from four void finders, NGC and SGC, `DESIVAST_BGS_VOLLIM_*` [V: R3]) and the Manticore local void catalogue (`voids.cosmictwin.org`, page [V: R3], file links not exposed [U]).

### 2.11 The filaments themselves

See section 4.

### 2.12 The simulated fill

See section 3.

### 2.13 The edge

Computed for the A2 cosmology with radiation and neutrinos (astropy FlatLambdaCDM with Ω_m excluding the 0.06 eV neutrino so that the total matches Planck's 0.3153) [L: work/cosmo.py, output work/cosmo_out.txt]:

| Quantity | Value | Check |
|---|---|---|
| Age of the universe | 13.796 Gyr | Planck 2018: 13.797 ± 0.023 Gyr |
| Comoving distance to last scattering (z* = 1089.92) | **13,871 Mpc = 45.24 billion ly** | Planck's r*/θ* = 144.43 Mpc / 0.0104110 = 13,873 Mpc |
| Particle horizon (comoving distance light could have travelled since t = 0) | **14,151 Mpc = 46.15 billion ly** | the often-quoted "46.5 billion ly" comes from slightly older parameters; the difference is model-dependent at the 1% level |

The map's boundary is the particle horizon, drawn as a clean labelled sphere: "Edge of the observable universe — about 46 billion light-years away now. Light from beyond has not had time to reach us." A second, fainter sphere at 13,871 Mpc is "the afterglow of the Big Bang (cosmic microwave background), emitted 380,000 years after the Big Bang, now 45 billion light-years away". Between z ≈ 20 (10,950 Mpc) and the afterglow the map is deliberately empty and labelled "before the first galaxies" (owner decision 3: the afterglow is a boundary, not the focus). A CMB texture (Planck SMICA) is optional, Stage 3 [U].

### 2.14 Scale and time tables

`meta.json → distance_table`: z from 0 to 1100 on 600 log-spaced points (plus z = 0), with D_C (Mpc), lookback time (Gyr) and age at that z (Gyr), all from A2. The engine interpolates in either direction (D_C → z → lookback) for the readout "you are X billion light-years from Earth; light from here left Y billion years ago". One cosmology, one table, built by the pipeline and checked by a unit test against the values below; the browser never integrates the Friedmann equation itself.

| z | D_C (Mpc) | D_C (billion ly) | Lookback (Gyr) | Age then |
|---|---|---|---|---|
| 0.0231 (Coma) | 102 | 0.333 | 0.330 | 13.47 Gyr |
| 0.1 | 434 | 1.417 | 1.351 | 12.44 Gyr |
| 0.5 | 1,952 | 6.37 | 5.21 | 8.58 Gyr |
| 1 | 3,402 | 11.10 | 7.95 | 5.84 Gyr |
| 2 | 5,313 | 17.33 | 10.53 | 3.27 Gyr |
| 3.5 (DESI QSO limit today) | 6,953 | 22.68 | 12.00 | 1.80 Gyr |
| 8.13 (record quasar) | 9,167 | 29.90 | 13.17 | 622 Myr |
| 14.44 (record galaxy) | 10,376 | 33.84 | 13.51 | 282 Myr |
| 1089.92 (last scattering) | 13,871 | 45.24 | 13.795 | 0.38 Myr |

The two distances a viewer confuses: a galaxy whose light left 11 billion years ago is now 17.3 billion ly away (z = 2). The readout must give both, as "now X away; light left Y ago", never "Y light-years away".

---

## 3. The simulated fill

### 3.1 What it is for, and what it may claim

The real data cover about a third of the sky at depth (DESI DR1 footprint 31.2% of the sky by HEALPix occupancy at NSIDE 64 [L]) and almost nothing in the plane of the Milky Way. The fill shows what the standard model (ΛCDM with Planck 2018 parameters) predicts is statistically there: the right amount of clustering, the right filament and void sizes, structure growing more pronounced toward the present. It is **not** a map: no fill point corresponds to a real galaxy, and the fill does not know where the real superclusters in the unsurveyed sky are. Public text (legend, tap card, About): "Simulated: what the standard cosmological model predicts the cosmic web looks like in regions no survey has mapped. These are not real galaxies, and their positions are random."

### 3.2 Options weighed

| Option | For | Against | Verdict |
|---|---|---|---|
| Constrained simulations of the local universe (Manticore-Local/BORG-2M++, CLUES/SLOW, SIBELIUS-DARK) | reproduce the real nearby superclusters, even behind the Milky Way | only to ~200–300 Mpc; Manticore density fields come from an S3 bucket whose key host timed out [V: R1-sol]; terms "freely available for scientific use" (redistribution in an app not stated) [U]; CLUES/SIBELIUS data need accounts | Stage 2, for the Zone of Avoidance within 200 Mpc only, if access and terms are confirmed (owner decision 4) |
| Public N-body lightcones (AbacusSummit on the DESI server [V: R3 listing of `public/cosmosim/AbacusSummit/`]; DESI DR1 AbacusSummit and EZmock mocks [V: R2]; Uchuu, whose data portal has an expired certificate [V: R3]) | full N-body, published | the DESI DR1 mocks are cut to the DESI footprint (exactly where we do not need them); the full AbacusSummit halo lightcones are terabytes, cover an octant to z ≈ 0.8–2.45 from a box corner, and need careful sub-selection; licences per product [U] | not adopted for Stage 1 |
| **In-pipeline 2LPT lightcone from the Planck power spectrum** | no external dependency, licence-free, deterministic, a proper lightcone (structure grows with distance), sized to our exact needs, proven feasible below | second-order perturbation theory blurs the densest knots (no virialised clusters); statistical only | **adopted for Stage 1** |

### 3.3 Prototype (evidence) [L: work/lpt_fill.py, work/slices.py, work/cic.py]

- Linear P(k) at z = 0 from CAMB 2.0.5 with Planck 2018 parameters (σ8 comes out 0.8109; Planck: 0.8111). Gaussian field, Zel'dovich plus second-order displacements, each particle displaced by D(z) of its own comoving distance from the observer at the box centre (so the fill is a lightcone: structure weaker with lookback), then sampled to the measured DESI n(r) with a density-dependent selection probability ∝ (1 + δ)^α.
- **Cost:** 512³ particles in a 1,000 Mpc box (1.95 Mpc cells): 53–56 s on 4 cores, peak memory 13.1 GB (unoptimised; halving it is straightforward by computing one displacement component at a time). 256³: 8.5 s, 1.8 GB. A GitHub-hosted runner has 4 cores and 16 GB, so each level fits.
- **Calibration of α by counts-in-cells:** normalised variance of counts in 10 Mpc cubes, 150 < r < 450 Mpc, inside the DESI footprint: real DESI subsample 3.458; fill with α = 1.6: 16.69; α = 0.9: 7.56; **α = 0.3: 3.453** [L: evidence/cic-calibration.txt]. The pipeline re-fits α per distance shell with this statistic and fails the build if |σ²_fill/σ²_real − 1| > 0.15 in any shell with enough cells.
- **Look:** `evidence/fill-vs-real-slab-alpha0.3.png` shows a 24 Mpc equatorial slab to 480 Mpc, real DESI left (35,353 points) and fill right (30,252 points). Densities and filament scales match by eye; the real data show radial fingers of God and sharper knots that the fill lacks. `fill-vs-real-slab.png` (α = 1.6) shows the failure the calibration prevents (over-clumped).

### 3.4 Production specification (`tools/build_fill.py`)

1. **Three nested levels, each its own periodic box centred on the observer** (one box cannot be both large and fine on a 16 GB runner):

| Level | Box | Grid | Cell | Used for r | Notes |
|---|---|---|---|---|---|
| L1 | 1,200 Mpc | 512³ | 2.34 Mpc | 0–520 Mpc | where surveys resolve filaments |
| L2 | 3,600 Mpc | 768³ | 4.69 Mpc | 480–1,750 Mpc | |
| L3 | 22,000 Mpc | 768³ | 28.6 Mpc | 1,700–10,950 Mpc | sampling spacing there is ≥ 40 Mpc, so finer cells would not show |

Overlaps (480–520, 1,700–1,750 Mpc) are cross-faded by complementary sampling weights so there is no hard seam; the levels are independent realisations, so filaments do not continue across the blend shell (a stated limitation; nested-mode "zoom" initial conditions are a Stage 3 refinement). No box is repeated, so there is no visible periodicity (L3 is larger than the volume it fills).
2. **Growth:** D(z) and the second-order D2 ≈ −3/7 D² from the A2 cosmology, applied per particle at its own distance.
3. **Target density n_t(r):** the real catalogue's n(r) at f = 1 measured in its best-covered sky (the median over HEALPix pixels with completeness > 0.8 in each 25–100 Mpc shell). Beyond the deepest real shell (QSOs end near 7,000–8,000 Mpc) n_t holds at 5 × 10⁻⁷ Mpc⁻³ to z = 10 (9,632 Mpc) and tapers linearly to zero at z = 20 (10,950 Mpc): galaxies did exist there, and no survey defines a density, so the display density is a stated choice.
4. **The mask (exactly the unmeasured regions):** completeness C(pixel, shell) = smoothed n_real / n_t, on HEALPix NSIDE 64 (0.92° pixels) × 25–100 Mpc shells, smoothed over one pixel and one shell; computed from the merged real catalogue itself, so every survey's footprint, depth limit and the Zone of Avoidance enter automatically, with no hand-drawn masks. Fill density n_fill = n_t × max(0, 1 − C/0.7). Where C = 0 the fill supplies everything; where C ≥ 0.7 there is none; the total density stays between 0.7 and 1.0 n_t everywhere, so the seam is never a brightness step of more than 30% and is graded over at least one pixel and one shell. The explicit per-survey footprint maps (DESI LSS `hpmaps` at NSIDE 256 [V: R3], 6dFGS and 2MRS latitude cuts) are used only for validation.
5. **Galaxy kind in the fill:** drawn from the real kind mix at the same distance (fraction of red, blue, quasar per shell), so colour-by-type does not reveal the seam.
6. **Environment tags** computed on the fill with the same code as on real data (section 4).
7. **Separate file, separate bits:** `web_fill_t*.upc`, `simulated: true`, every `cls` source = 15. Never merged with real files.
8. **Validation, failing the build:** (a) no fill point where C ≥ 0.7; (b) counts-in-cells match (3.3); (c) total density per shell within ±10% of n_t in fully unmeasured pixels; (d) the fill's power spectrum at z ≈ 0 within ±10% of the linear CAMB P(k) for k < 0.05 Mpc⁻¹; (e) deterministic: same seed, same sha256.
9. **Cost:** about 3 × 1–4 minutes of compute on one runner; the fill is rebuilt only when the real catalogue's coverage changes (a new DESI release), not monthly.

---

## 4. Filaments: making the structure the star

What is defensible: the cosmic web is a statistical structure defined by the galaxy density field; every published "filament catalogue" depends on a method and a smoothing scale (Libeskind et al. 2018, MNRAS 473, 1195, compared twelve methods and found they agree on the big filaments and disagree on the thin ones). The app should therefore (a) show the galaxies themselves, (b) classify each galaxy's environment with one transparent, standard method, and (c) optionally draw filament spines from that same field, all labelled with the method.

### 4.1 Environment classification (Stage 1)

`tools/build_web_real.py` and `build_fill.py`: deposit galaxies on a grid (cloud-in-cell), divide by the expected density n_t(r) × completeness (so survey thinning does not read as voids), smooth with a Gaussian of R_s = max(2 Mpc, 1.5 × local mean separation), compute the Hessian of the smoothed density, and count eigenvalues above a threshold λ_th (Hessian of the smoothed density as in Aragón-Calvo et al. 2007, A&A 474, 315; eigenvalue counting as in the tidal scheme of Hahn et al. 2007, MNRAS 375, 489): 3 → node, 2 → filament, 1 → wall, 0 → void. λ_th is set per shell so that the volume fractions match those measured in the well-sampled inner shells (method-dependent; roughly half the volume void, a few per cent filament and well under 1% node, per the comparison in Libeskind et al. 2018). Store as `cls` bits 3–4. Only where the mean separation is below 12 Mpc (r ≲ 1,000 Mpc for DESI at f = 1); beyond, environment = 0 and a header flag says "not classified". The engine can then brighten filament and node galaxies and dim void galaxies, which is exactly what makes the web read on a phone, with no invented geometry. Accuracy text: "Filament and void shading: classified from the local galaxy density (smoothed over a few million light-years); thin filaments are uncertain."

### 4.2 Published filament catalogues considered

| Catalogue | Verdict |
|---|---|
| Tempel et al. 2014 (SDSS Bisous filaments, MNRAS 438, 3465) | SDSS only, VizieR only (CDS down) → not now |
| Malavasi et al. 2020 (DisPerSE on SDSS/BOSS) | not probed [U] |
| "SDSS-IV Cosmic Web Catalog" (Zenodo 6244866, DirSCMS on 2-D redshift slices) | reachable, CC BY 4.0, but 735,684,480 B and 2-D per slice [V: R1-sol, R3] → not suitable for 3-D |
| DESI DR1 | no filament VAC; void VAC DESIVAST exists [V: R3] |

### 4.3 Filament spines (Stage 2)

Spines from the 4.1 density field by ridge tracing (subspace-constrained mean shift on the smoothed field, the method behind the Zenodo catalogue; pure numpy), separately for real and fill, only where 4.1 classifies. Format `FIL1`: header JSON + per polyline uint16 point count + int16 lattice triples (step 0.5 Mpc) + uint8 mean density rank; ≈ 40,000 segments, ≈ 1.5 MB. Labelled "filament spines traced from galaxy density (method: …)". Stage 2 because the environment tags already deliver most of the visual benefit and the spines need tuning against the real data to avoid drawing noise.

### 4.4 Reconstructed local density fields (Stage 2/3)

Cosmicflows-4 and Manticore reconstructions infer the density field from peculiar velocities and fill the Zone of Avoidance with real (inferred) structure to ~200 Mpc. They would be shown as a translucent "reconstructed density" layer, distinct from both real points and fill, with its own label. Access is [U] (EDD TLS; Manticore S3 key host timed out), so this waits.

---

## 5. Byte budget and loading order

| Group | Files | Bytes (estimate) |
|---|---|---|
| Entry | meta.json, landmarks.json | 0.1 MB |
| Earth | earth_color_2k or 4k | 0.6 / 2.0 MB |
| Solar System | smallbodies.bin, spacecraft.json | 1.5 MB |
| Stars | stars_near t0 + t1, stars_named | 2.4 MB |
| Milky Way | milkyway_model.upc | 1.6 MB |
| Local Group | localvolume.json | 0.15 MB gz |
| Clusters, structures | clusters.json, structures.json | 0.85 MB gz |
| Real web | t0 … t4b | 66 MB |
| Simulated fill | t0 … t3 | 52 MB |
| **Total in the repository per build** | | **≈ 128 MB** |

Loading order (the engine owns the indicator and the timing): (1) meta.json and landmarks on entry; (2) Earth texture for the device; (3) web_real_t0 and web_fill_t0 (≈ 11 MB together: the whole universe is visible at f = 0.05 within the first seconds, and the journey can begin); (4) stars_near_t0, smallbodies, spacecraft, localvolume, milkyway_model, clusters, structures (≈ 6 MB, needed as soon as the camera leaves Earth); (5) higher tiers of real and fill up to the device's f; (6) stars_near_t1 and Stage 2 layers on demand. A phone at f = 0.10 downloads about 33 MB in total once, then serves it from cache.

Hosting: files ≤ 50 MB each in `universe/<build>/` on the GitHub Pages branch, committed by the pipeline only when a build's inputs change (all sources but small bodies and spacecraft are frozen data releases; the build id is a hash of inputs and code, so a monthly run with unchanged inputs commits nothing). Small bodies and spacecraft are tiny and refresh monthly in place. Old build directories are deleted in the same commit that publishes a new one. Expected history growth: ≈ 128 MB per rebuild, perhaps 2–3 rebuilds a year (DESI DR2 in 2027, method changes). See owner decision 5 for the alternative of a separate data repository.

---

## 6. The accuracy statement the app makes about itself

Short form (legend, always reachable):

> **Real:** every warm point is a galaxy or quasar whose distance was measured from its spectrum (DESI, SDSS, 6dF, 2MRS and others). Stars are from Gaia. Nearby galaxies use measured distances (Local Volume Database).
> **Simulated (blue-grey):** where no survey has looked, the standard cosmological model's prediction of what is statistically there. Not real galaxies. Switch it off with "Real data only".
> **Model or diagram:** the Milky Way's shape, the heliosphere's shape and the Oort cloud are drawn from measurements and theory; nobody has seen them from outside.

Long form (About this map):

1. Distances are where galaxies are now (comoving), computed from redshift with one standard model of the universe (Planck 2018: 13.8 billion years old, H0 = 67.4 km/s/Mpc). If the expansion rate is really 73 km/s/Mpc, as nearby measurements suggest, every distance beyond our cosmic neighbourhood shrinks by about 8%; astronomers have not settled this.
2. We see distant galaxies as they were when their light left, up to 13.5 billion years ago; the map places them where they would be now.
3. Each redshift distance is uncertain by a few million light-years because galaxies also move through space. Galaxy clusters are corrected for the strongest version of this (otherwise they would appear as spikes pointing at Earth). Walls still look somewhat flattened along our line of sight.
4. Far away, surveys see only the brightest galaxies, so the web looks thinner with distance; that is our view, not the universe.
5. The empty band across the map is the Milky Way's dust hiding what is behind it.
6. Earth is at the centre because every observer is at the centre of their own observable universe: it is a sphere of light-travel around wherever you stand, not a special place.
7. The edge is about 46 billion light-years away now (the particle horizon in this model; often quoted as 46.5). The afterglow of the Big Bang marks the limit of what light can show us, at 45 billion light-years.
8. Planets, Moon and Sun are computed for the app's clock to within a fraction of a degree; asteroids and Kuiper-belt objects are computed from their measured orbits.

Per-layer one-liners for tap cards are in `meta.json → accuracy`.

---

## 7. Curated lists (as of 3 December 2026)

Positions marked "designation" are read from the object's J2000 name (good to about 1′, ample for the map) and must be refined from the reference when `landmarks.json` is written; "published" means taken from the reference or an authoritative page. D_C, lookback and age from the A2 cosmology [L: work/cosmo_out.txt].

### 7.1 Record holders and landmarks

| Record / landmark | Object | z (kind) | RA, Dec (J2000) | D_C, lookback | Reference |
|---|---|---|---|---|---|
| Most distant spectroscopically confirmed galaxy | MoM-z14 | 14.44 (spectroscopic, JWST NIRSpec) | 150.0935, +2.2733 (published: 10:00:22.45 +02:16:23.7, NASA Webb release; a second source differs by 0.5″) | 10,376 Mpc; 13.51 Gyr; 282 Myr after the Big Bang | Naidu et al. 2025, arXiv:2505.11263 |
| Previous record | JADES-GS-z14-0 | 14.32 (spectroscopic; ALMA [O III] 14.18) | 53.0829, −27.8556 (designation-level [U]) | 10,360 Mpc; 13.51 Gyr | Carniani et al. 2024, Nature 633, 318 |
| Photometric candidates beyond z ≈ 15 | several | candidates only | – | – | shown only as text: "candidates to z ≈ 25 await spectra" [U: pick one review reference] |
| Most distant quasar | J1504+6252 ("Dún Aonghasa") | 8.129 ± 0.005 (spectroscopic, JWST) | 226.0, +62.87 (designation) | 9,167 Mpc; 13.17 Gyr; 622 Myr | Wolf et al. 2026, A&A (published 24 Nov 2026), arXiv:2611.31385 [U: author list and arXiv id from press coverage only] |
| Previous quasar records | EUCL J1729+6410 (z ≈ 7.77, 2026); J0313−1806 | 7.6423 ± 0.0013 ([C II]) | J0313−1806: 48.4327, −18.1101 (published: 03:13:43.84 −18:06:36.4) | 9,020 Mpc | Wang et al. 2021, ApJL 907, L1 |
| Most distant protocluster (spectroscopic) | A2744-z7p9OD | 7.88 | ≈3.60, −30.38 (behind Abell 2744, designation-level [U]) | 9,093 Mpc; 13.15 Gyr | Morishita et al. 2023, ApJL 947, L24 |
| Earliest hot cluster gas (Sunyaev–Zel'dovich) | SPT2349−56 | 4.30 | 357.43, −56.64 (designation) | 7,541 Mpc; 12.39 Gyr | Zhou et al. 2026, Nature 649, 1130; discovery Miller et al. 2018, Nature 556, 469 |
| Most distant mature galaxy cluster with hot gas | XLSSC 122 | 1.98 (spectroscopic) | 34.434, −3.759 (designation) | 5,284 Mpc; 10.49 Gyr | Willis et al. 2020, Nature 577, 39 |
| Distant X-ray cluster in formation | CL J1001+0220 | 2.506 | 150.24, +2.34 (designation) | 5,983 Mpc; 11.20 Gyr | Wang et al. 2016, ApJ 828, 56 |
| Most distant SZ-selected cluster with deep X-ray follow-up | SPT-CL J0459−4947 | 1.71 | 74.9, −49.8 (designation) | 4,857 Mpc; 10.00 Gyr | Ghirardini et al. 2021, MNRAS (arXiv:2006.02009) [U: volume] |
| Most distant gamma-ray burst (spectroscopic) | GRB 090423 | ≈ 8.2 | 148.889, +18.149 | 9,187 Mpc; 13.18 Gyr | Tanvir et al. 2009, Nature 461, 1254; Salvaterra et al. 2009, Nature 461, 1258 |
| GRB candidate | GRB 090429B | ≈ 9.4 (photometric) | [U] | – | Cucchiara et al. 2011, ApJ 736, 7 |
| Most distant single star (lensed) | Earendel | ≈ 6.2 (host arc) | ≈ 24.35, −8.46 (WHL0137−08 field, designation-level) | 8,507 Mpc | Welch et al. 2022, Nature 603, 815 |
| Proto-supercluster | Hyperion | 2.45 | ≈ 150.0, +2.3 (COSMOS field) | 5,911 Mpc; 11.13 Gyr | Cucciati et al. 2018, A&A 619, A49 |
| First quasar identified | 3C 273 | 0.158 | 187.2779, +2.0524 | ≈ 680 Mpc | Schmidt 1963, Nature 197, 1040 |
| Famous: Bullet Cluster | 1E 0657−56 | 0.296 | 104.63, −55.95 | ≈ 1,220 Mpc | Clowe et al. 2006, ApJL 648, L109 |
| Famous: El Gordo | ACT-CL J0102−4915 | 0.870 | 15.72, −49.25 | ≈ 3,060 Mpc | Menanteau et al. 2012, ApJ 748, 7 |
| Famous: Coma, Virgo, Perseus, Fornax, Norma, Shapley core | – | see 7.2 | – | – | – |
| Edge markers | last scattering, particle horizon | 1089.92, ∞ | – | 13,871 Mpc; 14,151 Mpc | Planck Collaboration VI 2020 |

Rule: the "record" field is filled only for spectroscopic redshifts; candidates are labelled "candidate" and never called records. The as-of date is shown on the card ("record as of December 2026"). A maintainer reviews this file when a new record is announced; there is no automated source for records.

### 7.2 Named structures

| Name | Type | Centre (approx.) | Extent (approx.) | Status | Reference |
|---|---|---|---|---|---|
| Local Group | group | barycentre between MW and M31 | zero-velocity radius ≈ 1 Mpc | established | McConnachie 2012, AJ 144, 4 |
| Local Sheet and Local Void | wall / void | void centred roughly toward RA 19h, Dec +3°, extending from ~1 to ~25 Mpc [U] | ~ 30 Mpc | established (shape debated) | Tully et al. 2008, ApJ 676, 184; Tully et al. 2019, ApJ 880, 24 |
| Virgo Cluster | cluster | M87, RA 187.706, Dec +12.391 | 16.5 Mpc away, ~2 Mpc radius | established | Mei et al. 2007, ApJ 655, 144 |
| Fornax Cluster | cluster | NGC 1399, RA 54.62, Dec −35.45 | 20.0 Mpc | established | Blakeslee et al. 2009, ApJ 694, 556 |
| Local (Virgo) Supercluster | supercluster | centred near Virgo | ~ 30 Mpc | established | de Vaucouleurs 1953, AJ 58, 30 |
| Laniakea | basin of attraction | near the Norma cluster / Great Attractor, l ≈ 307°, b ≈ 9° [U], ~ 70 Mpc | diameter ≈ 160 h⁻¹ Mpc (≈ 520 million ly) | model-derived (boundary depends on the velocity model; later Cosmicflows-4 work suggests the basin may be larger) | Tully et al. 2014, Nature 513, 71 |
| Great Attractor / Norma Cluster (Abell 3627) | cluster in the Zone of Avoidance | RA 243.9, Dec −60.9, z = 0.0157 | – | established | Kraan-Korteweg et al. 1996, Nature 379, 519 |
| Centaurus (Abell 3526), Hydra (Abell 1060) | clusters | RA 192.2, Dec −41.3 / RA 159.18, Dec −27.52 | – | established | from clusters.json |
| Perseus–Pisces Supercluster | supercluster / chain | Perseus cluster Abell 426, RA 49.95, Dec +41.51, z = 0.0179 | ~ 70–80 Mpc long chain | established | Haynes & Giovanelli 1986, ApJL 306, L55 |
| Coma Cluster (Abell 1656) and Coma Supercluster | cluster / supercluster | RA 194.95, Dec +27.98, z = 0.0231 (~ 100 Mpc) | – | established | Gregory & Thompson 1978, ApJ 222, 784 |
| CfA2 Great Wall | wall | ~ 100 Mpc, RA 9h–17h, Dec +8° to +44° [U] | ≈ 200 × 60 × 5 h⁻¹ Mpc | established | Geller & Huchra 1989, Science 246, 897 |
| Shapley Supercluster | supercluster | Abell 3558, RA 201.98, Dec −31.50, z = 0.048 (~ 210 Mpc) | ~ 30 × 40 Mpc core | established | Raychaudhury 1989, Nature 342, 251; Proust et al. 2006 |
| Vela Supercluster | supercluster behind the Milky Way | l ≈ 272°, b ≈ 0°, z ≈ 0.06 | ~ 115 Mpc | single-study (confirmation ongoing) | Kraan-Korteweg et al. 2017, MNRAS 466, L29 |
| Sloan Great Wall | wall | z ≈ 0.073 (~ 320 Mpc), RA ~ 9h–15h, Dec ~ 0° | ≈ 1.37 billion ly long | established (whether it is one bound structure is debated) | Gott et al. 2005, ApJ 624, 463 |
| South Pole Wall | wall | toward the south celestial pole, roughly half the Sloan Great Wall's distance | spans ~ 80° of sky | single-study (Cosmicflows-3) | Pomarède et al. 2020, ApJ 897, 133 |
| Boötes Void | void | RA ≈ 14h50m, Dec ≈ +46°, cz ≈ 15,000 km/s (~ 220 Mpc) | diameter ~ 50–60 h⁻¹ Mpc | established | Kirshner et al. 1981, ApJL 248, L57 |
| Ho'oleilana | proposed single baryon-acoustic shell | centred near the Boötes supercluster, ~ 250 Mpc (z ≈ 0.068) | radius ≈ 155 h₇₅⁻¹ Mpc | single-study | Tully, Howlett & Pomarède 2023, ApJ 954, 169 |
| Dipole Repeller | low-density region inferred from flows | [U] | – | model-derived | Hoffman et al. 2017, Nat. Astron. 1, 0036 |
| KBC Void / local underdensity | void | around us | ~ 300 Mpc | debated (later work disputes its depth) | Keenan, Barger & Cowie 2013, ApJ 775, 62 |
| Saraswati Supercluster | supercluster | RA ≈ 354°, Dec ≈ 0°, z ≈ 0.28 | ~ 200 Mpc | established (single discovery paper) | Bagchi et al. 2017, ApJ 844, 25 |
| Hercules–Corona Borealis Great Wall | proposed GRB clustering | z ≈ 1.6–2.1 | ~ 2–3 Gpc | debated | Horváth, Hakkila & Bagoly 2014, A&A 561, L12 |
| Huge Large Quasar Group | quasar group | z ≈ 1.27, RA ≈ 163°, Dec ≈ +15° [U] | ~ 1.2 Gpc | debated (Nadathur 2013, MNRAS 434, 398) | Clowes et al. 2013, MNRAS 429, 2910 |
| Giant Arc and Big Ring | arcs of Mg II absorbers | z ≈ 0.8, near Boötes | ~ 1 Gpc / ~ 400 Mpc ring | debated | Lopez, Clowes & Williger 2022, MNRAS 516, 1557; Big Ring 2024 [U: reference] |

Hand coordinates marked [U] are filled from the references when the file is written; extents are always shown as "approximate". For superclusters the pipeline also attaches eRASS1 supercluster matches where they exist.

### 7.3 The four statuses, as the app shows them

established: in many independent data sets; debated: real data, interpretation disputed; single-study: one paper, not yet independently confirmed; model-derived: inferred from a model of motions (boundaries move when the model changes).

### 7.4 Scale ladder anchors (for the engine's ladder and readouts)

| Anchor | Distance from Earth | Unit shown | Source |
|---|---|---|---|
| Earth | radius 6,371 km | km | WGS 84 / IUGG |
| Moon | 384,400 km (1.28 light-seconds) | km, light-seconds | JPL |
| Sun | 1 AU (8.3 light-minutes) | light-minutes | IAU |
| Neptune | 30.1 AU (4.2 light-hours) | AU, light-hours | planets.js |
| Heliopause | ~120 AU (Voyager crossings) | AU | Stone et al. |
| Voyager 1 | 173 AU (Dec 2026, ~24 light-hours) | AU, light-hours | Horizons [V] |
| Oort cloud (outer, schematic) | ~100,000 AU (~1.6 ly) | ly | Oort 1950 |
| Proxima Centauri | 1.302 pc = 4.25 ly | ly | Gaia DR3 parallax 768.07 mas |
| 100 pc nearby-star sphere | 326 ly | ly | GCNS |
| Galactic centre | 8.2 kpc ≈ 26,700 ly | ly | GRAVITY |
| Large Magellanic Cloud | 49.6 kpc ≈ 162,000 ly | ly | Pietrzyński et al. 2019 |
| Andromeda (M31) | 761 kpc ≈ 2.48 million ly | million ly | Li et al. 2021 |
| Virgo Cluster | 16.5 Mpc ≈ 54 million ly | million ly | Mei et al. 2007 |
| Coma Cluster | ~100 Mpc ≈ 330 million ly (light left 330 Myr ago) | million ly | z = 0.0231 |
| Sloan Great Wall | ~320 Mpc ≈ 1.04 billion ly | billion ly + lookback | z ≈ 0.073 |
| DESI galaxy reach | z ≈ 1.6: ~4,600 Mpc ≈ 15 billion ly | billion ly + lookback | – |
| Record quasar | 9,167 Mpc ≈ 29.9 billion ly (light left 13.17 Gyr ago) | billion ly + lookback | 7.1 |
| Record galaxy | 10,376 Mpc ≈ 33.8 billion ly (light left 13.51 Gyr ago) | billion ly + lookback | 7.1 |
| Afterglow (CMB) | 13,871 Mpc ≈ 45.2 billion ly | billion ly | 2.13 |
| Edge (particle horizon) | 14,151 Mpc ≈ 46.2 billion ly | billion ly | 2.13 |

---

## 8. Verification table

| Source | Endpoint | Reachable from Actions? | What the probe showed | Run |
|---|---|---|---|---|
| DESI DR1 via Astro Data Lab TAP | datalab.noirlab.edu/tap/sync | **Intermittent** (R1: timeouts then 502 on all queries; R4: 3 of 5 answered) | desi_dr1 tables incl. zpix and an SDSS cross-match; zpix columns; 162,691 good rows in a 1% random_id band | R1-dl, R4 |
| DESI DR1 files | data.desi.lbl.gov/public/dr1/ | Yes | zall-pix-iron.fits 22.37 GB; zpix-main-dark 11.29 GB, -bright 9.43 GB, -backup 1.56 GB; LSS catalogues v1.2/v1.5 (e.g. LRG_full 2.97 GB, QSO_full 1.95 GB) with randoms and NSIDE-256 hpmaps; mocks AbacusSummit + EZmock (bright, dark); VACs incl. bgs-groups (290 MB), gfinder, desivast (VoidFinder NGC 3.9 MB); LICENSE CC BY 4.0 | R1-desi, R2, R3, R4 |
| DESI DR2 | data.desi.lbl.gov/public/dr2/ | Exists, HTTP 401 (not public) | – | R1-desi |
| AbacusSummit | data.desi.lbl.gov/public/cosmosim/AbacusSummit/ | Yes | 200+ simulation directories (base_c000_ph000 …) | R3 |
| SDSS DR17 / DR16Q | data.sdss.org/sas/ | Yes | specObj-dr17.fits 6.74 GB; DR16Q_v4.fits 1.72 GB | R1-desi |
| 2MRS | tdc-www.harvard.edu/2mrs/ (http) | Yes (https name mismatch) | 2mrs_v240.tgz 39.5 MB; readme terms incl. "do not redistribute these files" | R1-desi, R2 |
| 6dFGS DR3 | www-wfau.roe.ac.uk/6dFGS/ (http) | Yes | 6dFGSzDR3.txt.gz 5.47 MB | R1-desi |
| 2dFGRS | www.2dfgrs.net | Host answers, data paths 404/empty | – | R1-desi, R2 |
| GAMA DR4 | www.gama-survey.org/dr4/ | Yes (page) | – | R1-desi |
| Cosmicflows-4 (EDD) | edd.ifa.hawaii.edu | **No** (TLS chain incomplete; http timeout) | – | R1-desi, R3 |
| Cosmicflows-4, 2MRS, GCNS (VizieR/CDS) | tapvizier.cds.unistra.fr, cdsarc | **No** (connect timeout; FTP 404; CfA mirror not in DNS) | – | R1-irsa, R2 |
| Local Volume Database | GitHub apace7/local_volume_database | Yes | CC0-1.0; release v1.1.3 2026-12-02; comb_all.csv 877,909 B; columns listed | R1-loc, R3 |
| McConnachie 2012 site | astrosci.ca / uvic.ca | No (timeout / 403) | superseded by LVDB | R1-loc |
| UNGC / LVG database | sao.ru/lv/lvgdb | No (TLS chain) | – | R1-loc |
| Gaia DR3 (IRSA) | irsa.ipac.caltech.edu/TAP | Yes | parallax > 10 mas: 574,531; plus parallax/error > 10: 372,226; within 3 kpc with parallax/error > 10 in a 1/1000 random_index slice: 93,847 | R2, R3 |
| Gaia archive (ESA) | gea.esac.esa.int/tap-server | **No, today** (HTTP 429, anonymous queue full, in four runs over two hours; DR4 release week) | DR4 documentation pages live (data-release-4, dr4-known-issues …) | R1-gaia, R2, R4 |
| Planck PSZ2 | IRSA file + TAP | Yes | HFI_PCCS_SZ-union_R2.08.fits.gz 155,324 B; TAP tables com_pccs2_sz_* | R1-irsa |
| eRASS1 clusters, superclusters | erosita.mpe.mpg.de/dr1 | Yes | erass1cl_primary_v3.2.fits 48 MB; erass1cl_cosmology_v1.1.fits 1.1 MB; erass1sc.fits 132 KB; acknowledgement text | R1-loc, R3 |
| ACT DR5 / DR6 | lambda.gsfc.nasa.gov | DR5 yes (10.6 MB); DR6 path unknown | – | R1-loc, R2 |
| SPT | pole.uchicago.edu/public/data | Yes | Bocquet19 FITS 141 KB; SPT-3G deep joint 130 KB; SPT+Planck 6.6 MB; 1500d via box.com only | R1-loc, R2, R3 |
| redMaPPer | risa.stanford.edu | No (DNS) | – | R1-loc |
| HEASARC TAP | heasarc.gsfc.nasa.gov/xamin | Yes (VOTable only, BINARY serialisation; refuses CSV and JSON) | mcxc 1,743; abell 5,250; plancksz2 1,653; milliquas 1,021,800; hipnewcat 117,955; twomassrsc (2MRS) 44,599; zcat 58,738; tables actszclust, sptszgalcl exist | R1-hea, R2-hea, R3, R4 (decoded: evidence/R4-heasarc-decoded.txt) |
| Milliquas v8 | quasars.org | Yes | 1,021,800 objects; milliquas.fits.zip 42.0 MB | R1-loc, R2 |
| JPL SBDB | ssd-api.jpl.nasa.gov | Yes | H < 15 asteroids 85,045; numbered 895,910; TNOs 8,445; sample rows | R1-sol |
| JPL Horizons | ssd.jpl.nasa.gov/api | Yes | Voyager 1 vector at 173.0 AU | R1-sol |
| MPC | minorplanetcenter.net | No (timeout) | not needed | R1-sol |
| NASA Blue Marble | eoimages.gsfc.nasa.gov | No (timeout) | – | R1-sol |
| NASA Blue Marble on Wikimedia Commons | upload.wikimedia.org | Yes | 24,000×12,000 JPEG, 20,037,009 B, Public domain | R2, R3 |
| Manticore project | digitaltwin.fysik.su.se, cosmictwin.org, voids.cosmictwin.org | Pages yes; S3 key host (data-2-osu.iap.fr) timeout | clusters CSV 8.7 KB; posterior cluster catalogue h5 29 MB (1,210 associations) | R1-sol, R2, R3 |
| Uchuu | skiesanduniverses.org; uchuubigdata.cesga.es | page yes; data portal expired certificate | – | R1-sol, R3 |
| Zenodo | zenodo.org/api | Yes | SDSS-IV cosmic-web catalogue 6244866 (735 MB 2-D) | R1-sol, R3 |
| PyPI (camb for the fill) | pypi.org | Yes | camb 2.0.5 wheels | R1-sol |

Local computations [L] (scratchpad/universe/work/): cosmology table (cosmo.py → cosmo_out.txt), frame matrices (frames.py → frames_out.txt), DESI subsample statistics (desi_stats.py → desi_nr.txt, desi_stats.json, desi_footprint_nside64.fits), fill prototype (lpt_fill.py, slices.py, cic.py → evidence/*.png, evidence/cic-calibration.txt).

---

## 9. Pipeline

New scripts under `tools/` (Python 3, numpy/scipy/astropy/healpy/camb pinned in a `tools/requirements-universe.txt` with hashes; the existing scripts are dependency-free, these cannot reasonably be):

| Script | Inputs | Outputs | Schedule |
|---|---|---|---|
| `fetch_smallbodies.py` | JPL SBDB, Horizons | smallbodies.bin, spacecraft.json | monthly (existing cron), commit if changed |
| `build_stars.py` | IRSA Gaia DR3 (ESA archive when it answers), named-star list | stars_near_t*.upc, stars_named.json | manual dispatch |
| `build_milkyway.py` | none (parameters in the script, cited) | milkyway_model.upc | manual |
| `fetch_localvolume.py` | LVDB pinned release | localvolume.json | monthly check of the pinned tag; bump by PR |
| `build_web_real.py` | DESI (TAP or streamed FITS), SDSS, 6dFGS, 2MRS, Milliquas | web_real_t*.upc, nr table, completeness map | manual dispatch; new data releases only |
| `build_fill.py` | completeness map, n(r), seed | web_fill_t*.upc | after build_web_real when coverage changed |
| `build_clusters.py` | eRASS1, ACT, SPT, PSZ2, MCXC, Abell | clusters.json | manual |
| `build_meta.py` | all the above, curated JSON | meta.json, distance table, PROVENANCE entries | every publish |
| `make_earth_color.py` | Commons Blue Marble | earth_color_2k/4k.jpg | once |

Workflow: a new manually dispatched `universe-build.yml` (the monthly `data-refresh.yml` keeps only the small refreshes) on a standard runner with a 120-minute limit. Big intermediate downloads go to the runner's disk and are cached between steps with `actions/cache` keyed by the source sha256. Every step validates before anything is written: counts within expected ranges; known objects (M31 at 0.74–0.79 Mpc; Coma among clusters at z 0.022–0.024; Proxima within 1.30 ± 0.01 pc; Ceres a 2.76–2.77 AU); decoder round-trip (a Node check that `UPC1` files decode to exactly the pipeline's lattice values, as the existing DSW2 round trip does); real/fill separation (A4); the fill validations (3.4.8). The existing `keep-previous-snapshot.sh` pattern keeps the previous build when any step fails, and nothing is committed on failure. PROVENANCE.json gets one entry per file as today.

Service resilience: no layer depends on VizieR. Every primary source has a fallback or a Stage 2 placement: DESI TAP → DESI FITS streaming; Gaia ESA → IRSA; McConnachie → LVDB; 2MRS tarball ↔ HEASARC; Milliquas file ↔ HEASARC; PSZ2 IRSA ↔ HEASARC; CF4 → Stage 2; NASA eoimages → Commons; MPC → SBDB. HEASARC answers only in binary-serialised VOTable, so the builders parse with `astropy.io.votable` (handles BINARY/BINARY2), not with a text parser.

---

## 10. Staged delivery

**Stage 1 (v119; what honestly meets the owner's request):**
Earth with real imagery, real rotation and the real Moon; the Solar System live from the ephemeris with 93,500 real asteroids and TNOs, spacecraft, the measured heliopause crossings and a labelled schematic heliosphere and Oort cloud; 372,000 Gaia stars within 100 pc with named stars; the Milky Way particle model at true scale and orientation with real globular clusters; the Local Group and Local Volume from LVDB with measured distances; the full DESI DR1 (not a 3 M subsample) merged with SDSS, 6dFGS, 2MRS and Milliquas, CMB-frame, de-duplicated, fingers-of-God corrected, with environment tags so filaments read; clusters from eRASS1, ACT DR5, SPT, PSZ2, MCXC and Abell; curated record holders and named structures with statuses; the 2LPT simulated fill, masked by measured completeness and density-matched; the edge at its true distance; one distance and time table. Why this set: it covers every scale the owner listed with real data where real data exist, labels everything else, and has no dependency on a service that failed in the probe except Data Lab, which has a verified fallback.

**Stage 2 (v120–v121):** Cosmicflows-4 distances (when EDD or CDS is reachable); filament spines; DESIVAST and Manticore voids; Gaia disc sample (DR4 when public); ACT DR6 clusters; 2dFGRS and GAMA; constrained reconstruction of the Zone of Avoidance within 200 Mpc (if Manticore terms permit); Moon texture.

**Stage 3:** DESI DR2 (early 2027 per DESI papers) as a rebuild; nested-mode fill without blend shells; optional CMB texture.

## 11. Decisions needed from the owner

1. **Fill style and wording.** Recommend: fill drawn in desaturated blue-grey at lower brightness, legend term "Simulated (predicted by the standard model)", real-only switch prominent, simulated points not tappable as objects (tap gives one explanation card). Owner confirms wording.
2. **Fill extent beyond the deepest real data.** Recommend: fill to z ≈ 10 at a low constant display density, tapering to nothing at z = 20, with "before the first galaxies" between there and the afterglow. Alternative: stop the fill where real data stop (z ≈ 5), leaving the outer half of the radius empty.
3. **Edge visuals.** Recommend: two labelled spheres (afterglow at 45.2 billion ly, edge at 46.2 billion ly) and no CMB texture in v119.
4. **Constrained local fill (Manticore).** Recommend: ask the Manticore team for permission to redistribute a derived, downsampled halo field for the Zone of Avoidance in a free public app; adopt in Stage 2 only with written permission.
5. **Where the big files live.** Recommend for v119: in this repository under `universe/<build>/`, rebuilt only when inputs change (≈ 128 MB per rebuild, a few rebuilds a year). Alternative with no history growth: a separate repository published by GitHub Pages under the same `alexjcurry42.github.io` origin (same origin, so no CSP or CORS change), whose history the pipeline squashes on each build; needs the owner to create the repository and a deploy token.
6. **2MRS terms.** Its readme asks users not to redistribute the files. We would ship derived 3-D positions, not the files, with the required citation. Recommend: include them and send a courtesy note to the maintainer (L. Macri); if the owner prefers zero ambiguity, drop 2MRS and accept a thinner local web in the northern sky below z = 0.02 (SDSS and DESI miss the brightest nearby galaxies).
7. **Cosmology.** Recommend keeping Planck 2018 (H0 = 67.36) as today and stating the H0 tension in About; switching to H0 = 73 would shrink every distance by 8% and make the afterglow 41–42 billion ly.
8. **Gaia share-alike.** The star files are CC BY-SA 3.0 IGO derived data. Recommend accepting (the files are separate data files, credited, under that licence); confirm.
9. **Pipeline dependencies.** The new builders need numpy, scipy, astropy, healpy and camb (pinned, hash-checked). Recommend accepting for these manual-dispatch builders only; the existing monthly refresh stays dependency-free.

## 12. Risks and containment

| Risk | Containment |
|---|---|
| A viewer mistakes simulated points for real ones | separate files, header flag and per-point bit that must agree (A4); distinct style; real-only switch; tap card; validation that no fill lies where completeness ≥ 0.7 |
| Data Lab stays down (it failed on 3 Dec) | streamed-FITS fallback from the DESI server (verified reachable); keep the previous build on failure |
| Astronomy services fail mid-build (CDS already down) | no VizieR dependency; per-source fallbacks (section 9); previous build kept |
| Seam visible between real and fill | completeness-weighted fill, max step 30% graded over ≥ 1 pixel and shell; counts-in-cells calibration (3.3); equal f rule (A6) |
| Fill looks unrealistic (2LPT smooths knots) | α calibrated per shell; real data dominate where knots are resolved; constrained/N-body alternatives in Stage 2 |
| Phone memory | tiers by fraction; fill capped at f = 0.40; every file decodable alone, so the engine can stop at any tier |
| Repository growth | build id from input hash; commit only on change; old builds removed; separate-repo option (decision 5) |
| Record holders go stale | as-of date on every card; review on announcement; spectroscopic-only rule |
| Contested structures presented as fact | status field shown on every structure card; soft regions, not outlines |
| Fingers of God read as real filaments pointing at Earth | group compression with bit 5; text in the accuracy statement |
| Licence misunderstanding (2MRS, Gaia, Manticore, Milliquas) | per-file licence in meta.json, credits panel, owner decisions 4, 6, 8; nothing adopted whose terms forbid it |
| Wrong orientation of the Milky Way or frames | matrices from astropy in meta.json, unit-tested against the Galactic centre and pole directions |
| Distances model-dependent | one cosmology in one table; About states the H0 tension and the 46.2 vs 46.5 billion ly point |
| Unverified items (marked [U]) silently shipped | each [U] is either Stage 2 or has a pipeline validation that fails the build if the assumption is wrong |

---

## Appendix A. Constants and cosmology

Planck 2018 TT,TE,EE+lowE+lensing (Planck Collaboration VI 2020, A&A 641, A6, Table 2): H0 = 67.36 km/s/Mpc, Ω_m = 0.3153 (including one massive neutrino, Σm_ν = 0.06 eV), Ω_b h² = 0.02237, Ω_c h² = 0.1200, n_s = 0.9649, A_s = 2.0989 × 10⁻⁹ (ln 10¹⁰A_s = 3.044), τ = 0.0544, T_CMB = 2.7255 K, N_eff = 3.046, z* = 1089.92, σ8 = 0.8111. Flat. Same constants as today's `fetch_desi_web.py`, which omits radiation and neutrinos (negligible at z ≤ 3.5: 1.6 Mpc at z = 3.5; essential for the edge).

## Appendix B. Frame matrices (rows are the target axes expressed in ICRS) [L: work/frames_out.txt]

ICRS → Galactic:
```
[-0.0548756577126, -0.8734370519556, -0.4838350736167]
[ 0.4941094371927, -0.4448297212233,  0.7469821839867]
[-0.8676661375597, -0.1980763372730,  0.4559838136873]
```
ICRS → Supergalactic:
```
[ 0.3750155557030,  0.3413588718562,  0.8618801851683]
[-0.8983204377276, -0.0957271002489,  0.4287851600030]
[ 0.2288749093754, -0.9350456902649,  0.2707504994924]
```
ICRS → ecliptic (mean, J2000; obliquity 23.4392911°):
```
[1, 0, 0]
[0,  0.9174821299150, 0.3977769994440]
[0, -0.3977769994440, 0.9174821299150]
```
Directions: Galactic centre RA 266.4050°, Dec −28.9362°; north Galactic pole RA 192.8595°, Dec +27.1283°; north supergalactic pole RA 283.7541°, Dec +15.7089°; CMB dipole apex RA 167.942°, Dec −6.944°.

## Appendix C. The probe

`tools/probe-universe.mjs` and `.github/workflows/universe-probe.yml` on `claude/deep-sky-atlas-81s2ak` (commits 73334c5, 33a8e3d, bc28abf, 27529cf, 6d6d72f; nothing else was pushed). Read-only; inputs `only` (group list, validated `[a-z0-9,]`) and `timeout_ms` (validated 5,000–300,000) passed through `env`. Groups: datalab, heasarc, gaia, irsa, vizier, desi, surveys, local, clusters, quasars, solar, earth, sims, zenodo, followup, round3, round4. Re-run any group to refresh the evidence; logs land in the job output only.
