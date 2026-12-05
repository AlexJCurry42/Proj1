"""Earth's clouds for tiles1: the `clouds` channel (docs/universe/FORMATS.md section 6).

One number per texel, on the SAME cube-sphere tiling as `color` (bodytiles.render_face: the same area average,
faces, levels, tiles and 1 px borders), written as 8-bit GREY PNG tiles (data, not a picture):
  cover = V / 255, the cloud cover (opacity) of the texel: 0 clear, 1 opaque cloud.
Every level is the 2 x 2 box average of the one above. Not a measured optical depth (index.json says so).

ONE snapshot: the app draws these clouds where the source has them at its stated date and (flagged simulated)
lets them drift slowly about Earth's axis with the app clock; "Real data only" stops the drift.

SOURCE 1 (the one to pin): NASA GIBS (Global Imagery Browse Services, gibs.earthdata.nasa.gov; public, no key),
daily global mosaics of one UTC day in EPSG:4326 (plate carree, longitude -180..180, top row 90 N: the app's own
convention), fetched by WMS GetMap in GIBS_PIECE px squares (8192 x 4096 = 8 pieces a picture), sequentially, each
cached, never retried on 403/429/503. The pictures (CLOUDS: layer, companions, ice_layer; 6 of them, 48 requests):
  - MODIS Terra true colour of the day and of the previous day (the primary picture and its gap filler);
  - MODIS Terra bands 7-2-1 of the same two days (2.1, 0.86, 0.65 um: snow and ice cyan, clouds white);
  - the day's true colour from two satellites passing a few hours later (MODIS Aqua, VIIRS NOAA-20).
Those are pictures, not a cloud product: the cover is DERIVED (index.json `derived: true`, each rule in words), in
steps, each said in the notes and counted in index.json (percent of the sphere's area):
  1. COVER_RULE: bright, colourless pixels are cloud (every true-colour picture alike).
  2. ICE_RULE_SWIR (`ice_masked_percent`): ice and snow are dark at 2.1 um (cyan in 7-2-1), a water cloud is not;
     a place is ice where it looks icy on BOTH days (ice stays, low-sun ice clouds, also cyan, move). The day's Terra
     cover is multiplied by (1 - ice); over ice the true-colour-only satellites take Terra's value. Only inside the
     ICE ZONE (ICE_ZONE_RULE, `ice_zone_percent`): snow-white land on the Blue Marble colour map, and poleward of
     62-67 N and 55-60 S; elsewhere high ice clouds (cyan in 7-2-1 too) stay clouds.
  3. GLINT_RULE (`glint_zone_percent`, `combined_changed_percent`): Terra's picture, except where it is brighter
     than the others over about 3 degrees (a sun-glint band; moving clouds average out on that scale), where the
     per-place lower median of the three is taken (glint lies elsewhere in each picture; only over the sea and where
     the others see clear sea, so a deck that thins by afternoon stays). Terra's swath gaps: the lower of the others,
     matched to Terra's brightness round about and feathered in over 2 degrees. Poleward of 55-65 degrees
     the pictures' feathered mean (no straight edges where one picture's swath or time seam ends). A composite of
     three pictures of one day; clouds moved between them (said on the card).
  4. FILL_RULE (`filled_percent`): what no picture of the day saw is taken from the previous day's Terra picture.
  5. GAP_RULE (`interpolated_percent`, `nodata_percent`): what is still unseen (the north-pole cap, the polar night)
     is interpolated from the surrounding cover by a smooth pyramid fill (near a pole on a polar grid),
     full up to FILL_SOFT_DEG from seen places, fading to clear by FILL_MAX_DEG: no hard edge; not measured, said.
  - Pin: the LAYERs and the DATE (CLOUDS); the build prints the sha1 of each assembled raw mosaic (the decoded RGBA
    pixels) for the record. GIBS may reprocess: a sha1 that differs from CLOUDS["mosaic_sha1"] is a WARNING naming
    both, not a failure (index.json says so in `source.reprocessing`).
  - Licence and credit: NASA's data are open (no restrictions; credit requested); the wording is read by --probe
    from GIBS's own documentation pages (GIBS_DOCS). Until a person pins CLOUDS["license"] the body is unpublishable.
  - Size: the channel may not grow past CLOUDS_MAX_BYTES (the repository's data cap): over it the build smooths the
    cover a little (SMOOTH_STEPS, said in the accuracy text and `smoothed_px`), and stops if that does not fit.
SOURCE 2: a Commons cloud picture (white on black, grey value = opacity) if a probe ever finds one (COMMONS_CLOUDS,
the earlier path; probe run 47518983264 found none: "Cloud combined 2048.jpg" does not exist).

  python tools/universe/builders/bodyclouds.py --probe [--date 2025-06-21]     # GIBS + Commons (network)
  python tools/universe/builders/bodyclouds.py --trial --date 2025-09-22       # 2048 x 1024 trial, pictures in the log
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds   # colour + earthx + clouds (pinned)
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds --clouds-date 2025-06-21  # until pinned
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --clouds clouds.png   # offline grey
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --clouds day.png --clouds-truecolour
  python tools/universe/builders/bodyclouds.py --from-file clouds.png --tiles out/bodytiles   # add to built tiles
  python tools/universe/builders/bodyclouds.py --from-truecolour day.png [--previous prev.png] --tiles out/bodytiles
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import time
from pathlib import Path

import numpy as np

from tools.universe.builders import bodytiles as bt

CHANNEL = "clouds"
LICENSE_TO_VERIFY = "TO VERIFY ON A RUNNER (not yet read by a person)"

# ---- SOURCE 1: NASA GIBS, a true-colour daily mosaic (the cover derived from it by COVER_RULE)
GIBS_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
GIBS_CAPABILITIES = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0/WMTSCapabilities.xml"
# The true-colour layers to ask about, best first (Terra: equator crossing about 10:30 local solar time, descending;
# Aqua and Suomi NPP about 13:30, ascending). Names TO VERIFY by the probe's capabilities listing.
GIBS_LAYERS = ("MODIS_Terra_CorrectedReflectance_TrueColor", "VIIRS_SNPP_CorrectedReflectance_TrueColor",
               "MODIS_Aqua_CorrectedReflectance_TrueColor", "VIIRS_NOAA20_CorrectedReflectance_TrueColor")
# The day's other true-colour pictures, taken per place with Terra's by GLINT_RULE (a few hours after Terra; their
# glint lies elsewhere). Names TO VERIFY by the trial (a missing layer: WMS answers an XML error, not a PNG).
COMPANION_LAYERS = ("MODIS_Aqua_CorrectedReflectance_TrueColor", "VIIRS_NOAA20_CorrectedReflectance_TrueColor")
# MODIS Terra bands 7-2-1 (R = 2.1 um, G = 0.86 um, B = 0.65 um): snow and ice cyan, clouds white. TO VERIFY.
ICE_LAYER = "MODIS_Terra_CorrectedReflectance_Bands721"
# When each satellite passes (the card's words; nominal crossing times have drifted, so no clock time is said).
GIBS_PASS = {"MODIS_Terra_CorrectedReflectance_TrueColor": "in the morning",
             "MODIS_Aqua_CorrectedReflectance_TrueColor": "in the early afternoon",
             "VIIRS_SNPP_CorrectedReflectance_TrueColor": "in the early afternoon",
             "VIIRS_NOAA20_CorrectedReflectance_TrueColor": "in the early afternoon"}
# Local solar time of each layer's pictures (for the card's "about HH:MM local time"), TO VERIFY.
GIBS_LOCAL_TIME = {"MODIS_Terra_CorrectedReflectance_TrueColor": "10:30",
                   "VIIRS_SNPP_CorrectedReflectance_TrueColor": "13:30",
                   "MODIS_Aqua_CorrectedReflectance_TrueColor": "13:30",
                   "VIIRS_NOAA20_CorrectedReflectance_TrueColor": "13:30"}
# Cloud PRODUCTS (a measured cloud fraction would beat a derived one): the probe says which of these exist and lists
# every GIBS layer whose name holds "Cloud". None is used yet: they are coloured visualisations whose palette must be
# read before a value can be taken from a pixel (a later step, once a probe has shown one exists).
GIBS_CLOUD_LAYERS = ("MODIS_Terra_Cloud_Fraction_Day", "MODIS_Aqua_Cloud_Fraction_Day",
                     "MODIS_Terra_Cloud_Optical_Thickness", "MODIS_Terra_Cloud_Top_Pressure_Day",
                     "VIIRS_SNPP_Cloud_Fraction_Day")
# GIBS's own documentation pages, read by the probe for the acknowledgement wording and the data-use terms.
GIBS_DOCS = ("https://nasa-gibs.github.io/gibs-api-docs/",
             "https://nasa-gibs.github.io/gibs-api-docs/access-basics/",
             "https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api",
             "https://www.earthdata.nasa.gov/engage/open-data-services-software/data-information-policy")
GIBS_WIDTH = 8192          # the assembled mosaic: 8192 x 4096 (about 4.9 km a pixel at the equator): top level 3
GIBS_PIECE = 2048          # one WMS GetMap: 2048 x 2048 px = 90 x 90 degrees; 8 pieces, one at a time
GIBS_PAUSE_S = 1.0         # between two requests to GIBS
PROBE_DATE = "2025-06-21"  # the probe's default day (June solstice: the Antarctic polar night is no data, the
#                            Arctic is lit; seasonal snow at its least in the north). The pin is CLOUDS["date"].

CLOUDS: dict = {
    # Every None is TO VERIFY ON A RUNNER: until layer, date and licence are set the body is not publishable
    # (bodytiles.py --clouds --clouds-date D builds it for a look, with "pinned": false).
    # PINNED 5 Dec 2026 from runner reads: probe 47531315799 (the layer exists, GetMap answers, GIBS's
    # acknowledgement wording) and trial 47531627645 (the rule looked at on 2025-06-21: storms and decks read
    # as cloud, deserts and sea do not; the summer Arctic's sea ice reads as cloud). The date is the September
    # equinox: both poles lit, and near the Arctic's yearly sea-ice minimum.
    "layer": "MODIS_Terra_CorrectedReflectance_TrueColor",
    "date": "2025-09-22",
    # v164: the day's pictures of two later satellites (GLINT_RULE) and Terra's 7-2-1 picture (ICE_RULE_SWIR).
    "companions": COMPANION_LAYERS,
    "ice_layer": ICE_LAYER,
    "fill_from_previous_day": True,
    "mosaic_sha1": None,        # printed by the build (sha1 of the decoded RGBA mosaic): a change is a warning only
    # NASA's media usage guidelines (read on run 47514557317): NASA content "generally are not subject to
    # copyright in the United States"; GIBS asks for the acknowledgement in the credit text below.
    "license": "Not subject to copyright in the United States (NASA media usage guidelines); acknowledgement asked",
    "credit_id": "nasa_gibs_clouds",
    "credit": {
        "short": "NASA EOSDIS GIBS",
        # The second sentence is GIBS's own acknowledgement, as the probe read it (run 47531315799).
        "text": "Clouds: derived from MODIS Terra and Aqua and VIIRS NOAA-20 corrected-reflectance imagery (true "
                "colour; MODIS bands 7-2-1). We acknowledge the use "
                "of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's "
                "Earth Science Data and Information System (ESDIS).",
        "url": "https://gibs.earthdata.nasa.gov/",
    },
}

# Cloud cover from a true-colour pixel (8-bit sRGB as GIBS serves it): with V = mean(R, G, B) / 255 and
# S = (max - min) / max (0 for black), cover = ramp(V; 0.45 -> 0.80) x (1 - ramp(S; 0.15 -> 0.30)), where
# ramp(x; a -> b) is 0 below a, 1 above b, linear between. Bright and colourless is cloud; bright and coloured
# (deserts) and dark (sea, forest) is not. Numbers TO VERIFY on a trial picture (--trial).
RULE_V = (0.45, 0.80)
RULE_S = (0.15, 0.30)
COVER_RULE = ("derived from a true-colour daily mosaic: with V the mean of R, G and B over 255 and S = (max - min) / "
              "max of the pixel, cover = ramp(V from 0.45 to 0.80) x (1 - ramp(S from 0.15 to 0.30)): bright, "
              "colourless pixels are cloud; area-averaged like the colour")
NODATA_MAX = 3             # a pixel whose R, G and B are all <= this is no data (as a transparent one)
FILL_RULE = ("gaps (no data) in the day's mosaic are filled from the previous UTC day's mosaic where that day has "
             "data; what neither day saw (the polar night, gaps of both days) is left clear and counted")
FILL_RULE_SAME_DAY = ("what none of the day's pictures saw is taken from the previous UTC day's Terra picture (its own "
                      "7-2-1 picture for the ice) where that day saw it")
ICE_RULE = ("where the Blue Marble colour map is itself white (V >= 0.75 and S <= 0.12: the ice sheets of Antarctica "
            "and Greenland, high glaciers) snow cannot be told from cloud: the cover there is left clear and "
            "counted; seasonal snow and sea ice elsewhere are not masked and can read as cloud")
ICE_V, ICE_S = 0.75, 0.12

# Snow and ice from the 7-2-1 picture (8-bit as GIBS serves it; r = R / 255 is the 2.1 um band, b = B / 255 the
# 0.65 um band). Ice and snow are DARK at 2.1 um and bright in the visible; a water cloud is bright at 2.1 um. The
# trial of 5 Dec 2026 (JPEG samples of its Antarctic panel) read ice as pale to deep cyan, b - r from about 0.2 (the
# plateau at low sun, [163, 199, 229]) to 0.7 (sea ice, [27, 190, 212]); but low-sun ice-crystal clouds over the
# Southern Ocean and the Pacific are cyan too (b - r about 0.25). So: icy = ramp(b - r; ICE_DIFF) x ramp(b;
# ICE_BRIGHT) on each day's picture, and a place counts as ICE only if it is icy on BOTH days (the previous day's
# taken as the largest of 3 x 3 pixels, for drifting sea ice): ice stays, clouds move. TO VERIFY on the trial's
# sample table and its Antarctic picture.
ICE_DIFF = (0.10, 0.22)
ICE_BRIGHT = (0.40, 0.60)
# WHERE the ice test may act (trial 2 of 5 Dec 2026: high ice clouds, cirrus and storm tops, are cyan in 7-2-1 like
# snow, and big cloud systems sit in the same place two days running: with the test everywhere 30% of the sphere was
# "ice"). The ice zone: land the Blue Marble colour map shows snow-white (ICE_V, ICE_S; smoothed over about 0.7
# degrees), and poleward of a ramp in each hemisphere for sea ice and seasonal snow. The ramps are set for the
# September date from the trial's zonal table of two-day-icy pixels (TO VERIFY there): Antarctic sea ice reaches
# about 55-60 S in September, Arctic sea ice lies north of about 70 N. Outside the zone the test is off: ice clouds
# stay clouds. Inside it an ice cloud that stays two days is removed as surface ice (a known loss, said).
# Trial 4 (5 Dec 2026, v171's published tiles): with the 55-60 S ramp the Southern Ocean from about 62 to 77 S was
# clear at every longitude, a ring with a hard circular outer edge: over sea ice nearly every pixel is cyan in 7-2-1
# on both days (low-sun clouds too), so the zone's edge became the cloud's edge. The ramps are now wide (10 and 8
# degrees) and inside the zone cloud is kept where the evidence allows (CLOUD_OVER_ICE).
ICE_LAT_NORTH = (60.0, 68.0)     # zone 0 at 60 N rising to 1 at 68 N
ICE_LAT_SOUTH = (52.0, 62.0)     # zone 0 at 52 S rising to 1 at 62 S
ICE_LAT_V171 = ((62.0, 67.0), (55.0, 60.0))     # the published v171 channel's ramps (the trial's "before")
ICE_ZONE_RULE = ("the ice test acts only where surface ice can be: land the Blue Marble colour map shows snow-white "
                 "(V >= 0.75, S <= 0.12, smoothed over about 0.7 degrees), and poleward of a ramp from 60 to 68 N and "
                 "from 52 to 62 S (sea ice and seasonal snow in September); elsewhere ice clouds stay clouds; inside "
                 "the zone cloud is kept only where it moved and is bright at 2.1 um (cloud_over_ice_rule), the rest "
                 "is taken for ice, and the cover there is less certain")
# Cloud over ice. Ice does not move between the day's pictures (Terra 10:30, Aqua and NOAA-20 13:30) or from one
# day to the next; clouds do. Moved: the mean over about 1.5 degrees of |Terra's fine detail - another picture's|
# (fine detail: V minus its own mean over about 1.5 degrees, so sun-angle and sensor differences drop out), over
# the day's other pictures and Terra's day before, through MOVE_V; or of |r - r the day before| on the 7-2-1
# pictures (r: the 2.1 um band, bright for water cloud, dark for ice), through MOVE_R. Bright at 2.1 um: ramp(r;
# CLOUD_R) on the day's 7-2-1, which gives the kept cloud its own texture (not a blur). Inside the zone the ice taken
# off is ice x (1 - moved x bright). The trial's samples (5 Dec 2026): sea ice r 0.11-0.24 (27, 61 of 255), moving
# Southern Ocean cloud r 0.38-0.66 (96, 168); the low-sun plateau r 0.64-0.80 is not moving. All TO VERIFY on the
# trial's south-polar picture and its pixel table.
MOVE_V = (0.03, 0.08)
MOVE_R = (0.08, 0.20)
CLOUD_R = (0.30, 0.55)
MOVE_DEG = 1.5
CLOUD_OVER_ICE_RULE = ("inside the ice zone cloud is kept where it moved (Terra's fine detail differs from the "
                       "other pictures' and the day before's by 0.03 to 0.08 over about 1.5 degrees, or the 2.1 um "
                       "band changed from the day before by 0.08 to 0.20) and is bright at 2.1 um (r 0.30 to 0.55): "
                       "the ice taken off is ice x (1 - moved x bright); a cloud that neither moved nor is bright at "
                       "2.1 um cannot be told from ice and is left out")
ICE_RULE_SWIR = ("snow and ice told from cloud by MODIS Terra's bands 7-2-1 pictures of the day and the day before "
                 "(ice is dark at 2.1 um, a water cloud is not): with r and b a pixel's red (2.1 um) and blue (0.65 um) "
                 "over 255, icy = ramp(b - r from 0.10 to 0.22) x ramp(b from 0.40 to 0.60); ice = the lower of the "
                 "two days' icy (ice stays, clouds move; the day before's as its largest over 3 x 3 pixels); Terra's "
                 "cover is multiplied by (1 - ice), less the cloud kept over ice (cloud_over_ice_rule); over ice "
                 "the true-colour-only pictures take Terra's value; only inside the ice zone (ice_zone_rule)")
# Glint: Terra is compared with the other pictures over about 3 degrees; where it is brighter by GLINT_DIFF on that
# scale (a glint band is hundreds of km wide; moving clouds average out), the per-place lower median of all the
# pictures is taken instead of Terra's. Poleward of POLAR_LAT the pictures are averaged instead (no glint there; their
# swath edges and time seams fall in different places, and each picture's weight falls to 0 at its own no-data
# edge over FEATHER_DEG, so no straight edges).
GLINT_DIFF = (0.15, 0.30)
# A glint band lies on clear sea: where the others see cloud over the cell (their mean cover there above
# GLINT_CLEAR), or over land (the colour map's water zone), it is not glint. Trial 3 (5 Dec 2026): with the
# difference alone the "glint" zone was 12% of the sphere and took the Namibian stratocumulus deck, which thins
# between morning and afternoon but is seen by all three.
GLINT_CLEAR = (0.15, 0.35)
# Terra's swath gaps: the others' value c (the lower of two) matched to Terra's brightness round about as c ** gamma,
# gamma = ln(Terra's mean) / ln(their mean) over ~3 degree cells where both saw, outside glint (means within 0.02 to
# 0.98, gamma within GAMMA_RANGE), blended in over FEATHER_DEG from the gap's edge (v168 showed hard white wedges
# over southern Africa at those gaps). A power keeps 0 at 0 and 1 at 1: v171 ADDED the difference (up to BIAS_MAX),
# and where Terra read brighter round about (+0.30 near 6 E 20-31 S and 112-121 W) the clear sea in the gap became a
# featureless grey strip of 0.2-0.37 with straight edges. Now clear stays clear and the others' cloud keeps its
# texture.
BIAS_MAX = 0.3                   # v171's offset (the trial's "before" only)
GAMMA_RANGE = (0.4, 2.5)
POLAR_LAT = (55.0, 65.0)
FEATHER_DEG = 2.0
GLINT_RULE = ("Terra's picture, except where it is brighter than the day's other pictures over about 3 degrees by "
              "0.15 to 0.30 over the sea while they see clear sea there (their mean cover below 0.15 to 0.35): a "
              "sun-glint band (weight ramping 0 to 1), where it is replaced by the per-place lower median of all "
              "the pictures (glint lies in a different place in each, clouds mostly do not); in Terra's swath gaps "
              "the lower of the others, matched to Terra's brightness around the gap (raised to the power "
              "ln(Terra's mean) / ln(theirs) over about 3 degrees, 0.4 to 2.5, so clear stays clear and full "
              "cloud full) and blended in over 2 degrees from the gap's edge; poleward of 55 to 65 "
              "degrees (ramp) the mean of the pictures, each weighted down to 0 within 2 degrees of its own no-data "
              "edge; clouds moved between the pictures")
FILL_SOFT_DEG, FILL_MAX_DEG = 3.0, 6.0
POLE_FILL_DEG = 12.0
# In the ice zone (the polar night's edge on the Antarctic plateau, the no-data cap at the North Pole) an unseen
# place fades to clear within ICE_FADE_DEG of a seen one: trial 4's 3-6 degree fade there made a uniform grey veil
# (0.2-0.37) round 86 S out of the cover round about. Clear or measured: nothing made up over the ice.
ICE_FADE_DEG = 2.0
GAP_RULE = ("what no picture of the day or the previous day saw is interpolated from the surrounding cover (a "
            "smooth pyramid fill, within 12 degrees of a pole on a polar grid): in full up to 3 degrees from a seen "
            "place, fading to clear by 6 degrees (in the ice zone by 2 degrees); "
            "interpolated, not measured")
CHANGE = 0.1               # a step "changed" a pixel when its cover moved by more than this (the counts)
# The repository's data cap: the published v157 channel (8192 x 4096 source, levels 0..3) is 17,854,303 bytes; the new
# one may not be bigger than the cap. Over it, the build smooths the cover by SMOOTH_STEPS (box of 2k+1 source pixels,
# said in the notes) until it fits, and stops if none does.
CLOUDS_MAX_BYTES = 18_000_000
PUBLISHED_BYTES = 17_854_303
SMOOTH_STEPS = (0, 1, 2, 3)
# ---- SOURCE 2: a Commons cloud picture (white on black), the earlier path, if a probe ever finds one.
COMMONS_CLOUDS: dict = {
    "title": None,              # e.g. "File:....jpg"
    "sha1": None,               # Commons sha1 of that file, from the probe
    "commons_licence": None,    # the licence Commons states (checked again at build time)
    "max_source_bytes": 400_000_000,
    "date": None,               # YYYY-MM-DD, YYYY-MM or YYYY: TO VERIFY
    "license": None,
    "credit_id": "nasa_blue_marble_clouds",
    "credit": {
        "short": "NASA Blue Marble clouds",
        "text": "Clouds: NASA Earth Observatory / NASA Goddard Space Flight Center, Blue Marble cloud mosaic "
                "(MODIS), via Wikimedia Commons.",
        "url": None,
    },
    "accuracy": "Clouds of one moment as the source dates it, not live; their opacity is the picture's brightness, "
                "not a measured optical depth.",
}

CANDIDATES = {
    # Commons guesses, for the probe to confirm or deny; the searches find the real ones. "Cloud combined 2048.jpg"
    # was asked in run 47518983264 and does not exist.
    "titles": ["File:Cloud combined 8192.jpg", "File:Blue Marble clouds.jpg", "File:Earth clouds.jpg",
               "File:Clouds 8192.jpg", "File:Earth clouds 2048.jpg", "File:Fair weather clouds 8192.jpg"],
    "searches": ["Blue Marble clouds", "cloud combined 8192", "Blue Marble cloud mosaic",
                 "Earth cloud cover equirectangular", "NASA global clouds map MODIS", "Earth clouds texture map",
                 "global cloud cover map MODIS equirectangular", "cloud fraction world map MODIS",
                 "Worldview MODIS Terra true color global mosaic"],
}

# A snapshot date the app can read (js/universe/layers/bodies.js snapshotTimeMs): YYYY, YYYY-MM or YYYY-MM-DD.
DATE_RE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def pinned(entry: dict) -> bool:
    """A Commons entry: title and sha1. The GIBS entry: layer and date."""
    if "layer" in entry:
        return bool(entry.get("layer") and entry.get("date"))
    return bool(entry.get("title") and entry.get("sha1"))


# ---------------------------------------------------------------- polite HTTP (GIBS, SDO, any host)
#
# One request at a time. 403 (forbidden), 429 (too many requests) and 503 (unavailable) are a server saying no:
# never retried; a probe stops asking that host, a build stops and names the status and any Retry-After.
# Other failures (timeouts, 500, 502, 504) are retried with a growing pause.

REFUSING = (403, 429, 503)


class Refused(RuntimeError):
    """A server answered 403, 429 or 503: respected, not retried."""


def _urlopen(url: str, timeout: float, max_bytes: int) -> tuple[int, dict, bytes]:
    import urllib.error  # noqa: PLC0415
    import urllib.request  # noqa: PLC0415
    from tools.universe.builders.nearby import net  # noqa: PLC0415
    req = urllib.request.Request(url, headers={"User-Agent": net.USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(max_bytes + 1)
            return r.status, {k.lower(): v for k, v in r.headers.items()}, body
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read(2000)


def ask(url: str, *, timeout: float = 120.0, max_bytes: int = 120_000_000, opener=None) -> dict:
    """One GET, never retried: {"status", "type", "bytes", "body", "retry_after", "error"} (status None when the
    host did not answer). For probes."""
    opener = opener or _urlopen
    try:
        status, headers, body = opener(url, timeout, max_bytes)
    except Exception as err:  # noqa: BLE001  (a probe reports what happened)
        return {"status": None, "type": None, "bytes": 0, "body": b"", "retry_after": None,
                "error": f"{type(err).__name__}: {str(err)[:200]}"}
    too_big = len(body) > max_bytes
    return {"status": status, "type": headers.get("content-type"), "bytes": len(body), "body": body[:max_bytes],
            "retry_after": headers.get("retry-after"), "error": f"over {max_bytes:,} bytes" if too_big else None}


def fetch_polite(url: str, *, timeout: float = 300.0, max_bytes: int = 120_000_000, retries: int = 3,
                 pause: float = 10.0, opener=None, sleep=time.sleep) -> tuple[bytes, str | None]:
    """GET with retries for passing failures; (body, content type). Raises Refused on 403/429/503 at once."""
    last = "no attempt"
    for attempt in range(1, retries + 1):
        a = ask(url, timeout=timeout, max_bytes=max_bytes, opener=opener)
        if a["status"] in REFUSING:
            raise Refused(f"{url}: HTTP {a['status']}" + (f" (Retry-After {a['retry_after']})" if a["retry_after"] else "")
                          + ": the server said no; not asked again in this run")
        if a["status"] == 200 and not a["error"]:
            return a["body"], a["type"]
        last = a["error"] or f"HTTP {a['status']}: {a['body'][:200].decode('utf-8', 'replace')}"
        if a["error"] and a["error"].startswith("over "):
            break
        if attempt < retries:
            sleep(pause * attempt)
    raise RuntimeError(f"{url}: failed after {retries} attempt(s); last: {last}")


def say(log, label: str, url: str, a: dict) -> None:
    """One probe line: what answered."""
    if a["status"] is None:
        log(f"  [no answer] {label}: {a['error']}\n         {url}")
        return
    log(f"  [HTTP {a['status']}] {label}: {a['bytes']:,} bytes, {a['type']}"
        + (f", Retry-After {a['retry_after']}" if a["retry_after"] else "") + (f", {a['error']}" if a["error"] else "")
        + f"\n         {url}")


def doc_lines(html: bytes, words=("acknowledg", "citation", "cite", "credit", "courtesy", "licen", "copyright",
                                   "restriction", "use policy", "attribut"), limit: int = 10) -> list[str]:
    """The sentences of a documentation page that hold any of `words` (plain text, at most `limit`)."""
    text = html.decode("utf-8", "replace")
    text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'"))
    out = []
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if any(w in sentence.lower() for w in words) and 20 < len(sentence) < 600 and sentence.strip() not in out:
            out.append(sentence.strip())
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------- GIBS: the mosaic

def wms_url(layer: str, date: str, bbox: tuple[float, float, float, float], width: int, height: int) -> str:
    """A GIBS WMS 1.3.0 GetMap in EPSG:4326 (axis order latitude, longitude) for bbox (lon0, lat0, lon1, lat1):
    a PNG with no data transparent."""
    import urllib.parse  # noqa: PLC0415
    lon0, lat0, lon1, lat1 = bbox
    q = {"SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.3.0", "LAYERS": layer, "STYLES": "",
         "CRS": "EPSG:4326", "BBOX": f"{lat0:g},{lon0:g},{lat1:g},{lon1:g}", "WIDTH": str(width),
         "HEIGHT": str(height), "FORMAT": "image/png", "TRANSPARENT": "TRUE", "TIME": date}
    return f"{GIBS_WMS}?{urllib.parse.urlencode(q)}"


def pieces(width: int, piece: int) -> list[tuple[int, int, tuple[float, float, float, float]]]:
    """(row, col, bbox) of the GetMap squares of a width x width/2 mosaic, top row first (90 N), west first."""
    height = width // 2
    if width % piece or height % piece:
        raise ValueError(f"{width} x {height} is not a whole number of {piece} px pieces")
    deg = 360.0 * piece / width
    return [(j, i, (-180 + i * deg, 90 - (j + 1) * deg, -180 + (i + 1) * deg, 90 - j * deg))
            for j in range(height // piece) for i in range(width // piece)]


def decode_rgba(data: bytes) -> np.ndarray:
    """uint8 (H, W, 4) of a PNG or JPEG; alpha 0 = no data: transparent, or pure black (R, G, B <= NODATA_MAX, with
    or without an alpha channel: a lit true-colour pixel is never that dark, and GIBS may fill gaps either way)."""
    from PIL import Image  # noqa: PLC0415
    Image.MAX_IMAGE_PIXELS = 400_000_000
    with Image.open(io.BytesIO(data)) as im:
        arr = np.asarray(im.convert("RGBA")).copy()
    arr[..., 3] = np.where((arr[..., 3] == 0) | (arr[..., :3].max(-1) <= NODATA_MAX), 0, 255)
    return arr


def mosaic_sha1(rgba: np.ndarray) -> str:
    """The record of a mosaic: sha1 of its shape line and its decoded RGBA pixels (row by row), not of any file."""
    h = hashlib.sha1(f"{rgba.shape[1]}x{rgba.shape[0]}x{rgba.shape[2]}\n".encode())
    h.update(np.ascontiguousarray(rgba).tobytes())
    return h.hexdigest()


def fetch_mosaic(layer: str, date: str, *, width: int = GIBS_WIDTH, piece: int = GIBS_PIECE, log=print,
                 opener=None, sleep=time.sleep, cache: Path | None = None) -> np.ndarray:
    """The day's global mosaic, uint8 (width/2, width, 4), from GIBS WMS in pieces: one request at a time, a pause
    between, each piece cached on disk (a re-run asks nothing twice). Refused (403/429/503): stops, said."""
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    cache = cache or adapter.cache_dir()
    out = np.zeros((width // 2, width, 4), np.uint8)
    for n, (j, i, bbox) in enumerate(pieces(width, piece)):
        url = wms_url(layer, date, bbox, piece, piece)
        asked = []

        def produce(u=url, asked=asked):
            asked.append(True)
            body, ctype = fetch_polite(u, timeout=300.0, max_bytes=80_000_000, opener=opener, sleep=sleep)
            if not body.startswith(b"\x89PNG"):
                raise RuntimeError(f"{u}: not a PNG ({ctype}): {body[:300].decode('utf-8', 'replace')}")
            return body

        data, _ = net.cached(cache, f"gibs:{url}", ".png", produce)
        arr = decode_rgba(data)
        if arr.shape[:2] != (piece, piece):
            raise RuntimeError(f"{url}: {arr.shape[1]} x {arr.shape[0]}, not {piece} x {piece}")
        out[j * piece:(j + 1) * piece, i * piece:(i + 1) * piece] = arr
        log(f"  {layer} {date} piece {n + 1}: lon {bbox[0]:g}..{bbox[2]:g}, lat {bbox[1]:g}..{bbox[3]:g}: "
            f"{len(data):,} bytes{'' if asked else ' (cached)'}, no data {100 * (arr[..., 3] == 0).mean():.1f}%")
        if asked:
            sleep(GIBS_PAUSE_S)
    return out


def previous_day(date: str) -> str:
    import datetime  # noqa: PLC0415
    return (datetime.date.fromisoformat(date) - datetime.timedelta(days=1)).isoformat()


# ---------------------------------------------------------------- deriving the cover (COVER_RULE, FILL_RULE, ICE_RULE)

def _ramp(x, a: float, b: float):
    return np.clip((x - a) / (b - a), 0.0, 1.0)


def _value_saturation(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    c = rgb.astype(np.float32)
    hi, lo = c.max(-1), c.min(-1)
    return c.mean(-1) / 255.0, np.where(hi > 0, (hi - lo) / np.maximum(hi, 1e-6), 0.0)


def cover_from_truecolour(rgba: np.ndarray) -> np.ndarray:
    """float32 (H, W) cloud cover by COVER_RULE (no-data pixels are not looked at here: see derive_cover)."""
    out = np.empty(rgba.shape[:2], np.float32)
    for r0 in range(0, rgba.shape[0], 512):
        v, s = _value_saturation(rgba[r0:r0 + 512, :, :3])
        out[r0:r0 + 512] = _ramp(v, *RULE_V) * (1.0 - _ramp(s, *RULE_S))
    return out


def nodata(rgba: np.ndarray) -> np.ndarray:
    """bool (H, W): no data (transparent; decode_rgba made pure black transparent in files without alpha)."""
    return rgba[..., 3] == 0


def ice_mask(colour: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """bool (H, W) at `shape`: where the colour map (H0, W0, 3) uint8 is white by ICE_RULE (nearest pixel)."""
    h, w = shape
    rows = np.minimum(((np.arange(h) + 0.5) * colour.shape[0] / h).astype(int), colour.shape[0] - 1)
    cols = np.minimum(((np.arange(w) + 0.5) * colour.shape[1] / w).astype(int), colour.shape[1] - 1)
    out = np.empty((h, w), bool)
    for r0 in range(0, h, 512):
        v, s = _value_saturation(colour[rows[r0:r0 + 512]][:, cols, :3])
        out[r0:r0 + 512] = (v >= ICE_V) & (s <= ICE_S)
    return out


def _row_weights(h: int) -> np.ndarray:
    return np.cos(np.radians(90 - (np.arange(h) + 0.5) / h * 180))


def area_percent(mask: np.ndarray) -> float:
    """The share of the sphere's area (percent) where an equirectangular bool (H, W) mask is set."""
    w = _row_weights(mask.shape[0])
    return float(100 * (mask.mean(1) * w).sum() / w.sum())


