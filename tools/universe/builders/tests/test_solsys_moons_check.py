"""solsys_moons_check.py (the moons' JPL rows and places against JPL) and the moons in the radii and poles checks: no network.

  python -m pytest tools/universe/builders/tests/test_solsys_moons_check.py -q   (from the repository root)

The page below is GENERATED from the app's own copy of JPL's rows (moons.js MOON_ELEMENTS[].table) in the
layout JPL's "Planetary Satellite Mean Elements" page has (its header row and the lines above each table as run
47551622822 printed them); it is not a copy of JPL's page. ROWS_AS_PRINTED are three raw rows from that log.
The Horizons places are tests/fixtures/universe-moons/horizons.json (a subset of that run's HV lines).
"""

import copy
import json
from pathlib import Path

from tools.universe.builders import solsys_moons_check as mc
from tools.universe.builders import solsys_poles_check as pc
from tools.universe.builders.solsys_radii_check import app_bodies

FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "universe-moons" / "horizons.json"
HEAD_LAPLACE = ("Satellite", "Code", "a (km)", "e", "ω (deg)", "M (deg)", "i (deg)", "node (deg)", "P (days)", "P apsis (yr)",
                "P node (yr)", "R.A. (deg)", "Dec. (deg)", "Tilt (deg)", "Ref.")
KEYS = ("a", "e", "w", "M", "i", "node", "P", "Papsis", "Pnode", "ra", "dec", "tilt")
FRAME_WORDS = {"laplace": "mean orbital elements referred to the local Laplace planes", "equatorial": "mean equatorial orbital elements"}
# Run 47551622822, as printed ("ROW  t1:", "ROW  t13:", "ROW  t19:").
ROWS_AS_PRINTED = {
    "phobos": "Phobos | 401 | 9375. | 0.015 | 216.3 | 189.7 | 1.1 | 169.2 | 0.3187 | 1.1 | 2.3 | 317.7 | 52.9 | 0.0 | 7",
    "miranda": "Miranda | 705 | 129846. | 0.001 | 154.8 | 73.0 | 4.4 | 100.9 | 1.413479 | 8.939 | 17.787 | 45",
    "charon": "Charon | 901 | 19600. | 0.000 | 0.0 | 304.1 | 0.0 | 0.0 | 6.387222 | - | - | 6",
}


def _num(v):
    return "-" if v is None else repr(v)


def page_from(app, tweak=None):
    """One table per (ephemeris, frame, epoch), each under the lines JPL prints above its tables."""
    groups = {}
    for el in app:
        t = dict(el["table"])
        if tweak:
            tweak(el["id"], t)
        groups.setdefault((t["ephemeris"], t["frame"], t["epoch"]), []).append((el["id"], t))
    out = ["<html><body><script>var x = 1;</script>"]
    for (eph, frame, epoch), rows in groups.items():
        laplace = frame == "laplace"
        head = HEAD_LAPLACE if laplace else HEAD_LAPLACE[:11] + ("Ref.",)
        keys = KEYS if laplace else KEYS[:9]
        out.append(f"<p>{FRAME_WORDS[frame]}</p><p>Epoch: {epoch}</p><p>Ephemeris:</p><p>{eph}</p><p>[ table legend ]</p><table>")
        out.append("<tr>" + "".join(f"<th>{h}</th>" for h in head) + "</tr>")
        for mid, t in rows:
            cells = [mid.capitalize(), "000"] + [_num(t.get(k)) for k in keys] + ["9"]
            out.append("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>")
        out.append("</table>")
    return "\n".join(out + ["</body></html>"])


def test_page_parsed_by_its_header_names_and_the_lines_above_each_table():
    app = mc.app_moons()
    parsed = mc.parse_page(page_from(app))
    assert {el["id"] for el in app} <= set(parsed)
    assert parsed["phobos"] == {**{k: v for k, v in next(e for e in app if e["id"] == "phobos")["table"].items()}}
    assert parsed["charon"]["Papsis"] is None and parsed["charon"]["frame"] == "equatorial" and parsed["charon"]["ephemeris"] == "PLU060"
    assert "ra" not in parsed["miranda"], "an equatorial table has no pole columns"


