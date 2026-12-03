"""Build landmarks.json: record holders and famous objects
(DATA-DESIGN.md 7.1, CONTRACT-UPDATES.md U6), from tools/universe/curated/landmarks.json.

Run from the repository root (needs the network, so on the dev runner):

    python tools/universe/builders/landmarks.py

Every position and redshift is checked on the run: positions and redshifts
come from NASA/IPAC NED's answer for the object's name, or a position from
the object's designation; a literature redshift or distance is used only when
the cited paper's arXiv abstract states it. An entry whose checks fail is left
out and listed. Output goes to $UNIVERSE_OUT (default out).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

if __package__ in (None, ""):          # run as a script: make the repo importable
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.universe.builders import clusters_sources as net  # noqa: E402
from tools.universe.builders import landmarks_adapter as adapter  # noqa: E402

CURATED = Path(__file__).resolve().parents[1] / "curated" / "landmarks.json"
NED_LOOKUP = "https://ned.ipac.caltech.edu/srs/ObjectLookup"
ARXIV_API = "https://export.arxiv.org/api/query?id_list="
ARXIV_HTML = "https://arxiv.org/html/"
ARXIV_PAUSE_S = 3.0                   # arXiv API terms: one request every 3 s
NED_FOUND = 3                          # ObjectLookup ResultCode for a known object
ATOM = {"a": "http://www.w3.org/2005/Atom"}
BLURB_MAX = 200                        # DATA-DESIGN.md A7
# How far NED may sit from the catalogue cluster a landmark labels.
CLUSTER_NED_ARCMIN = 15.0
CLUSTER_NED_DZ = 0.003
LICENSE = "CC0 (curated facts with references); positions from NED (NASA/IPAC)"
BUILD_ID = os.environ.get("UNIVERSE_BUILD", "u-00000000-0000000")
NED_ACK = ("This research has made use of the NASA/IPAC Extragalactic Database (NED), which is "
           "funded by the National Aeronautics and Space Administration and operated by the "
           "California Institute of Technology.")
ACCURACY = ("Famous and record-holding objects. Positions and redshifts were checked against "
            "NED and the discovery papers; distances follow from the redshift. Records are as "
            "of 3 December 2026 and change as new discoveries are confirmed.")


def ned_lookup(name: str, cache: Path) -> dict | None:
    """NED's preferred record for `name`: {name, ra, dec, z, type}, or None."""
    body = urllib.parse.urlencode({"json": json.dumps({"name": {"v": name}})}).encode()
    path = net.download(NED_LOOKUP, cache, data=body,
                        cache_name="ned_" + re.sub(r"[^A-Za-z0-9]+", "_", name) + ".json")
    answer = json.loads(path.read_text())
    preferred = answer.get("Preferred") or {}
    position = preferred.get("Position") or {}
    if answer.get("ResultCode") != NED_FOUND or "RA" not in position:
        print(f"    NED: no object for {name!r}: {json.dumps(answer)[:300]}")
        return None
    redshift = (preferred.get("Redshift") or {}).get("Value")
    return {"name": preferred.get("Name"), "ra": float(position["RA"]),
            "dec": float(position["Dec"]),
            "z": float(redshift) if redshift not in (None, "") else None,
            "type": (preferred.get("ObjType") or {}).get("Value"),
            "z_record": preferred.get("Redshift")}


def arxiv_abstract(identifier: str, cache: Path) -> dict | None:
    """Title, first author, journal reference and abstract text from arXiv."""
    cache_name = "arxiv_" + identifier.replace("/", "_") + ".xml"
    fresh = not (cache / cache_name).exists()
    path = net.download(ARXIV_API + identifier, cache, cache_name=cache_name)
    if fresh:
        time.sleep(ARXIV_PAUSE_S)
    entry = ET.fromstring(path.read_bytes()).find("a:entry", ATOM)
    if entry is None or entry.find("a:summary", ATOM) is None:
        return None

    def text(tag):
        node = entry.find(tag, ATOM)
        return " ".join(node.text.split()) if node is not None and node.text else ""
    journal = entry.find("{http://arxiv.org/schemas/atom}journal_ref")
    return {"title": text("a:title"), "author": text("a:author/a:name"),
            "journal": journal.text.strip() if journal is not None and journal.text else "",
            "abstract": text("a:summary")}