def derive_cover(day: np.ndarray, previous: np.ndarray | None = None, colour: np.ndarray | None = None
                 ) -> tuple[np.ndarray, dict]:
    """(cover float32 (H, W, 1), what was done) from the day's true-colour mosaic (H, W, 4), the previous day's
    (same size) for FILL_RULE, and the colour map for ICE_RULE. Percentages are of the sphere's area."""
    cover = cover_from_truecolour(day)
    gap = nodata(day)
    filled = np.zeros_like(gap)
    if previous is not None:
        if previous.shape != day.shape:
            raise ValueError(f"the previous day's mosaic is {previous.shape}, the day's {day.shape}")
        filled = gap & ~nodata(previous)
        cover[filled] = cover_from_truecolour(previous)[filled]
        gap = gap & ~filled
    ice = ice_mask(colour, gap.shape) if colour is not None else np.zeros_like(gap)
    cover[gap | ice] = 0.0
    seen = ~(gap | ice)
    w = _row_weights(gap.shape[0])[:, None]
    info = {"nodata_percent": round(area_percent(gap), 2), "filled_percent": round(area_percent(filled), 2),
            "ice_masked_percent": round(area_percent(ice & ~gap), 2),
            "cover_where_seen": round(float((cover * w * seen).sum() / max(float((w * seen).sum()), 1e-9)), 4)}
    return cover[:, :, None], info