def test_rows_as_jpl_prints_them():
    head = "<tr>" + "".join(f"<th>{h}</th>" for h in HEAD_LAPLACE) + "</tr>"
    head_eq = "<tr>" + "".join(f"<th>{h}</th>" for h in HEAD_LAPLACE[:11] + ("Ref.",)) + "</tr>"
    row = lambda s: "<tr>" + "".join(f"<td>{c}</td>" for c in s.split(" | ")) + "</tr>"
    page = ("<p>mean orbital elements referred to the local Laplace planes</p><p>Epoch: 2000-01-01.5 TDB</p><p>Ephemeris:</p>"
            f"<p>MAR099</p><p>[ table legend ]</p><table>{head}{row(ROWS_AS_PRINTED['phobos'])}</table>"
            "<p>mean equatorial orbital elements</p><p>Epoch: 2000-01-01.5 TDB</p><p>Ephemeris:</p><p>URA182</p><p>[ table legend ]</p>"
            f"<table>{head_eq}{row(ROWS_AS_PRINTED['miranda'])}</table>"
            "<p>mean equatorial orbital elements</p><p>Epoch: 2000-01-01.5 TDB</p><p>Ephemeris:</p><p>PLU060</p><p>[ table legend ]</p>"
            f"<table>{head_eq}{row(ROWS_AS_PRINTED['charon'])}</table>")
    parsed = mc.parse_page(page)
    assert parsed["phobos"]["a"] == 9375.0 and parsed["phobos"]["w"] == 216.3 and parsed["phobos"]["tilt"] == 0.0
    assert parsed["phobos"]["frame"] == "laplace" and parsed["phobos"]["ephemeris"] == "MAR099"
    assert parsed["miranda"]["Pnode"] == 17.787 and parsed["miranda"]["frame"] == "equatorial"
    assert parsed["charon"]["Pnode"] is None, 'JPL\'s "-" is no number'
    app = [el for el in mc.app_moons() if el["id"] in ROWS_AS_PRINTED]
    rows = mc.compare_elements(app, parsed)
    assert {r["verdict"] for r in rows} <= {"PASS", "NONE"}, [r for r in rows if r["verdict"] not in ("PASS", "NONE")]


def test_every_value_compared_and_a_wrong_digit_fails():
    app = mc.app_moons()
    rows = mc.compare_elements(app, mc.parse_page(page_from(app)))
    assert {r["verdict"] for r in rows} <= {"PASS", "NONE"}
    assert {r["field"] for r in rows if r["moon"] == "io"} >= {"a", "P", "Papsis", "plane ra", "plane dec", "epoch", "frame"}

    def wrong(moon, t):
        if moon == "europa":
            t["M"] = t["M"] + 0.1
            t["epoch"] = "2025-01-01.0 TDB"
        if moon == "titan":
            t["Pnode"] = 687.371
    rows = mc.compare_elements(app, mc.parse_page(page_from(app, wrong)))
    bad = {(r["moon"], r["field"]) for r in rows if r["verdict"] == "FAIL"}
    assert bad == {("europa", "M"), ("europa", "epoch"), ("titan", "Pnode")}, bad
    assert all(r["verdict"] == "MISSING" for r in mc.compare_elements(app, {})), "a moon not on the page fails"


def test_positions_compared_by_angle_and_distance():
    angle, dist = mc.compare_position([1000.0, 0.0, 0.0], [0.0, 1010.0, 0.0])
    assert abs(angle - 90) < 1e-9 and abs(dist - (1 - 1000 / 1010)) < 1e-12
    off = mc.app_offsets_km({"io": [2451545.0, 2461379.5]})
    io = off["io"]
    assert len(io) == 2 and 415000 < sum(x * x for x in io[0]) ** 0.5 < 425000, "the app's Io, km from Jupiter"
    el = {"worstDeg": 1.2}
    assert mc.judge_place(el, 1.2, 0.0) and not mc.judge_place(el, 1.3, 0.0) and not mc.judge_place(el, 0.1, 0.03)


