"""JPL Solar System Dynamics APIs: request URLs and response parsers.

Three services, all read-only and unauthenticated:

* SBDB Query API   https://ssd-api.jpl.nasa.gov/doc/sbdb_query.html
  (bulk orbital elements of asteroids and comets)
* SBDB lookup API  https://ssd-api.jpl.nasa.gov/doc/sbdb.html
  (one object: elements, class, absolute magnitude)
* Horizons API     https://ssd-api.jpl.nasa.gov/doc/horizons.html
  (numerically integrated state vectors and osculating elements)

The URL builders and parsers are pure functions so the unit tests exercise
them with recorded responses and no network; `solsys_http.fetch` does the I/O.
"""
from __future__ import annotations

import json
from urllib.parse import quote, urlencode

SBDB_QUERY_ENDPOINT = "https://ssd-api.jpl.nasa.gov/sbdb_query.api"
SBDB_LOOKUP_ENDPOINT = "https://ssd-api.jpl.nasa.gov/sbdb.api"
HORIZONS_ENDPOINT = "https://ssd.jpl.nasa.gov/api/horizons.api"

# Horizons centre codes (body centres, "500@" = geocentric-style body centre).
CENTER_SUN = "500@10"
CENTER_EARTH = "500@399"

# Horizons marks the ephemeris table with these two lines.
_SOE, _EOE = "$$SOE", "$$EOE"


class JplFormatError(RuntimeError):
    """A JPL response did not have the documented shape."""


# --------------------------------------------------------------- SBDB query --

# Columns requested from the SBDB Query API. `full-prec` is essential: without
# it the API rounds elements to four or five significant figures (a = "2.766").
SBDB_FIELDS = ("spkid", "pdes", "name", "class", "neo", "a", "e", "i", "om", "w", "ma",
               "epoch", "H", "condition_code", "data_arc")


def sbdb_query_url(*, kind: str | None = None, orbit_class: str | None = None,
                   group: str | None = None, constraints: list[str] | None = None,
                   limit: int | None = None, fields: tuple[str, ...] = SBDB_FIELDS) -> str:
    """URL for one SBDB bulk query.

    kind: "a" asteroids, "c" comets. orbit_class: an SBDB class code ("TNO").
    group: "neo" or "pha". constraints: "field|OP|value" strings, ANDed.
    """
    params: dict[str, str] = {"fields": ",".join(fields), "full-prec": "true"}
    if kind:
        params["sb-kind"] = kind
    if orbit_class:
        params["sb-class"] = orbit_class
    if group:
        params["sb-group"] = group
    if constraints:
        params["sb-cdata"] = json.dumps({"AND": list(constraints)}, separators=(",", ":"))
    if limit:
        params["limit"] = str(limit)
    return SBDB_QUERY_ENDPOINT + "?" + urlencode(params, quote_via=quote)


def parse_sbdb_query(payload: bytes) -> tuple[list[dict], int]:
    """Rows of an SBDB Query response as dicts keyed by field name.

    Returns (rows, total): `total` is the number of bodies matching the query,
    which exceeds len(rows) when the request carried a limit.
    Values stay as the API gives them (strings, numbers or None).
    """
    try:
        doc = json.loads(payload)
        fields, data = doc["fields"], doc["data"]
    except (ValueError, KeyError, TypeError) as err:
        raise JplFormatError(f"SBDB query: {err}; body starts {payload[:200]!r}") from err
    rows = [dict(zip(fields, row)) for row in data]
    return rows, int(doc.get("count", len(rows)))


def sbdb_lookup_url(designation: str) -> str:
    params = {"sstr": designation, "full-prec": "true", "phys-par": "true"}
    return SBDB_LOOKUP_ENDPOINT + "?" + urlencode(params, quote_via=quote)


def parse_sbdb_lookup(payload: bytes) -> dict:
    """One SBDB lookup flattened to the same keys a query row has."""
    try:
        doc = json.loads(payload)
        obj, orbit = doc["object"], doc["orbit"]
        elements = {el["name"]: el["value"] for el in orbit["elements"]}
    except (ValueError, KeyError, TypeError) as err:
        raise JplFormatError(f"SBDB lookup: {err}; body starts {payload[:300]!r}") from err
    h_mag = next((p.get("value") for p in doc.get("phys_par") or [] if p.get("name") == "H"), None)
    return {
        "spkid": obj.get("spkid"),
        "pdes": obj.get("des"),
        "name": obj.get("shortname") or obj.get("fullname"),
        "class": (obj.get("orbit_class") or {}).get("code"),
        "neo": "Y" if obj.get("neo") else "N",
        "a": elements.get("a"), "e": elements.get("e"), "i": elements.get("i"),
        "om": elements.get("om"), "w": elements.get("w"), "ma": elements.get("ma"),
        "epoch": orbit.get("epoch"),
        "H": h_mag,
        "condition_code": orbit.get("condition_code"),
        "data_arc": orbit.get("data_arc"),
    }


# ----------------------------------------------------------------- Horizons --

