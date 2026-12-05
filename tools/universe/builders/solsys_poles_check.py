#!/usr/bin/env python3
"""Are the map's body shapes and frames right? js/universe/bodies.js against NAIF.

bodies.js gives each body its equatorial and polar radii (a, c) and its IAU
rotation model (Archinal et al. 2018): the north pole's right ascension and
declination (constant + rate per Julian century), the prime meridian W
(constant + rate per day) and the few periodic terms the app keeps. This
reads NAIF's generic planetary constants kernel pck00011.tpc (the same IAU
report, machine-readable; parsed as text, no SPICE) and compares, body by body:

  a with the mean of the kernel's two equatorial radii, c with its polar radius,
      within RADIUS_TOLERANCE (relative);
  the pole's and W's constants within ANGLE_TOL_DEG, the pole's rates within
      POLE_RATE_TOL (degrees per century), W's rate within W_RATE_TOL (degrees
      per day); every quadratic coefficient the app leaves out must be zero;
  each periodic term the app keeps with the kernel's term of the same angle
      (phase and rate) within ANGLE_TOL_DEG of amplitude;
  the terms the app leaves out: their amplitudes may add up to at most
      DROPPED_MAX_DEG for each of alpha0, delta0 and W, the bound the app states.

Every body must be found and agree, or the run fails. The Moon (rotation null:
it keeps its own frame) is compared for its radii only.

The planets' moons (bodies.js MOON_BODIES, `synchronous`: drawn turning once
per orbit, longitude 0 toward the parent; moons.js) are compared the same way
for the pole (constant, rate, kept terms, the bound on the terms left out) and
for W's constant and rate, the IAU's own statement of their turn (moons.js's
unit tests: W's rate is the mean motion, synchronous). W's periodic and
quadratic terms are not drawn and not bound: what they add up to is listed in
the row (w_left_out_deg). Their three radii (shapeKm: a, b, c) are compared one
by one with the kernel's three. A refusal by the server
(HTTP 403, 429, 503 ...) is reported and ends the run: it is not worked around.

  PYTHONPATH=. python tools/universe/builders/solsys_poles_check.py
Standard library only (Node reads the JS file).
"""
from __future__ import annotations

import re
import sys

from tools.universe.builders import solsys_http as http
from tools.universe.builders.solsys_adapter import out_dir, write_json
from tools.universe.builders.solsys_radii_check import app_bodies

PCK_URL = "https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc"
# The Sun's nominal radius (IAU 2015 B3, 695,700 km) against an older 696,000 km is 0.04%;
# a wrong digit, a swapped a and c (Saturn 10%, Earth 0.3%) is far more.
RADIUS_TOLERANCE = 0.001
ANGLE_TOL_DEG = 1e-4
POLE_RATE_TOL = 1e-4
W_RATE_TOL = 1e-8
DROPPED_MAX_DEG = 0.1

_ASSIGN = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)\s*(\+?=)\s*")
_NUMBER = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[EeDd][+-]?\d+)?")


def _data_text(text: str) -> str:
    """Only what lies between \\begindata and \\begintext markers is data."""
    out, on = [], False
    for line in text.splitlines():
        marker = line.strip()
        if marker == "\\begindata":
            on = True
        elif marker == "\\begintext":
            on = False
        elif on:
            out.append(line)
    return "\n".join(out)


def _values(raw: str) -> list:
    """Numbers as floats (D exponents allowed), quoted strings and @dates as strings."""
    vals, i = [], 0
    while i < len(raw):
        ch = raw[i]
        if ch in " \t\r\n,":
            i += 1
        elif ch == "'":
            j = i + 1
            while True:
                j = raw.index("'", j)
                if raw[j + 1:j + 2] == "'":
                    j += 2
                    continue
                break
            vals.append(raw[i + 1:j].replace("''", "'"))
            i = j + 1
        else:
            m = _NUMBER.match(raw, i)
            if m:
                vals.append(float(m.group(0).replace("D", "E").replace("d", "e")))
                i = m.end()
            else:
                j = i
                while j < len(raw) and raw[j] not in " \t\r\n,":
                    j += 1
                vals.append(raw[i:j])
                i = j
    return vals


def parse_kernel(text: str) -> dict[str, list]:
    """A text kernel's variables: name -> list of values (`+=` appends)."""
    data, out, pos = _data_text(text), {}, 0
    while True:
        m = _ASSIGN.search(data, pos)
        if not m:
            return out
        name, op, start = m.group(1), m.group(2), m.end()
        if data[start:start + 1] == "(":
            end = data.index(")", start)
            vals, pos = _values(data[start + 1:end]), end + 1
        else:
            nxt = _ASSIGN.search(data, start)
            end = nxt.start() if nxt else len(data)
            vals, pos = _values(data[start:end]), end
        out[name] = (out.get(name, []) if op == "+=" else []) + vals


def _pad3(values: list) -> list:
    return (list(values) + [0.0, 0.0, 0.0])[:3]