def test_offline_run_against_the_horizons_fixture(tmp_path, monkeypatch, capsys):
    """The whole check, with Horizons answered from the fixture (run 47551622822's places): every moon within its card."""
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path))
    places = json.loads(FIXTURE.read_text())["places"]
    table = {m: {round(r[0], 4): r[1:] for r in rows} for m, rows in places.items()}
    monkeypatch.setattr(mc, "horizons_offsets_km", lambda moon, parent, jds: [table[moon][round(jd, 4)] for jd in jds])
    monkeypatch.setattr(mc, "horizons_series_km", lambda moon, parent, p: sorted(table[moon].items()))
    page = tmp_path / "sep.html"
    page.write_text(page_from(mc.app_moons()), encoding="utf-8")
    assert mc.main(["--from-file", str(page), "--series"]) == 0
    out = capsys.readouterr().out
    assert "PASS    io        a" in out and "agree with JPL" in out and "places 1990-2050: worst" in out
    assert (tmp_path / "solsys_moons_check.json").exists()
    # A card that understates: the check fails.
    real = mc.app_moons()
    monkeypatch.setattr(mc, "app_moons", lambda: [{**el, "worstDeg": 0.001} if el["id"] == "miranda" else el for el in real])
    assert mc.main(["--from-file", str(page), "--series"]) == 1
    assert "FAIL    miranda" in capsys.readouterr().out
    assert mc.main(["--from-file", str(page), "--probe"]) == 0


def test_moons_are_in_the_radii_and_poles_checks():
    bodies = app_bodies()
    moons = [b for b in bodies if b.get("synchronous")]
    assert len(moons) == 20 and {b["id"] for b in moons} >= {"io", "titan", "triton", "charon", "phobos"}
    assert all(b["horizonsId"] and b["shapeKm"][0] >= b["shapeKm"][1] >= b["shapeKm"][2] for b in moons)


PHOBOS_KERNEL = r"""
\begindata
   BODY4_MAX_PHASE_DEGREE = 2
   BODY4_NUT_PREC_ANGLES  = ( 190.72646643  15917.10818695  0.
                              21.46892470   31834.27934054  0.
                              169.51        -0.0465         0.0 )
   BODY401_POLE_RA        = ( 317.67071657  -0.10844326  0. )
   BODY401_POLE_DEC       = (  52.88627266  -0.06134706  0. )
   BODY401_PM             = (  35.18774440  1128.84475928  12.72192797D-9 )
   BODY401_NUT_PREC_RA    = ( -1.78428399  0.02212824  0. )
   BODY401_NUT_PREC_DEC   = ( -1.07516537  0.00668626  0. )
   BODY401_NUT_PREC_PM    = (  1.42421769 -0.02273783  -1.143 )
   BODY401_RADII          = ( 13.0  11.4  9.1 )
\begintext
"""


def test_a_synchronous_triaxial_moon_in_the_poles_check():
    phobos = next(b for b in app_bodies() if b["id"] == "phobos")
    model = pc.kernel_model(pc.parse_kernel(PHOBOS_KERNEL), 401)
    assert pc.compare(phobos, model) == [], "three radii one by one; W's quadratic and periodic terms not bound (synchronous)"
    wrong = copy.deepcopy(phobos)
    wrong["shapeKm"] = [13.0, 9.1, 11.4]
    assert any(p.startswith("b ") for p in pc.compare(wrong, model)), "b and c swapped fails"
    wrong = copy.deepcopy(phobos)
    wrong["rotation"]["delta0"][0] = 52.89
    assert pc.compare(wrong, model), "a wrong pole fails"
    wrong = copy.deepcopy(phobos)
    del wrong["synchronous"]
    assert any("quadratic" in p for p in pc.compare(wrong, model)), "a body that is not synchronous is held to W's terms"


