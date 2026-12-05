"""solsys_moons_check.py (the moons' elements and places against JPL) and the moons in the radii and poles checks: no network.

  python -m pytest tools/universe/builders/tests/test_solsys_moons_check.py -q   (from the repository root)

The page below is GENERATED from the app's own table (moons.js) in a layout like JPL's
"Planetary Satellite Mean Elements" page as far as it is known here (to verify with --probe
on a runner); it is not a copy of JPL's page, and nothing here checks the app's numbers
against JPL: that is the runner's job.
"""

import copy

from tools.universe.builders import solsys_moons_check as mc
from tools.universe.builders import solsys_poles_check as pc
from tools.universe.builders.solsys_radii_check import app_bodies

COLUMNS = ("a", "e", "w", "M", "i", "node", "n", "P", "Pw", "Pnode", "ra", "dec")
HEAD = ("Sat.", "a (km)", "e", "ω", "M (deg)", "i (deg)", "node (deg)", "n (deg/day)", "P (days)", "Pw (yr)", "Pnode (yr)", "R.A.", "Dec.")


def page_from(app, tweak=None):
    rows = ["<html><body><table>", "<tr>" + "".join(f"<th>{h}</th>" for h in HEAD) + "</tr>"]
    for el in app:
        vals = {"ra": el["plane"]["raDeg"], "dec": el["plane"]["decDeg"],
                **{k: el.get(mc.APP_FIELD[k]) for k in COLUMNS if k in mc.APP_FIELD}}
        if tweak:
            tweak(el["id"], vals)
        cells = [f"{el['id'].capitalize()} (X{len(rows)})"] + ["" if vals[k] is None else repr(vals[k]) for k in COLUMNS]
        rows.append("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>")
    return "\n".join(rows + ["</table></body></html>"])


def test_page_parsed_by_its_header_names():
    app = mc.app_moons()
    parsed = mc.parse_page(page_from(app))
    assert {el["id"] for el in app} <= set(parsed), "every moon's row found by its name's first word"
    io = next(el for el in app if el["id"] == "io")
    assert parsed["io"]["a"] == io["aKm"] and parsed["io"]["w"] == io["periDeg"], "omega heads the argument of periapsis"
    assert parsed["io"]["ra"] == io["plane"]["raDeg"]
    assert "Pw" not in parsed["tethys"], "an empty cell is no number"


def test_every_number_compared_and_a_wrong_digit_fails():
    app = mc.app_moons()
    rows = mc.compare_elements(app, mc.parse_page(page_from(app)))
    assert {r["verdict"] for r in rows} <= {"PASS", "NONE"}
    assert not [r for r in rows if r["verdict"] == "MISSING" and r["app"] is not None]
    charon = [r["field"] for r in rows if r["moon"] == "charon"]
    assert charon == ["a", "P"], "Charon is placed by Pluto's meridian: only a and P"

    def wrong(moon, vals):
        if moon == "europa":
            vals["M"] = vals["M"] + 1.0
            vals["a"] = vals["a"] * 1.01
        if moon == "titan":
            vals["Pw"] = 703.0
    rows = mc.compare_elements(app, mc.parse_page(page_from(app, wrong)))
    bad = {(r["moon"], r["field"]) for r in rows if r["verdict"] == "FAIL"}
    assert bad == {("europa", "M"), ("europa", "a")}, bad
    info = [r for r in rows if r["moon"] == "titan" and r["field"] == "Pw"][0]
    assert info["verdict"] == "INFO" and info["jpl"] == 703.0, "a period the app leaves out is listed with JPL's value"
    missing = mc.compare_elements(app, {})
    assert all(r["verdict"] == "MISSING" for r in missing), "a moon not on the page fails"


def test_positions_compared_by_angle_and_distance():
    angle, dist = mc.compare_position([1000.0, 0.0, 0.0], [0.0, 1010.0, 0.0])
    assert abs(angle - 90) < 1e-9 and abs(dist - (1 - 1000 / 1010)) < 1e-12
    off = mc.app_offsets_km((2451545.0, 2461379.5))
    io = off["io"]
    assert len(io) == 2 and 415000 < sum(x * x for x in io[0]) ** 0.5 < 425000, "the app's Io, km from Jupiter"


def test_offline_run_from_a_file(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path))
    page = tmp_path / "sep.html"
    page.write_text(page_from(mc.app_moons()), encoding="utf-8")
    assert mc.main(["--from-file", str(page), "--no-horizons"]) == 0
    out = capsys.readouterr().out
    assert "PASS    io        a" in out and "agree with JPL" in out
    assert (tmp_path / "solsys_moons_check.json").exists()
    assert mc.main(["--from-file", str(page), "--probe"]) == 0
    assert "the app's moons not found on the page: none" in capsys.readouterr().out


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