def kernel_model(kv: dict[str, list], naif_id: int) -> dict | None:
    """One body's radii and rotation model as the kernel states them, or None if absent."""
    radii = kv.get(f"BODY{naif_id}_RADII")
    if not radii:
        return None
    model = {"radii": radii[:3]}
    pole_ra, pole_dec, pm = (kv.get(f"BODY{naif_id}_{k}") for k in ("POLE_RA", "POLE_DEC", "PM"))
    if pole_ra and pole_dec and pm:
        model.update(alpha0=_pad3(pole_ra), delta0=_pad3(pole_dec), w=_pad3(pm))
        system = naif_id // 100 if naif_id >= 100 else naif_id
        degree = int(kv.get(f"BODY{system}_MAX_PHASE_DEGREE", [1])[0])
        flat = kv.get(f"BODY{system}_NUT_PREC_ANGLES", [])
        angles = [tuple(flat[k:k + degree + 1]) for k in range(0, len(flat), degree + 1)]
        model["angles"] = angles
        for key, var in (("alpha0", "NUT_PREC_RA"), ("delta0", "NUT_PREC_DEC"), ("w", "NUT_PREC_PM")):
            model[f"{key}_terms"] = list(kv.get(f"BODY{naif_id}_{var}", []))
    return model


def compare(body: dict, model: dict | None) -> list[str]:
    """Every disagreement between the app's body and the kernel's, in words; empty when all agree."""
    if model is None:
        return ["not in the kernel"]
    bad = []
    r = model["radii"]
    shape = body.get("shapeKm")
    pairs = (tuple(zip("abc", shape, r[:3])) if shape
             else (("a", body["equatorialRadiusKm"], (r[0] + r[1]) / 2), ("c", body["polarRadiusKm"], r[2])))
    for label, mine, theirs in pairs:
        if abs(mine / theirs - 1) > RADIUS_TOLERANCE:
            bad.append(f"{label} {mine} km, kernel {theirs} km")
    rot = body.get("rotation")
    if rot is None:
        return bad
    if "alpha0" not in model:
        return bad + ["no rotation model in the kernel"]
    for key, rate_tol in (("alpha0", POLE_RATE_TOL), ("delta0", POLE_RATE_TOL), ("w", W_RATE_TOL)):
        mine, theirs = rot[key], model[key]
        if abs(mine[0] - theirs[0]) > ANGLE_TOL_DEG:
            bad.append(f"{key} constant {mine[0]}, kernel {theirs[0]}")
        if abs(mine[1] - theirs[1]) > rate_tol:
            bad.append(f"{key} rate {mine[1]}, kernel {theirs[1]}")
        synchronous_w = key == "w" and bool(body.get("synchronous"))
        if theirs[2] != 0 and not synchronous_w:
            bad.append(f"{key} has a quadratic term {theirs[2]} the app leaves out")
        kept = (rot.get("periodic") or {}).get(key, [])
        coeffs, used = model[f"{key}_terms"], set()
        for amp, phase, rate in kept:
            match = [k for k, ang in enumerate(model["angles"]) if k < len(coeffs) and len(ang) >= 2
                     and abs((ang[0] - phase + 180) % 360 - 180) <= ANGLE_TOL_DEG and abs(ang[1] - rate) <= POLE_RATE_TOL
                     and abs(coeffs[k] - amp) <= ANGLE_TOL_DEG]
            if match:
                used.add(match[0])
            else:
                bad.append(f"{key} term {amp} x ({phase} + {rate} T) not in the kernel")
        dropped = sum(abs(c) for k, c in enumerate(coeffs) if k not in used)
        if dropped > DROPPED_MAX_DEG and not synchronous_w:
            bad.append(f"{key}: the terms left out add up to {dropped:.4f} degrees (> {DROPPED_MAX_DEG})")
    return bad


def main() -> int:
    try:
        text = http.fetch(PCK_URL, "naif-pck00011", max_age_hours=None,
                          accept=lambda b: b"\\begindata" in b).decode("utf-8", "replace")
    except http.FetchError as err:
        print(f"NAIF did not serve the kernel; not retried further: {err}")
        return 2
    kv = parse_kernel(text)
    if not kv:
        print(f"no data in what {PCK_URL} returned (first bytes: {text[:200]!r})")
        return 2
    rows, failures = [], []
    for body in app_bodies():
        model = kernel_model(kv, int(body["horizonsId"]))
        bad = compare(body, model)
        row = {"id": body["id"], "ok": not bad, "problems": bad,
               "kernel": {k: v for k, v in (model or {}).items() if k != "angles"}}
        if body.get("synchronous") and model and "w_terms" in model:
            row["w_left_out_deg"] = round(sum(abs(c) for c in model["w_terms"]), 4)
        rows.append(row)
        frame = ("radii only (own frame)" if body.get("rotation") is None
                 else "a, b, c, pole, W (synchronous)" if body.get("synchronous") else "radii, pole, W")
        print(f"  {'ok  ' if not bad else 'FAIL'} {body['name']:<9} {frame}" + ("" if not bad else ": " + "; ".join(bad)))
        if bad:
            failures.append(body["id"])
    write_json(out_dir() / "solsys_poles_check.json", {
        "kernel": PCK_URL, "radius_tolerance": RADIUS_TOLERANCE, "angle_tol_deg": ANGLE_TOL_DEG,
        "pole_rate_tol_deg_per_century": POLE_RATE_TOL, "w_rate_tol_deg_per_day": W_RATE_TOL,
        "dropped_max_deg": DROPPED_MAX_DEG, "bodies": rows})
    if failures:
        print(f"FAILED: {', '.join(failures)}")
        return 1
    print(f"all {len(rows)} bodies agree with {PCK_URL.rsplit('/', 1)[-1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