def from_designation(designation: str) -> tuple:
    """(ra, dec) in degrees read from a J2000 designation: 'J0313-1806'
    (hhmm+ddmm, truncated, good to about 1 arcmin) or a decimal one such as
    'JADES-GS+53.08294-27.85563'."""
    decimal = re.search(r"([+-]?\d+\.\d+)([+-]\d+\.\d+)$", designation)
    if decimal:
        return float(decimal.group(1)), float(decimal.group(2))
    match = re.search(r"J(\d{2})(\d{2})(\d*\.?\d*)([+-])(\d{2})(\d{2})(\d*\.?\d*)$", designation)
    if not match:
        raise ValueError(f"cannot read a position from {designation!r}")
    hh, mm, ss, sign, dd, dm, ds = match.groups()
    ra = 15.0 * (int(hh) + int(mm) / 60 + (float(ss) if ss else 0.0) / 3600)
    dec = int(dd) + int(dm) / 60 + (float(ds) if ds else 0.0) / 3600
    return ra, -dec if sign == "-" else dec


def abstract_states(identifier: str, expect: list, cache: Path) -> bool:
    paper = arxiv_abstract(identifier, cache)
    if paper is None:
        print(f"    arXiv {identifier}: not found")
        return False
    missing = [e for e in expect if e not in paper["abstract"]]
    print(f"    arXiv {identifier}: {paper['author']} et al., {paper['journal'] or 'no journal ref'}"
          f" - \"{paper['title'][:80]}\"; states {expect}: {'yes' if not missing else 'NO'}")
    return not missing


def fulltext_states(identifier: str, patterns: list, cache: Path) -> bool:
    """Whether the paper's arXiv HTML full text matches every regex in
    `patterns` (used for a published position that NED does not hold yet)."""
    cache_name = "arxiv_html_" + identifier.replace("/", "_") + ".html"
    fresh = not (cache / cache_name).exists()
    path = net.download(ARXIV_HTML + identifier, cache, cache_name=cache_name)
    if fresh:
        time.sleep(ARXIV_PAUSE_S)
    text = re.sub(r"<[^>]+>", " ", path.read_text(errors="replace")).replace("−", "-")
    text = " ".join(text.split())
    found = True
    for pattern in patterns:
        match = re.search(pattern, text)
        context = text[max(0, match.start() - 60):match.end() + 60] if match else "NOT FOUND"
        print(f"    arXiv {identifier} full text /{pattern}/: {context}")
        found = found and match is not None
    return found


def resolve(entry: dict, cache: Path, clusters: dict) -> dict | None:
    """The shipped item for one curated entry, or None when a check fails.
    `clusters` maps a common name to its clusters.json item."""
    ned = ned_lookup(entry["ned"], cache) if "ned" in entry else None
    if ned:
        print(f"    NED: {ned['name']} ({ned['type']}) ra={ned['ra']:.5f} dec={ned['dec']:.5f}"
              f" z={ned['z']} {ned['z_record']}")
    if "cluster" in entry:
        # A catalogued cluster: the label sits exactly on its clusters.json
        # marker (same position, same redshift), and NED must agree with it.
        cluster = clusters.get(entry["cluster"])
        if cluster is None or not ned or ned["z"] is None:
            print(f"    no cluster {entry['cluster']!r} in clusters.json, or no NED answer")
            return None
        sep = 60 * float(adapter.separation_deg(cluster["ra"], cluster["dec"], ned["ra"], ned["dec"]))
        dz = abs(cluster["z_helio"] - ned["z"])
        print(f"    cluster {cluster['id']}: z_helio {cluster['z_helio']} ({cluster['z_kind']}, "
              f"{cluster['z_source']}); NED differs by {sep:.1f} arcmin and dz {dz:.4f}")
        if sep > CLUSTER_NED_ARCMIN or dz > CLUSTER_NED_DZ:
            return None
        return _item(entry, cluster["ra"], cluster["dec"], "published",
                     f"{cluster['catalogs'][0]} via clusters.json", cluster["z_helio"],
                     cluster["z_kind"], f"{cluster['z_source']} via clusters.json")
    if entry["position"] == "ned":
        if not ned:
            return None
        ra, dec, pos_quality, pos_source = ned["ra"], ned["dec"], "published", "NED"
    elif "fulltext" in entry["position"]:
        position = entry["position"]
        if not fulltext_states(position["fulltext"], position["patterns"], cache):
            return None
        ra, dec = position["ra"], position["dec"]
        pos_quality, pos_source = "published", f"arXiv:{position['fulltext']}"
    else:
        ra, dec = from_designation(entry["position"]["designation"])
        pos_quality, pos_source = "from-designation", entry["position"]["designation"]
    if entry.get("z_from") == "ned":
        if not ned or ned["z"] is None:
            return None
        return _item(entry, ra, dec, pos_quality, pos_source, ned["z"], entry["z_kind"], "NED")
    if not abstract_states(entry["arxiv"], entry["expect"], cache):
        return None
    return _item(entry, ra, dec, pos_quality, pos_source, entry["z"], entry["z_kind"],
                 f"arXiv:{entry['arxiv']}")