# ---------------------------------------------------------------- the cleaner cover (v164): ICE, GLINT, FILL, GAP

def icy(rgba721: np.ndarray) -> np.ndarray:
    """float32 (H, W) 0..1: how icy one 7-2-1 pixel looks (ICE_DIFF, ICE_BRIGHT); 0 where no data."""
    out = np.zeros(rgba721.shape[:2], np.float32)
    for r0 in range(0, rgba721.shape[0], 512):
        c = rgba721[r0:r0 + 512].astype(np.float32) / 255.0
        r, b = c[..., 0], c[..., 2]
        out[r0:r0 + 512] = _ramp(b - r, *ICE_DIFF) * _ramp(b, *ICE_BRIGHT) * (rgba721[r0:r0 + 512, :, 3] > 0)
    return out


def _max3(a: np.ndarray) -> np.ndarray:
    """The largest of each pixel's 3 x 3 neighbours (longitude wraps)."""
    v = a.copy()
    v[1:] = np.maximum(v[1:], a[:-1])
    v[:-1] = np.maximum(v[:-1], a[1:])
    return np.maximum(v, np.maximum(np.roll(v, 1, 1), np.roll(v, -1, 1)))


def ice_score(swir: np.ndarray, swir_previous: np.ndarray | None = None) -> np.ndarray:
    """float32 (H, W) 0..1: ICE_RULE_SWIR: the lower of the day's icy and the previous day's (its 3 x 3 largest);
    where the previous day did not see, the day's alone; where the day did not see, the previous day's."""
    day = icy(swir)
    if swir_previous is None:
        return day
    prev = _max3(icy(swir_previous))
    seen_day, seen_prev = ~nodata(swir), ~nodata(swir_previous)
    return np.where(seen_day & seen_prev, np.minimum(day, prev), np.where(seen_day, day, prev)).astype(np.float32)


def ice_zone(shape: tuple[int, int], colour: np.ndarray | None = None, ramps: tuple | None = None) -> np.ndarray:
    """float32 (H, W) 0..1: where surface ice can be (ICE_ZONE_RULE): the larger of the polar ramps ((north, south),
    default ICE_LAT_NORTH and ICE_LAT_SOUTH) and, given the colour map, its snow-white land (ice_mask) smoothed over
    about 0.7 degrees."""
    h, w = shape
    north, south = ramps or (ICE_LAT_NORTH, ICE_LAT_SOUTH)
    lat = (90 - (np.arange(h) + 0.5) / h * 180)[:, None]
    zone = np.maximum(_ramp(lat, *north), _ramp(-lat, *south)).astype(np.float32)
    zone = np.broadcast_to(zone, shape).copy()
    if colour is not None:
        land = ice_mask(colour, shape)
        zone = np.maximum(zone, blur_masked(land.astype(np.float32), np.ones(shape, bool), deg=0.7))
    return zone