# ---- v167: Horizons' rows matched by date; the page dumped raw; the radii's other wordings ----

HORIZONS_OUT_OF_ORDER = """header
$$SOE
2447892.500000000, A.D. 1990-Jan-01 00:00:00.0000, 1.0E-03, 0.0E+00, 0.0E+00, 0, 0, 0,
2451545.000000000, A.D. 2000-Jan-01 12:00:00.0000, 0.0E+00, 2.0E-03, 0.0E+00, 0, 0, 0,
2461379.500000000, A.D. 2026-Dec-05 00:00:00.0000, 0.0E+00, 0.0E+00, 3.0E-03, 0, 0, 0,
$$EOE
"""


def test_horizons_rows_matched_to_the_epochs_by_date(monkeypatch):
    # Horizons answers a TLIST in time order: v165's check zipped the rows in the order asked (J2000 first)
    # and so compared the app's J2000 place with Horizons' 1990 one.
    monkeypatch.setattr(mc.http, "fetch", lambda *a, **k: HORIZONS_OUT_OF_ORDER.encode())
    got = mc.horizons_offsets_km("io", "jupiter", (2451545.0, 2447892.5, 2461379.5))
    assert [max(range(3), key=lambda k: abs(v[k])) for v in got] == [1, 0, 2], "each epoch gets its own row"
    assert abs(got[0][1] - 2e-3 * mc.AU_KM) < 1e-6
    try:
        mc.horizons_offsets_km("io", "jupiter", (2451545.0, 2469807.5))
    except mc.jpl.JplFormatError as err:
        assert "2469807.5" in str(err)
    else:
        raise AssertionError("an epoch Horizons did not answer fails")


def test_page_dump_prints_raw_rows_and_text(capsys):
    page = ("<html><body><script>x()</script><h3>Saturnian satellites</h3><p>Epoch 2000 Jan. 1.5 TDB; Laplace plane</p>"
            "<table><tr><th>Sat.</th><th>a</th></tr><tr><td>Mimas</td><td>185539</td></tr>"
            "<tr><td>Pan</td><td>133584</td></tr></table></body></html>")
    mc.dump_page(page, {"mimas"})
    out = capsys.readouterr().out
    assert "| Epoch 2000 Jan. 1.5 TDB; Laplace plane" in out and "x()" not in out
    assert "HEAD t0: Sat. | a" in out and "ROW  t0: Mimas | 185539" in out
    assert "ANY  t0: Pan | 133584" in out, "a small table is printed whole (a legend)"


def test_radius_in_every_wording_horizons_uses():
    from tools.universe.builders.solsys_radii_check import parse_radius, compare, axes_note
    assert parse_radius("  Mean radius (km)       = 1821.49           Density")["km"] == 1821.49
    bare = parse_radius("  Radius (km)             = 235.8+-0.7      Density (g cm^-3)   = 1.20")
    assert bare["km"] == 235.8 and bare["how"] == "radius"
    axes = parse_radius(" Mass x10^20 (kg)= 1.08   Radius (km) = 13.0x11.4x9.1")
    assert axes["axes"] == [13.0, 11.4, 9.1] and abs(axes["km"] - 11.048) < 1e-3
    assert parse_radius("  Equatorial radius (km) = 5\n  Polar radius (km) = 4")["km"] is None
    phobos = {"radiusKm": 11.08, "shapeKm": [13.0, 11.4, 9.1]}
    assert compare(phobos, axes) and not compare({**phobos, "radiusKm": 11.2}, axes), "the mean radius is what is held"
    assert axes_note(phobos, axes) == "  axes agree"
    # v168: run 47551792829's Phobos, a newer solution than pck00011's (which is drawn): listed, not failed.
    newer = parse_radius("  Radius (km)             = 13.1 x11.1 x9.3 Density (g cm^-3)   =  1.90 +- 0.08")
    assert newer["axes"] == [13.1, 11.1, 9.3] and compare(phobos, newer) and "INFO axes" in axes_note(phobos, newer)