def _item(entry, ra, dec, pos_quality, pos_source, z_published, z_kind, z_source) -> dict:
    """`z` is in the microwave-background frame with the clusters' own
    conversion, so a landmark and its cluster marker coincide; dc_Mpc,
    lookback and age follow from it. The published value is kept."""
    z = round(float(adapter.z_cmb_from_heliocentric(ra, dec, z_published)), 6)
    dc = float(adapter.comoving_distance_mpc(z))
    return {"id": entry["id"], "name": entry["name"], "category": entry["category"],
            "kind": entry["kind"], "status": entry["status"], "record": entry.get("record"),
            "z": z, "z_published": z_published, "z_kind": z_kind, "z_source": z_source,
            "ra": round(ra, 5), "dec": round(dec, 5), "pos_quality": pos_quality,
            "pos_source": pos_source, "dc_Mpc": adapter.round_sig(dc, 6),
            "lookback_Gyr": adapter.round_sig(float(adapter.lookback_gyr(z)), 4),
            "age_then_Myr": adapter.round_sig(float(adapter.age_gyr(z)) * 1000, 4),
            "xyz_Mpc": [round(float(v), 3) for v in adapter.xyz_from_radec(ra, dec, dc)]}


def load_clusters(out: Path, cache_root: Path) -> dict:
    """clusters.json items by common name; built first into `out` when absent
    (landmarks of clusters must sit on the cluster markers)."""
    path = out / "clusters.json"
    if not path.exists():
        from tools.universe.builders import clusters as cluster_builder
        print("--- clusters.json not in the output: building it first")
        if cluster_builder.build(cache_root / "clusters", out, sample=False, started=time.time()):
            raise SystemExit("the clusters build failed")
    return {item["name"]: item for item in json.loads(path.read_text())["items"]}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--cache", default=os.environ.get("UNIVERSE_CACHE", ".universe-cache"))
    parser.add_argument("--out", default=os.environ.get("UNIVERSE_OUT", "out"))
    args = parser.parse_args(argv)
    started = time.time()
    cache = Path(args.cache) / "landmarks"
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    clusters = load_clusters(out, Path(args.cache))
    curated = json.loads(CURATED.read_text())
    items, left_out = [], []
    for entry in curated["entries"]:
        print(f"--- {entry['id']}")
        if len(entry["blurb"]) > BLURB_MAX:
            raise SystemExit(f"{entry['id']}: blurb is {len(entry['blurb'])} characters")
        try:
            item = resolve(entry, cache, clusters)
        except (RuntimeError, ValueError, ET.ParseError) as error:
            print(f"    check failed: {error}")
            item = None
        if item is None:
            left_out.append(entry["id"])
            print("    LEFT OUT")
            continue
        item.update({"as_of": curated["as_of"], "refs": entry["refs"], "blurb": entry["blurb"]})
        print(f"    z={item['z']} ({item['z_kind']}) D={item['dc_Mpc']} Mpc "
              f"lookback={item['lookback_Gyr']} Gyr age then={item['age_then_Myr']} Myr")
        items.append(item)
    path = out / "landmarks.json"
    adapter.write_layer(path, "landmarks", items,
                        source="curated list tools/universe/curated/landmarks.json; NED; arXiv",
                        license=LICENSE, credit_ids=["ned"], build=BUILD_ID,
                        extra={"as_of": curated["as_of"], "left_out": left_out})
    manifest = {"credits": {"ned": {"short": "NED", "text": NED_ACK,
                                    "url": "https://ned.ipac.caltech.edu/"}},
                "accuracy": {"landmarks": ACCURACY}}
    (out / "manifest-landmarks.json").write_text(json.dumps(manifest, indent=1))
    print(f"--- wrote {path} {path.stat().st_size:,} B: {len(items)} items, "
          f"left out {left_out}, {time.time() - started:.1f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