def lower_median(values: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """(per pixel the lower median of the finite values: the middle of three, the lower of two, the one of one,
    NaN of none; how many were finite). values: float32 (H, W) arrays, NaN = not seen."""
    out = np.empty(values[0].shape, np.float32)
    count = np.empty(values[0].shape, np.int8)
    for r0 in range(0, out.shape[0], 512):
        stack = np.stack([v[r0:r0 + 512] for v in values])
        n = np.isfinite(stack).sum(0)
        srt = np.sort(stack, axis=0)                      # NaN sorts last
        pick = np.take_along_axis(srt, (np.maximum(n - 1, 0) // 2)[None], 0)[0]
        out[r0:r0 + 512] = np.where(n > 0, pick, np.nan)
        count[r0:r0 + 512] = n
    return out, count


def _halvable(a: np.ndarray) -> bool:
    return a.shape[0] > 1 and a.shape[0] % 2 == 0 and a.shape[1] % 2 == 0


def _half(a: np.ndarray) -> np.ndarray:
    """The 2 x 2 mean of a field of even height and width (so each level covers the same area)."""
    return 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])


def _grow(a: np.ndarray, shape: tuple[int, int], wrap: bool = True) -> np.ndarray:
    """A coarse field resampled bilinearly to `shape` (equirectangular: longitude wraps, latitude clamps; a plane,
    wrap=False: both clamp)."""
    hc, wc = a.shape
    h, w = shape
    y = (np.arange(h) + 0.5) * hc / h - 0.5
    x = (np.arange(w) + 0.5) * wc / w - 0.5
    y0 = np.floor(y).astype(int)
    fy = (y - y0).astype(np.float32)[:, None]
    y1, y0 = np.clip(y0 + 1, 0, hc - 1), np.clip(y0, 0, hc - 1)
    x0 = np.floor(x).astype(int)
    fx = (x - x0).astype(np.float32)
    if wrap:
        x1, x0 = (x0 + 1) % wc, x0 % wc
    else:
        x1, x0 = np.clip(x0 + 1, 0, wc - 1), np.clip(x0, 0, wc - 1)
    out = np.empty(shape, np.float32)
    for r0 in range(0, h, 512):
        sl = slice(r0, r0 + 512)
        top, bot = a[y0[sl]], a[y1[sl]]
        out[sl] = ((top[:, x0] * (1 - fx) + top[:, x1] * fx) * (1 - fy[sl])
                   + (bot[:, x0] * (1 - fx) + bot[:, x1] * fx) * fy[sl])
    return out


def pyramid_fill(field: np.ndarray, gap: np.ndarray, wrap: bool = True) -> np.ndarray:
    """float32 (H, W): `field` where not gap, and in the gaps a smooth interpolation of the surrounding values (a
    push-pull pyramid: each coarser level the mean of the seen values, read back bilinearly into the unseen part; a
    block's own mean is trusted in full once a quarter of it is seen, so far places do not bleed in)."""
    seen = (~gap).astype(np.float32)
    cs, ws = [np.where(gap, 0.0, field).astype(np.float32)], [seen]
    while _halvable(cs[-1]):
        cs.append(_half(cs[-1]))
        ws.append(_half(ws[-1]))
    mean = float(cs[-1].sum() / max(float(ws[-1].sum()), 1e-12))        # the top: a block nothing saw takes the mean
    f = np.where(ws[-1] > 0, cs[-1] / np.maximum(ws[-1], 1e-12), mean).astype(np.float32)
    for k in range(len(cs) - 2, -1, -1):
        a = np.clip(4.0 * ws[k], 0.0, 1.0)
        f = a * (cs[k] / np.maximum(ws[k], 1e-12)) + (1.0 - a) * _grow(f, cs[k].shape, wrap)
    return np.where(gap, f, field).astype(np.float32)


def _polar_xy(lat: np.ndarray, lon: np.ndarray, sign: int, radius: float) -> tuple[np.ndarray, np.ndarray]:
    """(x, y) in -1..1 of view_grid's polar view of (lat, lon) (its inverse)."""
    r = (90.0 - sign * lat) / radius
    x = r * np.sin(np.radians(lon))
    y = r * np.cos(np.radians(lon)) * (1 if sign > 0 else -1)
    return x, y


def polar_fill(cover: np.ndarray, gap: np.ndarray, n: int = 256) -> np.ndarray:
    """float32 (H, W): `cover` with the gaps within POLE_FILL_DEG of each pole filled on a polar (azimuthal) grid of
    n x n, where a fill is the same in every direction (no pinwheel, no disc), blended into the map's own fill
    (pyramid_fill) between 0.6 and 0.9 of that radius. Elsewhere `cover` unchanged."""
    h, w = gap.shape
    out = cover.astype(np.float32).copy()
    lat_rows = 90 - (np.arange(h) + 0.5) / h * 180
    for sign in (1, -1):
        rows = np.where(sign * lat_rows > 90 - POLE_FILL_DEG)[0]
        if not gap[rows].any():
            continue
        glat, glon = view_grid(("pole", "pole", sign, POLE_FILL_DEG), n)
        filled = pyramid_fill(sample(cover, glat, glon), sample(gap, glat, glon), wrap=False)
        lon = (np.arange(w) + 0.5) / w * 360 - 180
        la, lo = np.meshgrid(lat_rows[rows], lon, indexing="ij")
        x, y = _polar_xy(la, lo, sign, POLE_FILL_DEG)
        u, v = (x + 1) / 2 * n - 0.5, (y + 1) / 2 * n - 0.5
        u0 = np.clip(np.floor(u).astype(int), 0, n - 2)
        v0 = np.clip(np.floor(v).astype(int), 0, n - 2)
        fu, fv = np.clip(u - u0, 0, 1), np.clip(v - v0, 0, 1)
        val = ((filled[v0, u0] * (1 - fu) + filled[v0, u0 + 1] * fu) * (1 - fv)
               + (filled[v0 + 1, u0] * (1 - fu) + filled[v0 + 1, u0 + 1] * fu) * fv)
        t = 1.0 - _ramp(90.0 - sign * la, 0.6 * POLE_FILL_DEG, 0.9 * POLE_FILL_DEG)
        g = gap[rows]
        out[rows] = np.where(g, t * val + (1 - t) * out[rows], out[rows])
    return out


def distance_deg(src: np.ndarray) -> np.ndarray:
    """float32 (H, W): about how far (degrees of the map) each pixel is from the nearest pixel of `src` (bool),
    on a grid of about 1 degree read back bilinearly; at most FILL_MAX_DEG + one cell; 0 on `src`'s cells."""
    h = src.shape[0]
    s = src.astype(np.float32)
    for _ in range(max(0, int(np.floor(np.log2(h / 180))))):
        if not _halvable(s):
            break
        s = _half(s)
    cur = s > 0
    step = 180.0 / cur.shape[0]
    n = int(np.ceil(FILL_MAX_DEG / step)) + 1
    dist = np.where(cur, 0.0, n + 1.0).astype(np.float32)
    for i in range(1, n + 1):
        grown = cur.copy()
        grown[1:] |= cur[:-1]
        grown[:-1] |= cur[1:]
        grown |= np.roll(grown, 1, 1) | np.roll(grown, -1, 1)
        dist[grown & ~cur] = i
        cur = grown
    return _grow(dist * step, src.shape)


def gap_fade(gap: np.ndarray) -> np.ndarray:
    """float32 (H, W): 1 within FILL_SOFT_DEG of a seen place, falling smoothly to 0 at FILL_MAX_DEG."""
    return (1.0 - _ramp(distance_deg(~gap), FILL_SOFT_DEG, FILL_MAX_DEG)).astype(np.float32)


def feather(unseen: np.ndarray) -> np.ndarray:
    """float32 (H, W): a picture's weight, 0 at its own no-data edge rising to 1 FEATHER_DEG inside (1 everywhere
    if it saw everything)."""
    if not unseen.any():
        return np.ones(unseen.shape, np.float32)
    return _ramp(distance_deg(unseen), 0.0, FEATHER_DEG).astype(np.float32)


def blur_masked(field: np.ndarray, valid: np.ndarray, deg: float = 3.0) -> np.ndarray:
    """float32 (H, W): the mean of `field` over `valid` in cells of about `deg` degrees, read back bilinearly (0
    where a cell saw nothing)."""
    c, w = np.where(valid, field, 0.0).astype(np.float32), valid.astype(np.float32)
    for _ in range(max(0, int(round(np.log2(field.shape[0] / (180.0 / deg)))))):
        if not _halvable(c):
            break
        c, w = _half(c), _half(w)
    return _grow(np.where(w > 0, c / np.maximum(w, 1e-12), 0.0).astype(np.float32), field.shape)


def smooth_fill(field: np.ndarray, valid: np.ndarray, deg: float = 3.0) -> np.ndarray:
    """float32 (H, W): the mean of `field` over `valid` in cells of about `deg` degrees, cells that saw nothing
    filled from round about (pyramid_fill on the cell grid), read back bilinearly: a smooth field everywhere."""
    c, w = np.where(valid, field, 0.0).astype(np.float32), valid.astype(np.float32)
    for _ in range(max(0, int(round(np.log2(field.shape[0] / (180.0 / deg)))))):
        if not _halvable(c):
            break
        c, w = _half(c), _half(w)
    if not (w > 0).any():
        return np.zeros(field.shape, np.float32)
    cells = pyramid_fill(np.where(w > 0, c / np.maximum(w, 1e-12), 0.0).astype(np.float32), w <= 0)
    return _grow(cells, field.shape)


def water_zone(shape: tuple[int, int], colour: np.ndarray) -> np.ndarray:
    """float32 (H, W) 0..1: the sea and lakes of the colour map (blue above red, darker than V 0.4), smoothed over
    about 0.7 degrees (where sun glint can be)."""
    h, w = shape
    rows = np.minimum(((np.arange(h) + 0.5) * colour.shape[0] / h).astype(int), colour.shape[0] - 1)
    cols = np.minimum(((np.arange(w) + 0.5) * colour.shape[1] / w).astype(int), colour.shape[1] - 1)
    out = np.empty((h, w), np.float32)
    for r0 in range(0, h, 512):
        c = colour[rows[r0:r0 + 512]][:, cols, :3].astype(np.float32)
        out[r0:r0 + 512] = (c[..., 2] > c[..., 0] + 8) & (c.mean(-1) < 0.4 * 255)
    return blur_masked(out, np.ones(shape, bool), deg=0.7)


def brightness(rgba: np.ndarray) -> np.ndarray:
    """float32 (H, W): V = mean(R, G, B) / 255; NaN where no data."""
    out = np.empty(rgba.shape[:2], np.float32)
    for r0 in range(0, rgba.shape[0], 512):
        out[r0:r0 + 512] = rgba[r0:r0 + 512, :, :3].astype(np.float32).mean(-1) / 255.0
    out[nodata(rgba)] = np.nan
    return out


def fine_detail(v: np.ndarray, deg: float = MOVE_DEG) -> np.ndarray:
    """float32 (H, W): a field minus its own mean over about `deg` degrees (NaN stays NaN): the detail that moves
    with a cloud, without the slow changes of sun angle and sensor."""
    seen = np.isfinite(v)
    return np.where(seen, v - blur_masked(np.nan_to_num(v), seen, deg), np.nan).astype(np.float32)


def moved(day: np.ndarray, others: list, swir: np.ndarray | None = None, swir_previous: np.ndarray | None = None
          ) -> np.ndarray:
    """float32 (H, W) 0..1: how surely something moved here (CLOUD_OVER_ICE_RULE): Terra's fine detail against each
    other true-colour picture (the day's others, Terra's day before), their mean absolute difference over about
    MOVE_DEG through MOVE_V; and the 7-2-1 r of the day against the day before through MOVE_R; the larger."""
    t = fine_detail(brightness(day))
    total = np.zeros(t.shape, np.float32)
    n = np.zeros(t.shape, np.float32)
    for o in others:
        if o is None:
            continue
        d = np.abs(t - fine_detail(brightness(o)))
        both = np.isfinite(d)
        total += np.where(both, blur_masked(np.nan_to_num(d), both, MOVE_DEG), 0.0)
        n += blur_masked(both.astype(np.float32), np.ones(both.shape, bool), MOVE_DEG) > 0.25
        del d, both
    out = _ramp(np.where(n > 0, total / np.maximum(n, 1), 0.0), *MOVE_V).astype(np.float32)
    del t, total, n
    if swir is not None and swir_previous is not None:
        r_day = np.where(nodata(swir), np.nan, swir[..., 0].astype(np.float32) / 255.0)
        r_prev = np.where(nodata(swir_previous), np.nan, swir_previous[..., 0].astype(np.float32) / 255.0)
        d = np.abs(r_day - r_prev)
        both = np.isfinite(d)
        out = np.maximum(out, _ramp(blur_masked(np.nan_to_num(d), both, MOVE_DEG), *MOVE_R) * (
            blur_masked(both.astype(np.float32), np.ones(both.shape, bool), MOVE_DEG) > 0.25))
    return out.astype(np.float32)


def bright_at_2um(swir: np.ndarray) -> np.ndarray:
    """float32 (H, W) 0..1: ramp(r; CLOUD_R) on a 7-2-1 picture (r: the 2.1 um band over 255); 0 where no data."""
    out = _ramp(swir[..., 0].astype(np.float32) / 255.0, *CLOUD_R).astype(np.float32)
    out[nodata(swir)] = 0.0
    return out


def box_smooth(cover: np.ndarray, k: int) -> np.ndarray:
    """The mean over (2k + 1) x (2k + 1) pixels (longitude wraps, latitude clamps); k = 0: unchanged."""
    if k <= 0:
        return cover
    a = cover.astype(np.float32)
    rows = np.zeros_like(a)
    pad = np.concatenate([np.repeat(a[:1], k, 0), a, np.repeat(a[-1:], k, 0)], 0)
    for d in range(2 * k + 1):
        rows += pad[d:d + a.shape[0]]
    out = np.zeros_like(a)
    for d in range(-k, k + 1):
        out += np.roll(rows, d, 1)
    return out / (2 * k + 1) ** 2


def _changed(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.isfinite(a) & np.isfinite(b) & (np.abs(np.nan_to_num(a) - np.nan_to_num(b)) > CHANGE)


def area_mean(cover: np.ndarray, where: np.ndarray | None = None) -> float:
    """The area-weighted mean of an equirectangular (H, W) field (over `where` if given)."""
    w = _row_weights(cover.shape[0])[:, None] * (np.ones(cover.shape[:2]) if where is None else where)
    return float((np.nan_to_num(cover) * w).sum() / max(float(w.sum()), 1e-12))


LAT_BANDS = ((90, 60), (60, 30), (30, 0), (0, -30), (-30, -60), (-60, -90))


def band_means(cover: np.ndarray) -> list[float]:
    """The area mean cover in each LAT_BANDS band (north first)."""
    h = cover.shape[0]
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    return [round(area_mean(cover, np.broadcast_to(((lat <= a) & (lat > b))[:, None], cover.shape)), 4)
            for a, b in LAT_BANDS]


def derive_clean(day: np.ndarray, previous: np.ndarray | None = None, companions: tuple | list = (),
                 swir: np.ndarray | None = None, swir_previous: np.ndarray | None = None,
                 colour: np.ndarray | None = None, *, names: tuple | list = (), stages: bool = False,
                 published: bool = False) -> tuple[np.ndarray, dict, dict]:
    """(cover float32 (H, W, 1), what was done, stages) from the day's Terra true-colour mosaic (H, W, 4), the
    previous day's, the day's companion true-colour mosaics, and Terra's 7-2-1 mosaics of the day and the previous
    day (all the same size), by ICE_RULE_SWIR, GLINT_RULE, FILL_RULE_SAME_DAY and GAP_RULE. Without a 7-2-1
    picture the colour map's ICE_RULE is used (local files). Percentages are of the sphere's area. stages (when
    asked): the arrays after each step, for the trial's pictures. published: the rules the published v171 channel
    was made by (ICE_LAT_V171, no cloud over ice, the gap offset, the 3-6 degree fade in the ice zone): the trial's
    "before"."""
    shape = day.shape[:2]
    for label, a in (("previous", previous), ("7-2-1", swir), ("previous 7-2-1", swir_previous),
                     *((f"companion {i + 1}", c) for i, c in enumerate(companions))):
        if a is not None and a.shape[:2] != shape:
            raise ValueError(f"the {label} mosaic is {a.shape}, the day's {day.shape}")
    lat = (90 - (np.arange(shape[0]) + 0.5) / shape[0] * 180)[:, None]
    gap_day = nodata(day)
    terra = cover_from_truecolour(day)
    terra[gap_day] = np.nan
    # 1. snow and ice
    zone = kept = None
    if swir is not None:
        zone = ice_zone(shape, colour, ICE_LAT_V171 if published else None)
        two_day = ice_score(swir, swir_previous)
        ice = (two_day * zone).astype(np.float32)
        known = ~nodata(swir) if swir_previous is None else ~(nodata(swir) & nodata(swir_previous))
        surface = pyramid_fill(ice, ~known) if (~known).any() and known.any() else ice
        if not published and (ice > 0).any():
            # cloud over ice: what moved and is bright at 2.1 um stays (CLOUD_OVER_ICE_RULE)
            kept = moved(day, [*companions, previous], swir, swir_previous) * bright_at_2um(swir)
            ice = (ice * (1.0 - kept)).astype(np.float32)
        ice_rule = ICE_RULE_SWIR
    elif colour is not None:
        ice = surface = ice_mask(colour, shape).astype(np.float32)
        ice_rule = ICE_RULE
    else:
        ice = surface = np.zeros(shape, np.float32)
        ice_rule = "none: snow and ice can read as cloud"
    after_ice = terra * (1.0 - ice)
    # 2. the day's other pictures: glint bands and the poles
    values, weights = [after_ice], [np.where(gap_day, 0.0, feather(gap_day)).astype(np.float32)]
    seen_by = [area_percent(~gap_day)]
    for comp in companions:
        c = cover_from_truecolour(comp)
        unseen = nodata(comp)
        seen_by.append(area_percent(~unseen))
        own = (1.0 - surface) * c + surface * after_ice                 # NaN where Terra did not see
        own = np.where(np.isfinite(own), own, np.where(surface < 0.5, (1.0 - surface) * c, np.nan))
        own[unseen] = np.nan
        values.append(own.astype(np.float32))
        weights.append(np.where(np.isfinite(own), feather(unseen), 0.0).astype(np.float32))
        del c, own
    glint = np.zeros(shape, np.float32)
    bias = np.zeros(shape, np.float32)
    if companions:
        median, count = lower_median(values)
        comp_med, _ = lower_median(values[1:])               # the others alone: glint-safe (the lower of two)
        n_others = sum(np.isfinite(v).astype(np.float32) for v in values[1:])
        others = np.where(n_others > 0, sum(np.nan_to_num(v) for v in values[1:]) / np.maximum(n_others, 1), np.nan)
        del n_others
        both = np.isfinite(after_ice) & np.isfinite(others)
        # glint: Terra brighter than the others over ~3 degrees, over the sea, where the others see clear sea
        glint = _ramp(blur_masked(np.nan_to_num(after_ice - others), both), *GLINT_DIFF)
        glint = glint * (1.0 - _ramp(blur_masked(np.nan_to_num(others), np.isfinite(others)), *GLINT_CLEAR))
        if colour is not None:
            glint = glint * water_zone(shape, colour)
        glint = glint.astype(np.float32)
        glint[gap_day] = 0.0
        del others
        terra_part = (1.0 - glint) * after_ice + glint * median
        # Terra's gaps: the others' value matched to Terra's brightness round about, feathered in from the edge
        match = both & np.isfinite(comp_med) & (glint < 0.5)
        if published:
            bias = smooth_fill(np.nan_to_num(after_ice - comp_med), match)
            bias = np.clip(bias, -BIAS_MAX, BIAS_MAX).astype(np.float32)
            comp_adj = np.clip(comp_med + bias, 0.0, 1.0)
        else:   # bias holds gamma: c ** gamma keeps clear clear and the texture
            mt = np.clip(smooth_fill(np.nan_to_num(after_ice), match), 0.02, 0.98)
            mc = np.clip(smooth_fill(np.nan_to_num(comp_med), match), 0.02, 0.98)
            bias = np.clip(np.log(mt) / np.log(mc), *GAMMA_RANGE).astype(np.float32)
            del mt, mc
            comp_adj = np.clip(np.power(np.clip(comp_med, 0.0, 1.0), bias), 0.0, 1.0)
        w_terra = np.where(gap_day, 0.0, feather(gap_day)).astype(np.float32)
        low = np.where(np.isfinite(comp_adj), w_terra * np.nan_to_num(terra_part) + (1.0 - w_terra) * comp_adj,
                       terra_part)
        del terra_part, comp_adj, w_terra, comp_med
        total = sum(weights)
        mean = sum(np.where(wt > 0, np.nan_to_num(v) * wt, 0.0) for v, wt in zip(values, weights))
        polar = np.where(total > 1e-3, mean / np.maximum(total, 1e-12), median)
        p = _ramp(np.abs(lat), *POLAR_LAT).astype(np.float32)
        combined = np.where(count > 0, (1.0 - p) * low + p * np.where(np.isfinite(polar), polar, low), np.nan)
        del total, mean, polar, low
    else:
        combined, count = after_ice.copy(), (~gap_day).astype(np.int8)
    combined = combined.astype(np.float32)
    del values, weights
    cover = combined.copy()
    gap = count == 0
    # 3. the previous day's Terra picture
    filled = np.zeros(shape, bool)
    if previous is not None:
        prev_cover = cover_from_truecolour(previous)
        if swir_previous is not None:
            prev_cover *= 1.0 - _max3(icy(swir_previous)) * (zone if zone is not None else 1.0)
        elif swir is None and colour is not None:
            prev_cover *= 1.0 - ice
        filled = gap & ~nodata(previous)
        cover[filled] = prev_cover[filled]
        gap = gap & ~filled
        del prev_cover
    # 4. what nothing saw: interpolated near seen places (on a polar grid near a pole), clear far from them
    interpolated = np.zeros(shape, bool)
    fade = np.ones(shape, np.float32)
    if gap.any() and not gap.all():
        fade = gap_fade(gap)
        if zone is not None and not published:     # in the ice zone: clear within ICE_FADE_DEG (no veil)
            quick = 1.0 - _ramp(distance_deg(~gap), 0.0, ICE_FADE_DEG)
            fade = ((1.0 - zone) * fade + zone * np.minimum(fade, quick)).astype(np.float32)
            del quick
        base = np.nan_to_num(cover)
        fill = polar_fill(pyramid_fill(base, gap), gap)
        cover = np.where(gap, fill * fade, cover)
        interpolated = gap & (fade >= 0.5)
        del fill, base
    cover = np.nan_to_num(np.clip(cover, 0.0, 1.0)).astype(np.float32)
    real = ~gap
    info = {
        "companions": list(names),
        "seen_percent": [round(p, 2) for p in seen_by],
        "ice_masked_percent": round(area_percent(_changed(terra, after_ice)), 2),
        "ice_zone_percent": round(area_percent(zone >= 0.5), 2) if zone is not None else None,
        "ice_zone_rule": ICE_ZONE_RULE if zone is not None else None,
        "glint_zone_percent": round(area_percent(glint >= 0.5), 2),
        "gap_match": "offset" if published else "power",
        "gap_match_mean": round(area_mean(bias, gap_day), 3),
        "cloud_over_ice_percent": round(area_percent((zone * two_day - ice) >= 0.5), 2) if kept is not None else 0.0,
        "combined_changed_percent": round(area_percent(_changed(after_ice, combined)), 2),
        "same_day_filled_percent": round(area_percent(gap_day & (count > 0)), 2),
        "filled_percent": round(area_percent(filled), 2),
        "interpolated_percent": round(area_percent(interpolated), 2),
        "nodata_percent": round(area_percent(gap & ~interpolated), 2),
        "cover_where_seen": round(area_mean(cover, real), 4),
        "cover_mean": round(area_mean(cover), 4),
        "cover_by_latitude": band_means(cover),
        "ice_rule": ice_rule,
    }
    out = {}
    if stages:
        out = {"terra": terra, "ice": ice, "zone": zone, "two_day": two_day if zone is not None else None,
               "surface": surface, "after_ice": after_ice, "combined": combined,
               "glint": glint, "bias": bias, "kept": kept, "gap": gap, "filled": filled, "interpolated": interpolated,
               "fade": fade}
    return cover[:, :, None], info, out


# ---------------------------------------------------------------- the field

def cover_field(img: np.ndarray) -> np.ndarray:
    """float32 (H, W, 1) cloud cover 0..1 of a cloud picture (H, W) or (H, W, C) uint8: its grey value / 255
    (the mean of R, G, B for a colour file)."""
    a = img if img.ndim == 3 else img[:, :, None]
    out = np.empty(a.shape[:2] + (1,), np.float32)
    for r0 in range(0, a.shape[0], 512):
        out[r0:r0 + 512, :, 0] = a[r0:r0 + 512].astype(np.float32).mean(-1) / 255.0
    return out


def encode(cover: np.ndarray) -> np.ndarray:
    """uint8 grey pixels (...) from cover (..., 1) in 0..1."""
    return np.clip(np.rint(255 * cover[..., 0]), 0, 255).astype(np.uint8)


def decode(px: np.ndarray) -> np.ndarray:
    """Cloud cover 0..1 of grey pixels."""
    return px.astype(np.float64) / 255.0


def png(tile: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(tile), "L").save(buf, "PNG", optimize=True)
    return buf.getvalue()


def cover_fraction(faces: list[np.ndarray]) -> float:
    """The mean cover over the sphere, from cube faces (each texel weighted by its solid angle)."""
    n = faces[0].shape[0]
    c = (np.arange(n) + 0.5) * (2 / n) - 1
    ta, tb = np.meshgrid(np.tan(np.pi / 4 * c), np.tan(np.pi / 4 * c))
    w = (1 + ta ** 2) * (1 + tb ** 2) / (1 + ta ** 2 + tb ** 2) ** 1.5   # solid angle of an equal-angle texel
    return float(sum((f[..., 0] * w).sum() for f in faces) / (6 * w.sum()))


# ---------------------------------------------------------------- the channel

def tile_clouds(cover: np.ndarray, body: str, out: Path, *, source: dict, max_level: int | None = None,
                log=print, extra: dict | None = None) -> dict:
    """Write out/<body>/clouds/... and add channel `clouds` to out/<body>/index.json (bodytiles.tile_body wrote it
    first). cover: float32 (H, W, 1) 0..1. Levels 0..min(colour top, the source's top level, max_level).
    extra: fields added to (or replacing) the channel's entry (a derived cover: derived, rule, snapshot, ...)."""
    root = out / body
    index = json.loads((root / "index.json").read_text(encoding="utf-8"))
    src_top = bt.top_level(cover.shape[1], cover.shape[0])
    top = min(max(index["channels"]["color"]["levels"]), src_top)
    if max_level is not None:
        top = max(0, min(top, max_level))
    n = bt.face_px(top)
    log(f"{body} clouds: source {cover.shape[1]} x {cover.shape[0]} (top level {src_top}); building levels 0..{top}")
    mips = bt.build_mips(cover.astype(np.float32))
    faces = [bt.render_face(mips, f, n) for f in range(6)]
    del mips
    fraction = cover_fraction(faces)
    levels = {}
    for level in range(top, -1, -1):
        if level < top:
            faces = [bt.halve(f) for f in faces]
        if level == min(bt.CONTACT_LEVEL, top):
            grey = [np.repeat(encode(f)[..., None], 3, -1) for f in faces]
            bt.contact_sheet(grey).save(out / f"{body}_clouds_contact.png", optimize=True)
        t = 1 << level
        bits = [False] * (6 * t * t)
        count = size = 0
        for f, p in enumerate(bt.pad_faces(faces)):
            d = root / CHANNEL / str(level) / str(f)
            d.mkdir(parents=True, exist_ok=True)
            for y, x, tile in bt.cut(p):
                data = png(encode(tile))
                (d / f"{y}_{x}.png").write_bytes(data)
                bits[f * t * t + y * t + x] = True
                count += 1
                size += len(data)
        levels[level] = {"bits": bt.bitmap(bits), "tiles": count, "bytes": size}
        log(f"  clouds level {level}: {count} tiles, {size:,} bytes")
    log(f"  clouds total: {sum(v['tiles'] for v in levels.values())} tiles, "
        f"{sum(v['bytes'] for v in levels.values()):,} bytes; mean cover {100 * fraction:.1f}% of the sphere")
    order = sorted(levels)
    index["channels"][CHANNEL] = {
        "extension": "png",
        "media_type": "image/png",
        "colour_space": "none (data: decode without colour conversion)",
        "encoding": "grey: cloud cover (opacity) of the texel = V / 255 (0 clear, 1 opaque): the source picture's "
                    "grey value taken as opacity, area-averaged; not a measured optical depth",
        "date": source.get("date"),
        "snapshot": "one moment as the source dates it, not live; any motion the app shows is simulated",
        "cover_fraction": round(fraction, 4),
        "source_level_max": src_top,
        "source": source,
        "levels": order,
        "presence": {str(k): levels[k]["bits"] for k in order},
        "tiles": {str(k): levels[k]["tiles"] for k in order},
        "bytes": {str(k): levels[k]["bytes"] for k in order},
        "simulated_fraction": None,
    }
    index["channels"][CHANNEL].update(extra or {})
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


# ---------------------------------------------------------------- fetching and building: GIBS

def satellite(layer: str) -> str:
    """'Terra (MODIS)' for MODIS_Terra_..., 'Suomi NPP (VIIRS)' for VIIRS_SNPP_..., else the layer's name."""
    m = re.match(r"(MODIS|VIIRS)_(Terra|Aqua|SNPP|NOAA20|NOAA21)_", layer)
    if not m:
        return layer
    return f"{ {'SNPP': 'Suomi NPP', 'NOAA20': 'NOAA-20', 'NOAA21': 'NOAA-21'}.get(m[2], m[2])} ({m[1]})"


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def derived_texts(layer: str, date: str, fill_date: str | None, info: dict) -> tuple[str, str]:
    """(snapshot, accuracy): what index.json and the card say about a derived GIBS cover (the accuracy: two
    sentences, every step said; the numbers are percent of the sphere)."""
    names = [layer, *info.get("companions", [])]
    sats = [satellite(n) for n in names]
    if len(names) > 1:
        when: dict[str, list[str]] = {}
        for n in names:
            when.setdefault(GIBS_PASS.get(n, "at its pass (to verify)"), []).append(satellite(n).split(" (")[0])
        passes = ", ".join(f"{_and(v)} {k}" for k, v in when.items())
        what = (f"{len(names)} true-colour pictures of {date} (UTC) from NASA GIBS ({passes}; clouds moved between "
                "them): Terra's, its swath gaps filled from the others matched to its brightness, sun-glint "
                "bands replaced by the middle of the three, the polar regions averaged")
    else:
        what = (f"NASA's {sats[0]} true-colour mosaic of {date} (UTC), each place seen once "
                f"{GIBS_PASS.get(layer, 'at its pass (to verify)')} local time, not one instant")
    rule = info.get("ice_rule", "")
    ice = ("snow and ice told apart by MODIS's 2.1 micron band, only in the polar seas and on snow-white land, "
           "where cloud is kept only where it moved between pictures and is bright at 2.1 microns, so the cover "
           "there is less certain"
           if rule == ICE_RULE_SWIR else
           f"the ice sheets shown clear ({info['ice_masked_percent']:g}%), sea ice and snow elsewhere can read as "
           "cloud" if rule == ICE_RULE else "sea ice and snow can read as cloud")
    snapshot = (f"a composite of one UTC day, {date}: {_and(sats)}, each place seen once by each, not one instant"
                + (f"; gaps filled from {fill_date}" if fill_date else "")
                + "; not live; any motion the app shows is simulated")
    accuracy = (f"Cloud cover derived by stated rules from {what}; {ice}. "
                + (f"Gaps filled from {fill_date} ({info['filled_percent']:g}% of the sphere), " if fill_date
                   else "Gaps: ")
                + f"unseen places interpolated from around them ({info['interpolated_percent']:g}%, not measured) "
                f"or clear ({info['nodata_percent']:g}%); opacity from brightness, not a measured optical depth.")
    return snapshot, accuracy


def derived_extra(layer: str, date: str, fill_date: str | None, info: dict) -> dict:
    snapshot, _ = derived_texts(layer, date, fill_date, info)
    return {"encoding": "grey: cloud cover of the texel = V / 255 (0 clear, 1 opaque), derived from true-colour "
                        "pictures by the rules in `rule`, `ice_rule`, `glint_rule`, `fill_rule` and `gap_rule`, "
                        "area-averaged; not a measured optical depth",
            "derived": True, "rule": COVER_RULE, "glint_rule": GLINT_RULE if info.get("companions") else None,
            "fill_rule": FILL_RULE_SAME_DAY, "gap_rule": GAP_RULE,
            "cloud_over_ice_rule": CLOUD_OVER_ICE_RULE if info.get("ice_rule") == ICE_RULE_SWIR else None,
            "date": date, "fill_date": fill_date, "snapshot": snapshot, **info}


def fetch_gibs(report, *, layer: str | None = None, date: str | None = None, colour: np.ndarray | None = None,
               log=print, opener=None, sleep=time.sleep, width: int = GIBS_WIDTH, piece: int = GIBS_PIECE,
               companions: tuple | None = None, ice_layer: str | None = None) -> tuple[np.ndarray, dict, dict]:
    """(cover (H, W, 1), source, channel extra) from GIBS: the pinned CLOUDS layers and date, or ones given on the
    command line (then "pinned": false: not publishable). Six mosaics: Terra true colour and 7-2-1 of the day and
    the day before, the companions' true colour of the day (derive_clean). Every mosaic sha1 is printed; a pinned
    one that differs is a warning (GIBS may reprocess), not a failure. `colour` (the colour map): its snow-white
    land joins the ice zone (ICE_ZONE_RULE); it is the whole ice rule (ICE_RULE) only when
    no 7-2-1 layer is set (ICE_RULE)."""
    want_layer, want_date = layer or CLOUDS["layer"], date or CLOUDS["date"]
    comps = tuple(CLOUDS.get("companions", ()) if companions is None else companions)
    ice = CLOUDS.get("ice_layer") if ice_layer is None else ice_layer
    report.check("clouds: a GIBS layer and a UTC day", bool(want_layer and want_date),
                 "pinned in code" if pinned(CLOUDS) and not (layer or date) else
                 (f"{want_layer} {want_date}, given on the command line, NOT pinned in code" if want_layer and want_date
                  else "none: run bodyclouds.py --probe, read it, pin CLOUDS (or --clouds-date)"))
    report.check("clouds: the day is YYYY-MM-DD", bool(want_date and DAY_RE.match(want_date)), str(want_date))
    report.gate()
    fill_date = previous_day(want_date) if CLOUDS["fill_from_previous_day"] else None

    def get(lay, d):
        return fetch_mosaic(lay, d, width=width, piece=piece, log=log, opener=opener, sleep=sleep)

    shas = {}
    day = get(want_layer, want_date)
    shas[f"{want_layer} {want_date}"] = mosaic_sha1(day)
    prev = swir = swir_prev = None
    if fill_date:
        prev = get(want_layer, fill_date)
        shas[f"{want_layer} {fill_date}"] = mosaic_sha1(prev)
    if ice:
        swir = get(ice, want_date)
        shas[f"{ice} {want_date}"] = mosaic_sha1(swir)
        if fill_date:
            swir_prev = get(ice, fill_date)
            shas[f"{ice} {fill_date}"] = mosaic_sha1(swir_prev)
    others = []
    for comp in comps:
        others.append(get(comp, want_date))
        shas[f"{comp} {want_date}"] = mosaic_sha1(others[-1])
    sha_day = shas[f"{want_layer} {want_date}"]
    for what, sha in shas.items():
        log(f"clouds: mosaic sha1 {sha} ({what}, {width} x {width // 2}, decoded RGBA)")
    same_pin = pinned(CLOUDS) and (want_layer, want_date) == (CLOUDS["layer"], CLOUDS["date"])
    if same_pin and CLOUDS["mosaic_sha1"] and CLOUDS["mosaic_sha1"] != sha_day:
        log(f"WARNING clouds: the mosaic's sha1 is {sha_day}, the pinned record says {CLOUDS['mosaic_sha1']}: GIBS "
            "has reprocessed this day (or the request changed). Not a failure; look at the contact sheet.")
    cover, info, _ = derive_clean(day, prev, others, swir, swir_prev, colour, names=comps)
    del day, prev, others, swir, swir_prev
    report.check("clouds: some of the sphere seen", info["nodata_percent"] < 60, f"no data {info['nodata_percent']}%")
    report.gate()
    log(f"clouds: {info['ice_masked_percent']}% ice (Terra's cover lowered), {info['combined_changed_percent']}% "
        f"changed by the median of {1 + len(comps)} pictures, {info['same_day_filled_percent']}% of Terra's gaps seen "
        f"by the others, {info['filled_percent']}% filled from {fill_date}, {info['interpolated_percent']}% "
        f"interpolated, {info['nodata_percent']}% unseen (clear); mean cover {100 * info['cover_mean']:.1f}% of the "
        f"sphere ({100 * info['cover_where_seen']:.1f}% where seen); by latitude {info['cover_by_latitude']}")
    _, accuracy = derived_texts(want_layer, want_date, fill_date, info)
    licence = CLOUDS["license"] if same_pin else None
    source = {"title": f"NASA GIBS {want_layer}, {want_date}" + (f", with {', '.join(comps)}" if comps else "")
                       + (f" and {ice}" if ice else ""),
              "layer": want_layer, "companions": list(comps), "ice_layer": ice, "url": GIBS_WMS,
              "request": f"WMS 1.3.0 GetMap, EPSG:4326, PNG, {len(pieces(width, piece))} pieces of {piece} px a "
                         f"picture, {len(shas)} pictures",
              "size": f"{width} x {width // 2}", "date": want_date, "fill_date": fill_date,
              "mosaic_sha1": sha_day, "mosaic_sha1s": shas, "mosaic_sha1_pinned": CLOUDS["mosaic_sha1"],
              "fill_mosaic_sha1": shas.get(f"{want_layer} {fill_date}"),
              "reprocessing": "GIBS may reprocess a day: a mosaic sha1 other than the pinned one is a warning in the "
                              "build log, not a failure; the pin is the layer and the date",
              "license": licence or LICENSE_TO_VERIFY, "credit_id": CLOUDS["credit_id"], "credit": dict(CLOUDS["credit"]),
              "accuracy": accuracy, "derived": True, "pinned": bool(same_pin and licence)}
    return cover, source, derived_extra(want_layer, want_date, fill_date, info)


# ---------------------------------------------------------------- fetching and building: Commons, local files

def fetch_clouds(report) -> tuple[np.ndarray, dict]:
    """The pinned Commons cloud picture (H, W, C) uint8 and its source lines (refused until COMMONS_CLOUDS is
    pinned)."""
    from tools.universe.builders import bodyearthx  # noqa: PLC0415
    c = COMMONS_CLOUDS
    report.check("clouds: a pinned Commons file and sha1", pinned(c),
                 "pinned in code" if pinned(c) else "none: run bodyclouds.py --probe, read it, pin COMMONS_CLOUDS")
    report.gate()
    data, src = bodyearthx.fetch_commons(c, c["title"], c["sha1"], report, "clouds")
    img = bt.load_picture(data)
    report.check("clouds: equirectangular, 2:1", img.shape[1] == 2 * img.shape[0], f"{img.shape[1]} x {img.shape[0]}")
    report.check("clouds: a stated date the app can read", bool(c["date"] and DATE_RE.match(c["date"])), str(c["date"]))
    report.gate()
    credit = {**c["credit"], "url": c["credit"]["url"] or src["url"]}
    return img, {**src, "size": f"{img.shape[1]} x {img.shape[0]}", "date": c["date"],
                 "license": c["license"] or LICENSE_TO_VERIFY, "credit_id": c["credit_id"], "credit": credit,
                 "accuracy": c["accuracy"], "pinned": pinned(c) and bool(c["license"])}


def local_source(path: Path, data: bytes, img: np.ndarray, date: str = "test") -> dict:
    return {"title": path.name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "size": f"{img.shape[1]} x {img.shape[0]}", "date": date, "license": "test picture", "credit_id": None,
            "accuracy": "A local test picture: not clouds."}


def local_truecolour(day: Path, previous: Path | None, date: str, colour: np.ndarray | None,
                     layer: str = GIBS_LAYERS[0], *, companions: tuple | list = (), swir: Path | None = None,
                     swir_previous: Path | None = None) -> tuple[np.ndarray, dict, dict]:
    """(cover, source, extra) derived from local pictures exactly as from GIBS (derive_clean; a test: "test
    picture"): the day's true colour, the previous day's, companion true-colour pictures, 7-2-1 pictures."""
    data = day.read_bytes()
    rgba = decode_rgba(data)

    def read(p):
        return decode_rgba(p.read_bytes()) if p else None
    fill_date = (previous_day(date) if DAY_RE.match(date) else "the previous picture") if previous else None
    cover, info, _ = derive_clean(rgba, read(previous), [read(c) for c in companions], read(swir),
                                  read(swir_previous), colour,
                                  names=[Path(c).name for c in companions])
    source = {**local_source(day, data, rgba, date), "mosaic_sha1": mosaic_sha1(rgba), "derived": True,
              "accuracy": "A local test picture, cover derived by the rule: not clouds."}
    return cover, source, derived_extra(layer, date, fill_date, info)


def check_size(index: dict, report) -> None:
    """The channel may not grow past CLOUDS_MAX_BYTES (the repository's data cap): a failed check stops the build."""
    total = sum(index["channels"][CHANNEL]["bytes"].values())
    report.check("clouds: within the data cap", total <= CLOUDS_MAX_BYTES,
                 f"{total:,} bytes, at most {CLOUDS_MAX_BYTES:,}")
    report.gate()


def smoothed_note(k: int, width: int) -> str:
    """The words for a cover smoothed over 2k + 1 source pixels of a width-pixel map."""
    return (f"smoothed over {2 * k + 1} x {2 * k + 1} source pixels (about {(2 * k + 1) * 40075 / width:.0f} km) to "
            "fit the repository's size cap")


def fit_cap(cover: np.ndarray, body: str, out: Path, *, source: dict, max_level: int | None = None,
            extra: dict | None = None, log=print) -> dict:
    """tile_clouds, and while the channel is over CLOUDS_MAX_BYTES, again with the cover smoothed by the next of
    SMOOTH_STEPS (said in the accuracy text and as `smoothed_px` in index.json). Returns the last index (over the
    cap if no step fits: check_size stops the build then)."""
    index = {}
    for k in SMOOTH_STEPS:
        src, ext = dict(source), dict(extra or {})
        if k:
            note = smoothed_note(k, cover.shape[1])
            log(f"clouds: over the cap; {note}")
            if src.get("accuracy"):
                src["accuracy"] = src["accuracy"].rstrip(".") + f"; {note}."
            ext["smoothed_px"] = 2 * k + 1
        index = tile_clouds(box_smooth(cover[..., 0], k)[..., None] if k else cover, body, out, source=src,
                            max_level=max_level, extra=ext, log=log)
        if sum(index["channels"][CHANNEL]["bytes"].values()) <= CLOUDS_MAX_BYTES:
            break
    return index


def build(arg, body: str, out: Path, report_cls, *, from_file: bool, max_level: int | None = None,
          colour: np.ndarray | None = None, date: str | None = None, layer: str | None = None,
          truecolour: bool = False, previous: Path | None = None, log=print) -> str:
    """bodytiles.py --clouds: the channel for `body` in out/ (its colour tiles written first). With --from-file,
    `arg` is the local cloud picture (grey = cover, or with truecolour a true-colour mosaic to derive from, and an
    optional previous day's); else GIBS (CLOUDS, or --clouds-date / --clouds-layer until pinned), or the pinned
    Commons picture. `colour`: the colour map, for ICE_RULE when no 7-2-1 picture is used. Returns the contact
    sheet's name. Stops (SystemExit) if the channel is over CLOUDS_MAX_BYTES."""
    if body != "earth":
        raise SystemExit("--clouds is Earth's channel: use it with --body earth (or --from-file --name earth)")
    extra = None
    if from_file:
        if arg is True:
            raise SystemExit("--clouds with --from-file needs the cloud picture: --clouds clouds.png")
        path = Path(arg)
        if truecolour:
            cover, source, extra = local_truecolour(path, previous, date or "test", colour)
        else:
            data = path.read_bytes()
            img = bt.load_picture(data)
            cover, source = cover_field(img), local_source(path, data, img, date or "test")
    elif pinned(COMMONS_CLOUDS) and not (pinned(CLOUDS) or date or layer):
        img, source = fetch_clouds(report_cls("bodyclouds"))
        cover = cover_field(img)
    else:
        cover, source, extra = fetch_gibs(report_cls("bodyclouds"), layer=layer, date=date, colour=colour, log=log)
    index = fit_cap(cover, body, out, source=source, max_level=max_level, extra=extra, log=log)
    try:
        check_size(index, report_cls("bodyclouds size"))
    except Exception as err:  # noqa: BLE001  (a ValidationError or a test's SystemExit: the build stops)
        raise SystemExit(str(err)) from err
    return f"{body}_clouds_contact.png"


# ---------------------------------------------------------------- a trial and the probe

# The trial's views: (name, kind, ...): a longitude/latitude box (lon0, lon1, lat0, lat1; lon1 may pass 180), or a
# pole seen from above (+1 north, -1 south; the radius in degrees from the pole). south_polar (50-90 S) shows the
# sea-ice ring and the plateau veil of v171; the two strips its featureless gap fills (near 6 E 20-31 S, 112-121 W).
TRIAL_VIEWS = (("southern_africa", "box", -10.0, 50.0, -40.0, 0.0),
               ("atlantic", "box", -60.0, 30.0, -30.0, 40.0),
               ("pacific", "box", 120.0, 240.0, -40.0, 40.0),
               ("south_polar", "pole", -1, 40.0),
               ("northpole", "pole", 1, 25.0),
               ("strip_satlantic", "box", -6.0, 18.0, -38.0, -14.0),
               ("strip_pacific", "box", -130.0, -100.0, -40.0, -14.0))
TRIAL_JPEG_MAX = 150_000


def view_grid(view: tuple, width: int) -> tuple[np.ndarray, np.ndarray]:
    """(lat, lon) arrays of a view's pixels (a box: width x proportional height; a pole: width x width, azimuthal
    equidistant, 0 E downwards for the north, upwards for the south)."""
    if view[1] == "box":
        lon0, lon1, lat0, lat1 = view[2:]
        height = max(1, int(round(width * (lat1 - lat0) / (lon1 - lon0))))
        lon = lon0 + (np.arange(width) + 0.5) / width * (lon1 - lon0)
        lat = lat1 - (np.arange(height) + 0.5) / height * (lat1 - lat0)
        lo, la = np.meshgrid(lon, lat)
        return la, (lo + 180.0) % 360.0 - 180.0
    sign, radius = view[2], view[3]
    u = (np.arange(width) + 0.5) / width * 2 - 1
    x, y = np.meshgrid(u, u)
    r = np.hypot(x, y) * radius
    lat = sign * (90.0 - r)
    lon = np.degrees(np.arctan2(x, y if sign > 0 else -y))
    return lat, lon


def sample(arr: np.ndarray, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """The nearest pixel of an equirectangular array at each (lat, lon)."""
    h, w = arr.shape[:2]
    rows = np.clip(((90.0 - lat) / 180.0 * h).astype(int), 0, h - 1)
    cols = (((lon + 180.0) % 360.0) / 360.0 * w).astype(int) % w
    return arr[rows, cols]


def _rgb(rgba: np.ndarray | None, shape) -> np.ndarray:
    """A true-colour panel, no data magenta (a missing picture: all magenta)."""
    if rgba is None:
        return np.full(shape + (3,), (255, 0, 255), np.uint8)
    out = rgba[..., :3].copy()
    out[rgba[..., 3] == 0] = (255, 0, 255)
    return out


def _grey(field: np.ndarray) -> np.ndarray:
    """A 0..1 field as a grey panel; NaN (not seen) magenta."""
    out = np.repeat(np.clip(np.rint(255 * np.nan_to_num(field)), 0, 255).astype(np.uint8)[..., None], 3, -1)
    out[~np.isfinite(field)] = (255, 0, 255)
    return out


def _sheet(panels: list[tuple[str, np.ndarray]], cols: int) -> np.ndarray:
    """Panels of one size in a grid, each labelled in its top left corner, 4 px white between."""
    from PIL import Image, ImageDraw  # noqa: PLC0415
    h, w = panels[0][1].shape[:2]
    rows = (len(panels) + cols - 1) // cols
    out = np.full((rows * (h + 4) - 4, cols * (w + 4) - 4, 3), 255, np.uint8)
    for k, (_, p) in enumerate(panels):
        r, c = divmod(k, cols)
        out[r * (h + 4):r * (h + 4) + h, c * (w + 4):c * (w + 4) + w] = p
    im = Image.fromarray(out)
    draw = ImageDraw.Draw(im)
    for k, (label, _) in enumerate(panels):
        r, c = divmod(k, cols)
        x, y = c * (w + 4) + 3, r * (h + 4) + 2
        draw.rectangle((x - 2, y - 1, x + 6 * len(label) + 2, y + 11), fill=(0, 0, 0))
        draw.text((x, y), label, fill=(255, 255, 0))
    return np.asarray(im)


def jpeg(arr: np.ndarray, max_bytes: int = TRIAL_JPEG_MAX) -> bytes:
    """A JPEG of at most max_bytes: lower quality first, then half the size, until it fits."""
    from PIL import Image  # noqa: PLC0415
    im = Image.fromarray(arr)
    while True:
        for quality in (85, 75, 65, 55, 45):
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=quality)
            if buf.tell() <= max_bytes:
                return buf.getvalue()
        im = im.resize((max(1, im.width // 2), max(1, im.height // 2)), Image.Resampling.BILINEAR)


def _png_bytes(cover: np.ndarray) -> int:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.clip(np.rint(255 * np.nan_to_num(cover)), 0, 255).astype(np.uint8), "L").save(
        buf, "PNG", optimize=True)
    return buf.tell()


# Known places for the trial's pixel table (name, lat, lon): ice, sea ice, cloud decks, open sea.
TRIAL_POINTS = (("Antarctic plateau", -80.0, 90.0), ("Antarctic plateau", -85.0, 0.0), ("Ross Sea ice", -75.0, 180.0),
                ("Weddell Sea ice", -70.0, -40.0), ("Greenland summit", 72.0, -38.0), ("Arctic sea ice", 85.0, 0.0),
                ("Peru stratocumulus", -18.0, -80.0), ("Namibia stratocumulus", -18.0, 6.0),
                ("ITCZ Pacific", 7.0, -140.0), ("open sea S Pacific", -25.0, -130.0),
                ("open sea Indian", -25.0, 80.0), ("Southern Ocean", -58.0, 60.0),
                ("Angola", -12.0, 18.0), ("Zambia", -15.0, 28.0), ("Zimbabwe", -19.0, 30.0),
                ("Botswana", -22.0, 24.0), ("Mozambique", -18.0, 34.0), ("South Atlantic", -30.0, 0.0),
                ("South Atlantic", -35.0, 15.0), ("S Atlantic strip", -22.0, 6.0), ("S Atlantic strip", -28.0, 6.0),
                ("S Pacific strip", -25.0, -116.0), ("S Pacific strip", -30.0, -118.0),
                ("sea-ice ring", -64.0, -150.0), ("sea-ice ring", -66.0, 0.0), ("sea-ice ring", -68.0, 120.0),
                ("sea-ice ring", -72.0, 60.0), ("plateau veil", -86.0, 90.0), ("plateau veil", -86.0, -60.0))


def log_samples(day, swir, swir_prev, old, new, st, log=print, companions=(), before=None) -> None:
    """A table of real pixel values (3 x 3 medians) at TRIAL_POINTS: Terra true colour, the 7-2-1 of the day and the
    day before, the icy scores, ice, cloud kept over ice, the glint weight, the others' covers, the gap's gamma,
    the old (v157), the published (v171, `before`) and the new cover: to set the rules' numbers from data."""
    h, w = old.shape

    def at(arr, lat, lon):
        r = int(np.clip((90 - lat) / 180 * h, 1, h - 2))
        c = int(((lon + 180) % 360) / 360 * w)
        block = arr[r - 1:r + 2][:, [(c - 1) % w, c, (c + 1) % w]]
        return np.median(block.reshape(9, -1).astype(np.float64), 0)

    def rgb(arr, lat, lon):
        if arr is None:
            return "     -     "
        v = at(arr, lat, lon)
        return "no data    " if v[3] == 0 else f"{int(v[0]):3d},{int(v[1]):3d},{int(v[2]):3d}"

    log("trial pixels (3 x 3 medians): place lat lon | Terra RGB | 7-2-1 day RGB | 7-2-1 prev RGB | icy day, prev | "
        "ice | kept over ice | glint | others' covers | gap gamma | old -> v171 -> new cover")
    comp_covers = [np.where(nodata(c), np.nan, cover_from_truecolour(c)) for c in companions]
    icy_d = icy(swir) if swir is not None else None
    icy_p = icy(swir_prev) if swir_prev is not None else None
    for name, lat, lon in TRIAL_POINTS:
        def num(a):
            return "  -  " if a is None else f"{float(at(a, lat, lon)[0]):.2f}"
        log(f"  {name:22s} {lat:+5.0f} {lon:+5.0f} | {rgb(day, lat, lon)} | {rgb(swir, lat, lon)} | "
            f"{rgb(swir_prev, lat, lon)} | {num(icy_d)}, {num(icy_p)} | {num(st['ice'])} | {num(st.get('kept'))} | "
            f"{num(st['glint'])} | {', '.join(num(c) for c in comp_covers) or '-'} | {num(st.get('bias'))} | "
            f"{num(old)} -> {num(before)} -> {num(new)}")


def channel_bytes(cover: np.ndarray, top: int) -> int:
    """The bytes of the channel's PNG tiles, levels 0..top, made exactly as tile_clouds makes them (not written)."""
    mips = bt.build_mips(cover.astype(np.float32))
    faces = [bt.render_face(mips, f, bt.face_px(top)) for f in range(6)]
    del mips
    total = 0
    for level in range(top, -1, -1):
        if level < top:
            faces = [bt.halve(f) for f in faces]
        for p in bt.pad_faces(faces):
            for _, _, tile in bt.cut(p):
                total += len(png(encode(tile)))
    return total


def trial_pictures(date: str, pictures: dict, old: np.ndarray, new: np.ndarray, st: dict, log=print,
                   before: np.ndarray | None = None) -> list[str]:
    """The trial's JPEGs in the log (base64): the whole map (Terra true colour, the old cover, the published v171
    cover (`before`), the new cover, what each step changed) and each TRIAL_VIEWS view (the pictures, the cloud kept
    over ice, the ice taken off, v171's cover and the new one side by side). Returns their names."""
    from tools.universe.builders import globes  # noqa: PLC0415
    h, w = old.shape
    names = []
    # what changed, as colour: red = lowered as ice, green = the glint weight (median there), blue = interpolated or
    # filled from the previous day (bright blue interpolated, dim blue the previous day)
    change = np.zeros((h, w, 3), np.uint8)
    change[..., 0] = np.clip(255 * np.nan_to_num(st["terra"] - st["after_ice"]), 0, 255).astype(np.uint8)
    change[..., 1] = np.clip(255 * st["glint"], 0, 255).astype(np.uint8)
    change[..., 2] = np.where(st["interpolated"], 255, np.where(st["filled"], 110, 0)).astype(np.uint8)
    full = {"Terra": _rgb(pictures["terra"], (h, w)), "old cover": _grey(old),
            **({"v171 cover": _grey(before)} if before is not None else {}), "new cover": _grey(new),
            "R ice G glint B fill": change}
    pw = min(640, w)
    lat, lon = view_grid(("map", "box", -180.0, 180.0, -90.0, 90.0), pw)
    name = f"clouds_trial_map_{date}.jpg"
    globes.log_base64(name, jpeg(_sheet([(k, sample(v, lat, lon)) for k, v in full.items()], 1)), log)
    names.append(name)
    for view in TRIAL_VIEWS:
        lat, lon = view_grid(view, 240)
        panels = [("Terra", sample(full["Terra"], lat, lon))]
        for k, comp in enumerate(pictures["companions"]):
            panels.append((satellite(pictures["companion_names"][k]), sample(_rgb(comp, (h, w)), lat, lon)))
        panels.append(("7-2-1", sample(_rgb(pictures["swir"], (h, w)), lat, lon)))
        kept = st.get("kept")
        panels += [("kept over ice", sample(_grey(kept if kept is not None else np.zeros((h, w))), lat, lon)),
                   ("ice", sample(_grey(st["ice"]), lat, lon)),
                   ("v171 cover" if before is not None else "old cover",
                    sample(full.get("v171 cover", full["old cover"]), lat, lon)),
                   ("new cover", sample(full["new cover"], lat, lon))]
        name = f"clouds_trial_{view[0]}_{date}.jpg"
        globes.log_base64(name, jpeg(_sheet(panels, 4)), log)
        names.append(name)
    return names


def earth_colour(log=print) -> np.ndarray | None:
    """The Earth colour map the build uses (bodytiles.py's pinned Commons original, cached), or None if it cannot be
    had (said; a refusal is not retried)."""
    try:
        from tools.universe.builders.nearby.report import Report  # noqa: PLC0415
        data, _ = bt.fetch_chosen(bt.BODIES["earth"], Report("clouds trial: the Earth colour map", log))
        return bt.load_picture(data)
    except Exception as err:  # noqa: BLE001  (the trial goes on with the latitude ice zone only)
        log(f"  [missing] the Earth colour map: {str(err)[:300]}; the ice zone is the polar ramps only")
        return None


def log_ice_bands(st: dict, log=print) -> None:
    """By 5-degree latitude band: the share of seen pixels that are icy on both days (before the zone) and the ice
    zone's value, so the zone's ramps can be set from the data."""
    two_day, zone = st.get("two_day"), st.get("zone")
    if two_day is None:
        return
    h = two_day.shape[0]
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    log("trial ice by 5-degree band (north first): band | two-day icy share of the band (no zone) | ice zone mean")
    for a in range(90, -90, -5):
        rows = (lat <= a) & (lat > a - 5)
        log(f"  {a:+3d} .. {a - 5:+3d} | {float((two_day[rows] > 0.5).mean()):.3f} | {float(zone[rows].mean()):.2f}")


def log_south(before: np.ndarray, new: np.ndarray, log=print) -> None:
    """By 2-degree band from 50 S to the pole: the mean cover and the share of pixels at exactly 0, v171 against new,
    and the largest step between neighbouring bands' means (v171's ring: 0.00 at every longitude from about 62 to
    77 S with a hard outer edge; its veil: a uniform 0.2-0.37 band round 86 S)."""
    h = new.shape[0]
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    log("trial south by 2-degree band: band | v171 mean, share at 0 | new mean, share at 0 | new spread (std)")
    means = {"v171": [], "new": []}
    for a in range(-50, -90, -2):
        rows = (lat <= a) & (lat > a - 2)
        if not rows.any():
            continue
        b, n = before[rows], new[rows]
        means["v171"].append(float(b.mean()))
        means["new"].append(float(n.mean()))
        log(f"  {a:+3d} .. {a - 2:+3d} | {float(b.mean()):.3f}, {float((b == 0).mean()):.2f} | "
            f"{float(n.mean()):.3f}, {float((n == 0).mean()):.2f} | {float(n.std()):.3f}")
    for k, v in means.items():
        if len(v) > 1:
            log(f"  {k}: largest step between neighbouring bands' means {float(np.abs(np.diff(v)).max()):.3f}")


def trial(date: str, layer: str = GIBS_LAYERS[0], width: int = 2048, log=print, opener=None, sleep=time.sleep,
          companions: tuple | None = None, ice_layer: str | None = None, colour: np.ndarray | None | str = "fetch"
          ) -> int:
    """A small run of the whole derivation (width x width/2 mosaics, pieces of width/2): the old cover (Terra and
    the previous day, the v157 rule with its colour-map ice mask) against the new one (derive_clean), numbers
    and pictures in the log (base64 JPEGs under TRIAL_JPEG_MAX). A companion or 7-2-1 layer that does not answer
    with a PNG is said and left out (a refusal stops the trial). colour: the Earth colour map ("fetch": the build's
    own, from Commons via bodytiles.py; None: none)."""
    comps = tuple(CLOUDS["companions"] if companions is None else companions)
    ice = CLOUDS["ice_layer"] if ice_layer is None else ice_layer

    def get(lay, d):
        return fetch_mosaic(lay, d, width=width, piece=width // 2, log=log, opener=opener, sleep=sleep)

    def optional(lay, d):
        try:
            return get(lay, d)
        except Refused:
            raise
        except RuntimeError as err:
            log(f"  [missing] {lay} {d}: {str(err)[:300]}")
            return None

    prev_date = previous_day(date)
    day, prev = get(layer, date), get(layer, prev_date)
    if isinstance(colour, str):
        colour = earth_colour(log)
    swir = optional(ice, date) if ice else None
    swir_prev = optional(ice, prev_date) if swir is not None else None
    got = [(c, optional(c, date)) for c in comps]
    got = [(c, m) for c, m in got if m is not None]
    log(f"trial {date} ({width} x {width // 2}), mosaic sha1s:")
    for what, m in ((f"{layer} {date}", day), (f"{layer} {prev_date}", prev), (f"{ice} {date}", swir),
                    (f"{ice} {prev_date}", swir_prev), *((f"{c} {date}", m) for c, m in got)):
        if m is not None:
            seen = ~nodata(m)
            log(f"  {what}: {mosaic_sha1(m)}; no data {area_percent(~seen):.1f}% of the sphere" +
                ("" if "Bands721" in what else
                 f", cover where seen {100 * area_mean(cover_from_truecolour(m), seen):.1f}%"))
    old, old_info = derive_cover(day, prev, colour)
    old = old[..., 0]
    new, info, st = derive_clean(day, prev, [m for _, m in got], swir, swir_prev, colour,
                                 names=[c for c, _ in got], stages=True)
    new = new[..., 0]
    before = derive_clean(day, prev, [m for _, m in got], swir, swir_prev, colour, names=[c for c, _ in got],
                          published=True)[0][..., 0]
    log("trial steps (percent of the sphere's area; 'changed' = cover moved by more than "
        f"{CHANGE}):\n"
        f"  1 ice: Terra's cover lowered on {info['ice_masked_percent']}%\n"
        f"  2 {1 + len(got)} pictures: glint zone {info['glint_zone_percent']}%; changed (glint and polar mean) "
        f"{info['combined_changed_percent']}%; Terra's gaps seen by "
        f"the others {info['same_day_filled_percent']}% (matched to Terra's brightness round about as a "
        f"{info['gap_match']}, mean {info['gap_match_mean']:.3f} there, feathered over {FEATHER_DEG:g} degrees)\n"
        f"  3 previous day: filled {info['filled_percent']}%\n"
        f"  4 gaps: interpolated {info['interpolated_percent']}%, left clear {info['nodata_percent']}%\n"
        f"  ice zone {info['ice_zone_percent']}% of the sphere; cloud kept over ice (moved and bright at 2.1 um) "
        f"{info['cloud_over_ice_percent']}%\n"
        f"  old (v157 rule{', colour-map ice mask' if colour is not None else ', no ice mask'}): no data "
        f"{old_info['nodata_percent']}%, filled {old_info['filled_percent']}%")
    old_bands, mid_bands, new_bands = band_means(old), band_means(before), band_means(new)
    log("trial mean cover by latitude band (area-weighted, unseen counted clear as the app shows it): old -> v171 "
        "(published) -> new")
    for (a, b), o, m, n in zip(LAT_BANDS, old_bands, mid_bands, new_bands):
        log(f"  {a:+3d} .. {b:+3d}: {o:.3f} -> {m:.3f} -> {n:.3f}")
    log(f"trial GLOBAL mean cover: old {area_mean(old):.3f} -> v171 {area_mean(before):.3f} -> new "
        f"{area_mean(new):.3f} (MODIS cloud fraction is "
        "usually quoted near 0.6-0.7; this is an opacity, thin cloud counts in part: measured, not tuned)")
    try:
        top = bt.top_level(width, width // 2)
    except ValueError:
        top = None
        log(f"trial size estimate: none ({width} px is below the tiles' level 0)")
    to, tn = (channel_bytes(old[..., None], top), channel_bytes(new[..., None], top)) if top is not None else (0, 0)
    if top is not None:
        log(f"trial size estimate: the channel's tiles built as the build does (levels 0..{top} from {width} x "
            f"{width // 2}): old {to:,} bytes, new {tn:,} (x {tn / max(to, 1):.3f}); x the published {PUBLISHED_BYTES:,}"
            f" = about {PUBLISHED_BYTES * tn / max(to, 1):,.0f} bytes (cap {CLOUDS_MAX_BYTES:,}; over it the build "
            "smooths, said)")
    po, pn = _png_bytes(old), _png_bytes(new)
    log(f"trial size proxy: the cover as one 8-bit PNG at {width} x {width // 2}: old {po:,} bytes, new {pn:,} "
        f"bytes (x {pn / max(po, 1):.3f}); the cap {CLOUDS_MAX_BYTES:,}")
    log_samples(day, swir, swir_prev, old, new, st, log, [m for _, m in got], before)
    log_ice_bands(st, log)
    log_south(before, new, log)
    pictures = {"terra": day, "swir": swir, "companions": [m for _, m in got], "companion_names": [c for c, _ in got]}
    trial_pictures(date, pictures, old, new, st, log, before)
    log(f"trial info: {json.dumps({k: v for k, v in info.items() if k not in ('ice_rule', 'ice_zone_rule')})}")
    return 0


def capabilities_layers(xml: bytes) -> dict[str, str]:
    """{layer identifier: its time dimension in words} from a WMTS capabilities document."""
    text = xml.decode("utf-8", "replace")
    out = {}
    for block in re.findall(r"<Layer>(.*?)</Layer>", text, re.S):
        ident = re.search(r"<ows:Identifier>([^<]+)</ows:Identifier>", block)
        if not ident:
            continue
        values = re.findall(r"<Value>([^<]+)</Value>", block)
        default = re.search(r"<Default>([^<]+)</Default>", block)
        when = (f"default {default[1]}" if default else "no default") + (
            f"; {len(values)} periods, {values[0]} ... {values[-1]}" if values else "; no time dimension")
        out[ident[1].strip()] = when
    return out


def probe(log=print, date: str = PROBE_DATE, *, opener=None, sleep=time.sleep, commons: bool = True) -> int:
    """What answers, from a runner: GIBS's capabilities (do the layers exist; every cloud product), one small
    GetMap per true-colour layer for the day and the day before, GIBS's documentation (acknowledgement, data use),
    then Commons. A host that answers 403, 429 or 503 is not asked again."""
    import urllib.parse  # noqa: PLC0415
    if not DAY_RE.match(date):
        raise SystemExit(f"--date wants YYYY-MM-DD, not {date!r}")
    refused: set[str] = set()

    def get(label, url, **kw):
        host = urllib.parse.urlparse(url).hostname
        if host in refused:
            log(f"  [skipped] {label}: {host} refused earlier in this probe (respected)")
            return None
        a = ask(url, opener=opener, **kw)
        say(log, label, url, a)
        if a["status"] in REFUSING:
            refused.add(host)
        sleep(GIBS_PAUSE_S)
        return a

    log(f"== {CHANNEL} probe: NASA GIBS (date {date} and {previous_day(date)})")
    a = get("WMTS capabilities, EPSG:4326, best", GIBS_CAPABILITIES, timeout=300.0, max_bytes=200_000_000)
    if a and a["status"] == 200:
        layers = capabilities_layers(a["body"])
        log(f"  {len(layers)} layers listed")
        for name in (*GIBS_LAYERS, ICE_LAYER, *GIBS_CLOUD_LAYERS):
            log(f"  {'[exists ]' if name in layers else '[missing]'} {name}" + (f": {layers[name]}" if name in layers else ""))
        cloudy = sorted(n for n in layers if "cloud" in n.lower())
        log(f"  every layer whose name holds 'Cloud' ({len(cloudy)}):")
        for name in cloudy[:120]:
            log(f"    {name}: {layers[name]}")
    log("  GetMap, 1024 x 512, the whole Earth, per true-colour layer:")
    for layer in GIBS_LAYERS:
        for d in (date, previous_day(date)):
            url = wms_url(layer, d, (-180, -90, 180, 90), 1024, 512)
            a = get(f"{layer} {d}", url, timeout=180.0, max_bytes=20_000_000)
            if not a or a["status"] != 200:
                continue
            if not a["body"].startswith(b"\x89PNG"):
                log(f"    not a PNG: {a['body'][:300].decode('utf-8', 'replace')}")
                continue
            rgba = decode_rgba(a["body"])
            cover = cover_from_truecolour(rgba)
            seen = ~nodata(rgba)
            log(f"    {rgba.shape[1]} x {rgba.shape[0]}, file sha1 {hashlib.sha1(a['body']).hexdigest()}, "
                f"no data {area_percent(~seen):.1f}% of the sphere, derived cover where seen "
                f"{100 * float(cover[seen].mean() if seen.any() else 0):.1f}%")
    log("  GIBS documentation (the acknowledgement and data-use wording, to pin CLOUDS license and credit):")
    for url in GIBS_DOCS:
        a = get("page", url, timeout=60.0, max_bytes=5_000_000)
        if a and a["status"] == 200:
            for line in doc_lines(a["body"]):
                log(f"    > {line[:400]}")
    if commons:
        probe_commons(log)
    return 0


def probe_commons(log=print) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    log(f"== {CHANNEL} probe: Commons (check: equirectangular 2:1, white clouds on black, a stated date, the licence)")
    try:
        for page in globes.file_info(CANDIDATES["titles"]):
            globes.describe(page, log)
    except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
        log(f"  [FAIL] titles: {str(err)[:200]}")
    for words in CANDIDATES["searches"]:
        try:
            found = globes.commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "10",
                                    "srsearch": words})
            hits = [h["title"] for h in found.get("query", {}).get("search", [])]
            log(f"  Commons search '{words}': {len(hits)} files")
            for page in globes.file_info(hits) if hits else []:
                globes.describe(page, log)
        except Exception as err:  # noqa: BLE001
            log(f"  [FAIL] Commons '{words}': {str(err)[:200]}")
            if any(f"HTTP {c}" in str(err) for c in REFUSING):
                log("  Commons refused: not asked again in this probe")
                break
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="what answers: GIBS layers, a small GetMap, GIBS's docs, "
                                                             "Commons")
    parser.add_argument("--no-commons", action="store_true", help="with --probe: GIBS only")
    parser.add_argument("--trial", action="store_true", help="the whole derivation at 2048 x 1024 (--date: the "
                                                             "pinned day), numbers and pictures in the log")
    parser.add_argument("--companions", default=None,
                        help="with --trial: the companion true-colour layers, comma-separated ('none': none)")
    parser.add_argument("--ice-layer", default=None, help="with --trial: the 7-2-1 layer ('none': none)")
    parser.add_argument("--layer", default=GIBS_LAYERS[0], choices=GIBS_LAYERS, help="with --trial: the GIBS layer")
    parser.add_argument("--width", type=int, default=2048, help="with --trial: the mosaic's width (4096 at most)")
    parser.add_argument("--from-file", type=Path, help="a local equirectangular cloud picture, grey = cover (no network)")
    parser.add_argument("--from-truecolour", type=Path, help="a local true-colour mosaic to derive the cover from")
    parser.add_argument("--previous", type=Path, help="with --from-truecolour: the previous day's mosaic (fills gaps)")
    parser.add_argument("--companion", type=Path, action="append", default=[],
                        help="with --from-truecolour: a companion true-colour mosaic of the day (repeatable)")
    parser.add_argument("--swir", type=Path, help="with --from-truecolour: the day's 7-2-1 mosaic")
    parser.add_argument("--swir-previous", type=Path, help="with --from-truecolour: the previous day's 7-2-1 mosaic")
    parser.add_argument("--tiles", type=Path, help="with --from-file: the bodytiles folder holding earth/index.json")
    parser.add_argument("--date", default=None, help="the UTC day (probe, trial) or the date written for a local file")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest clouds level")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(date=args.date or PROBE_DATE, commons=not args.no_commons)
    if args.trial:
        if args.width > 4096 or args.width % 4:
            parser.error("--width: a multiple of 4, at most 4096 (a trial is small)")
        names = re.compile(r"^[A-Za-z0-9_]+$")
        comps = None if args.companions is None else tuple(
            c for c in args.companions.split(",") if c and c != "none")
        if comps and not all(names.match(c) for c in comps):
            parser.error("--companions: GIBS layer names (letters, digits, _), comma-separated")
        ice = None if args.ice_layer is None else ("" if args.ice_layer == "none" else args.ice_layer)
        if ice and not names.match(ice):
            parser.error("--ice-layer: a GIBS layer name")
        return trial(args.date or CLOUDS["date"], args.layer, args.width, companions=comps, ice_layer=ice)
    if args.tiles and (args.from_file or args.from_truecolour):
        extra = None
        if args.from_truecolour:
            cover, source, extra = local_truecolour(args.from_truecolour, args.previous, args.date or "test", None,
                                                    companions=args.companion, swir=args.swir,
                                                    swir_previous=args.swir_previous)
        else:
            data = args.from_file.read_bytes()
            img = bt.load_picture(data)
            cover, source = cover_field(img), local_source(args.from_file, data, img, args.date or "test")
        tile_clouds(cover, "earth", args.tiles, source=source, max_level=args.max_level, extra=extra)
        return 0
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