def _horizons_url(command: str, ephem_type: str, center: str, ref_plane: str,
                  time_spec: dict[str, str], extra: dict[str, str]) -> str:
    params = {
        "format": "text",
        "COMMAND": f"'{command}'",
        "OBJ_DATA": "'NO'",
        "MAKE_EPHEM": "'YES'",
        "EPHEM_TYPE": f"'{ephem_type}'",
        "CENTER": f"'{center}'",
        "REF_PLANE": f"'{ref_plane}'",      # FRAME = ICRF equator, ECLIPTIC = J2000 ecliptic
        "REF_SYSTEM": "'ICRF'",
        "OUT_UNITS": "'AU-D'",
        "CSV_FORMAT": "'YES'",
    }
    params.update(time_spec)
    params.update(extra)
    return HORIZONS_ENDPOINT + "?" + urlencode(params, quote_via=quote)


def _time_list(jds: list[float], time_type: str) -> dict[str, str]:
    """Discrete epochs as Julian dates in the given time scale (TDB or UT)."""
    return {"TLIST": "'" + " ".join(f"{jd:.6f}" for jd in jds) + "'",
            "TLIST_TYPE": "'JD'", "TIME_TYPE": f"'{time_type}'"}


def _time_span(start: str, stop: str, step: str, time_type: str) -> dict[str, str]:
    return {"START_TIME": f"'{start}'", "STOP_TIME": f"'{stop}'", "STEP_SIZE": f"'{step}'",
            "TIME_TYPE": f"'{time_type}'"}


# Geometric states (no light-time or aberration): the map draws where a body
# is, not where it appears.
_VECTOR_OPTIONS = {"VEC_TABLE": "'2'", "VEC_CORR": "'NONE'", "VEC_LABELS": "'NO'"}


def horizons_vectors_url(command: str, jds: list[float], *, center: str = CENTER_SUN,
                         ref_plane: str = "FRAME", time_type: str = "TDB") -> str:
    """State vectors (AU, AU/day) at discrete Julian dates."""
    return _horizons_url(command, "VECTORS", center, ref_plane,
                         _time_list(jds, time_type), _VECTOR_OPTIONS)


def horizons_vectors_span_url(command: str, start: str, stop: str, step: str, *,
                              center: str = CENTER_SUN, ref_plane: str = "FRAME",
                              time_type: str = "TDB") -> str:
    """State vectors on a regular grid (calendar start/stop, step like '73 d')."""
    return _horizons_url(command, "VECTORS", center, ref_plane,
                         _time_span(start, stop, step, time_type), _VECTOR_OPTIONS)


def horizons_elements_url(command: str, jds: list[float]) -> str:
    """Heliocentric osculating elements, J2000 ecliptic, at discrete TDB dates."""
    return _horizons_url(command, "ELEMENTS", CENTER_SUN, "ECLIPTIC",
                         _time_list(jds, "TDB"), {})


def horizons_has_table(body: bytes) -> bool:
    """Whether a Horizons response holds an ephemeris table (not an error)."""
    return _SOE.encode() in body and _EOE.encode() in body


def _table_rows(text: str, what: str) -> list[list[str]]:
    start, end = text.find(_SOE), text.find(_EOE)
    if start < 0 or end < 0:
        # Horizons reports errors (unknown body, date outside the trajectory)
        # as plain text in place of the table; show its last lines.
        tail = " | ".join(line.strip() for line in text.strip().splitlines()[-6:])
        raise JplFormatError(f"Horizons {what}: no ephemeris table. Response ends: {tail[:600]}")
    rows = []
    for line in text[start + len(_SOE):end].splitlines():
        cells = [cell.strip() for cell in line.split(",")]
        if len(cells) > 2 and cells[0]:
            rows.append(cells)
    if not rows:
        raise JplFormatError(f"Horizons {what}: empty ephemeris table")
    return rows


def parse_horizons_vectors(text: str) -> list[tuple[float, tuple[float, float, float],
                                                    tuple[float, float, float]]]:
    """(jd, position, velocity) per epoch from a CSV vector table (VEC_TABLE 2).

    Row layout: JD, calendar date, X, Y, Z, VX, VY, VZ.
    """
    out = []
    for cells in _table_rows(text, "vectors"):
        try:
            jd = float(cells[0])
            x, y, z, vx, vy, vz = (float(c) for c in cells[2:8])
        except (ValueError, IndexError) as err:
            raise JplFormatError(f"Horizons vectors: bad row {cells[:9]}: {err}") from err
        out.append((jd, (x, y, z), (vx, vy, vz)))
    return out


def parse_horizons_elements(text: str) -> list[dict]:
    """Osculating elements per epoch from a CSV elements table.

    Row layout: JD, calendar date, EC, QR, IN, OM, W, Tp, N, MA, TA, A, AD, PR.
    Angles in degrees, distances in AU.
    """
    out = []
    for cells in _table_rows(text, "elements"):
        try:
            jd = float(cells[0])
            ec, qr, inc, om, w, _tp, _n, ma, _ta, a = (float(c) for c in cells[2:12])
        except (ValueError, IndexError) as err:
            raise JplFormatError(f"Horizons elements: bad row {cells[:14]}: {err}") from err
        out.append({"epoch": jd, "a": a, "e": ec, "q": qr, "i": inc, "om": om, "w": w, "ma": ma})
    return out
