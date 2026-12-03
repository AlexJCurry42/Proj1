"""Load and check `solsys_facts.json`, the Solar System reference facts.

The JSON is hand-curated: radii, tilts, rings, belt and heliosphere extents,
the Oort cloud's theoretical range, scale anchors. The rule this module
enforces is the one the app depends on to draw measured things as measured and
schematic things as schematic: every number has a `status` and a `source`,
declared by its own object or its nearest enclosing one.

Standard library only.
"""
from __future__ import annotations

import json
from pathlib import Path

FACTS_PATH = Path(__file__).with_name("solsys_facts.json")

# Top-level sections that hold facts (the others describe the file itself).
# Demo scope: only the constants are in the file until the other sections are
# checked against their sources (see the file's how_to_read).
DATA_SECTIONS = ("constants",)
# A number's unit is in its key, unless its object has a sibling `unit`.
UNIT_SUFFIXES = ("_km", "_au", "_deg", "_hours", "_days", "_s", "_ly", "_per_s", "_per_ly", "_ratio")


def load() -> dict:
    return json.loads(FACTS_PATH.read_text(encoding="utf-8"))


def problems(doc: dict) -> list[str]:
    """Every breach of the status/source/unit rule, as readable sentences."""
    found: list[str] = []
    statuses, sources = set(doc.get("status_values", {})), set(doc.get("sources", {}))

    def walk(node, path: str, status: str | None, source: str | None) -> None:
        if isinstance(node, dict):
            status, source = node.get("status", status), node.get("source", source)
            if "status" in node and node["status"] not in statuses:
                found.append(f"{path}: unknown status {node['status']!r}")
            if "source" in node and node["source"] not in sources:
                found.append(f"{path}: unknown source {node['source']!r}")
            for key, value in node.items():
                numbers = value if isinstance(value, list) else [value]
                if all(isinstance(n, (int, float)) and not isinstance(n, bool) for n in numbers) and numbers:
                    if status is None or source is None:
                        found.append(f"{path}.{key}: a number without a status and a source")
                    if not key.endswith(UNIT_SUFFIXES) and "unit" not in node:
                        found.append(f"{path}.{key}: a number without a unit")
                else:
                    walk(value, f"{path}.{key}", status, source)
        elif isinstance(node, list):
            for index, value in enumerate(node):
                walk(value, f"{path}[{index}]", status, source)

    for section in DATA_SECTIONS:
        if section not in doc:
            found.append(f"missing section {section!r}")
        else:
            walk(doc[section], section, None, None)
    return found


def boundary_crossings(spacecraft_name: str) -> list[dict]:
    """The published termination-shock and heliopause crossings of one spacecraft."""
    heliosphere = load().get("heliosphere")
    out = []
    if heliosphere is None:
        return out   # removed until checked against the papers (deferred)
    for boundary in ("termination_shock", "heliopause"):
        for crossing in heliosphere[boundary]["crossings"]:
            if crossing["spacecraft"] == spacecraft_name:
                out.append(dict(crossing, boundary=boundary))
    return out
