"""Build landmarks.json: record holders and famous objects
(DATA-DESIGN.md 7.1, CONTRACT-UPDATES.md U6), from tools/universe/curated/landmarks.json.

Run from the repository root (needs the network, so on the dev runner):

    python tools/universe/builders/landmarks.py

Every position and redshift is checked on the run: positions and redshifts
come from NASA/IPAC NED's answer for the object's name, or a position from
the object's designation; a literature redshift or distance is used only when
the cited paper's arXiv abstract states it. Each check has three outcomes:

  verified      the item is written with today's date in `verified`;
  contradicted  a service answered and disagrees (NED has no such object or
                puts it elsewhere, the abstract does not state the value): the
                entry is LEFT OUT and listed in `left_out`;
  unavailable   a service refused or failed (HTTP 429 or 503, a timeout): the
                item is kept as it was last verified (the published build's
                landmarks.json, --previous), with that date in `verified`, and
                listed in `not_reverified`; an entry never verified before is
                left out.

Nothing is entered that was never verified. arXiv is asked once for every
abstract in a single request (its terms: at most one request every 3 s), one
attempt; after a refusal it is not asked again in this run. Output goes to
$UNIVERSE_OUT (default out).
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

if __package__ in (None, ""):          # run as a script: make the repo importable
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.universe.builders import clusters_sources as net  # noqa: E402
from tools.universe.builders import landmarks_adapter as adapter  # noqa: E402

CURATED = Path(__file__).resolve().parents[1] / "curated" / "landmarks.json"
PUBLISHED_META = Path(__file__).resolve().parents[3] / "universe" / "meta.json"
ARXIV_TIMEOUT_S = 60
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


class Unavailable(Exception):
    """A service refused or failed to answer: the check could not be made."""


def _atom_text(node, tag: str) -> str:
    found = node.find(tag, ATOM)
    return " ".join(found.text.split()) if found is not None and found.text else ""


class Arxiv:
    """arXiv abstracts, fetched in ONE request for every id the run needs, one
    attempt only; after a refusal arXiv is not asked again in this run."""

    def __init__(self, cache: Path):
        self.cache = cache
        self.papers = None          # {id: paper} once the batch has been read
        self.refused = None         # the refusal, once there has been one

    def _get(self, url: str) -> bytes:
        if self.refused:
            raise Unavailable(f"arXiv refused earlier in this run ({self.refused}); not asked again")
        request = urllib.request.Request(url, headers={"User-Agent": net.USER_AGENT})
        try:
            with urllib.request.urlopen(request, timeout=ARXIV_TIMEOUT_S) as response:
                return response.read()
        except OSError as error:            # URLError, HTTPError and timeouts
            self.refused = str(error)
            raise Unavailable(f"arXiv: {error}") from None
        finally:
            time.sleep(ARXIV_PAUSE_S)

    def prefetch(self, identifiers) -> None:
        ids = sorted(set(identifiers))
        path = self.cache / ("arxiv_batch_" + "_".join(i.replace("/", "_") for i in ids) + ".xml")
        try:
            if path.exists() and path.stat().st_size:
                body = path.read_bytes()
            else:
                body = self._get(f"{ARXIV_API}{','.join(ids)}&max_results={len(ids)}")
                self.cache.mkdir(parents=True, exist_ok=True)
                path.write_bytes(body)
        except Unavailable as error:
            print(f"    {error}")
            return
        self.papers = {}
        for entry in ET.fromstring(body).findall("a:entry", ATOM):
            identifier = re.sub(r"v\d+$", "", _atom_text(entry, "a:id").rsplit("/abs/", 1)[-1])
            journal = entry.find("{http://arxiv.org/schemas/atom}journal_ref")
            if _atom_text(entry, "a:summary"):
                self.papers[identifier] = {
                    "title": _atom_text(entry, "a:title"), "author": _atom_text(entry, "a:author/a:name"),
                    "journal": journal.text.strip() if journal is not None and journal.text else "",
                    "abstract": _atom_text(entry, "a:summary")}
        print(f"    arXiv: {len(self.papers)} of {len(ids)} abstracts, in one request")

    def abstract(self, identifier: str):
        """The paper, or None when arXiv answered without it. Raises
        Unavailable when arXiv could not be asked."""
        if self.papers is None:
            raise Unavailable(f"arXiv could not be asked in this run ({self.refused})")
        return self.papers.get(identifier)

    def fulltext(self, identifier: str) -> str:
        path = self.cache / ("arxiv_html_" + identifier.replace("/", "_") + ".html")
        if path.exists() and path.stat().st_size:
            return path.read_text(errors="replace")
        body = self._get(ARXIV_HTML + identifier)
        self.cache.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        return body.decode("utf-8", "replace")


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


def abstract_states(identifier: str, expect: list, arxiv: Arxiv) -> bool:
    paper = arxiv.abstract(identifier)
    if paper is None:
        print(f"    arXiv {identifier}: not found")
        return False
    missing = [e for e in expect if e not in paper["abstract"]]
    print(f"    arXiv {identifier}: {paper['author']} et al., {paper['journal'] or 'no journal ref'}"
          f" - \"{paper['title'][:80]}\"; states {expect}: {'yes' if not missing else 'NO'}")
    return not missing


def fulltext_states(identifier: str, patterns: list, arxiv: Arxiv) -> bool:
    """Whether the paper's arXiv HTML full text matches every regex in
    `patterns` (used for a published position that NED does not hold yet)."""
    text = re.sub(r"<[^>]+>", " ", arxiv.fulltext(identifier)).replace("−", "-")
    text = " ".join(text.split())
    found = True
    for pattern in patterns:
        match = re.search(pattern, text)
        context = text[max(0, match.start() - 60):match.end() + 60] if match else "NOT FOUND"
        print(f"    arXiv {identifier} full text /{pattern}/: {context}")
        found = found and match is not None
    return found


def resolve(entry: dict, cache: Path, clusters: dict, arxiv: Arxiv) -> dict | None:
    """The shipped item for one curated entry, or None when a check is
    contradicted. Raises Unavailable when a service could not be asked.
    `clusters` maps a common name to its clusters.json item."""
    try:
        ned = ned_lookup(entry["ned"], cache) if "ned" in entry else None
    except RuntimeError as error:       # net.download gave up: NED did not answer
        raise Unavailable(f"NED: {error}") from None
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
        if not fulltext_states(position["fulltext"], position["patterns"], arxiv):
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
    if not abstract_states(entry["arxiv"], entry["expect"], arxiv):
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


def load_previous(meta_path: Path):
    """({id: item} of the published landmarks.json, the date its items were
    verified when an item does not say: the published build's date)."""
    if not meta_path.is_file():
        return {}, None
    published = json.loads(meta_path.read_text())
    entry = next((f for f in published["files"] if f["layer"] == "landmarks"), None)
    if entry is None:
        return {}, None
    doc = json.loads((meta_path.parent / published["base"] / entry["path"]).read_text())
    day = published["build"].split("-")[1]
    return {item["id"]: item for item in doc["items"]}, f"{day[:4]}-{day[4:6]}-{day[6:]}"


def carried_over(entry: dict, previous: dict, default_date):
    """The last verified item for `entry`, if its facts still answer the
    curated entry (the same literal redshift where the entry gives one)."""
    item = previous.get(entry["id"])
    if item is None or ("z" in entry and item.get("z_published") != entry["z"]):
        return None
    item = dict(item)
    item.setdefault("verified", default_date)
    return item if item["verified"] else None


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--cache", default=os.environ.get("UNIVERSE_CACHE", ".universe-cache"))
    parser.add_argument("--out", default=os.environ.get("UNIVERSE_OUT", "out"))
    parser.add_argument("--previous", default=str(PUBLISHED_META),
                        help="meta.json of the published build, whose landmarks were verified earlier")
    args = parser.parse_args(argv)
    started = time.time()
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    cache = Path(args.cache) / "landmarks"
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    clusters = load_clusters(out, Path(args.cache))
    curated = json.loads(CURATED.read_text())
    previous, previous_date = load_previous(Path(args.previous))
    print(f"--- {len(previous)} items verified on an earlier run ({args.previous})")
    arxiv = Arxiv(cache)
    arxiv.prefetch(e["arxiv"] for e in curated["entries"]
                   if "arxiv" in e and "cluster" not in e and e.get("z_from") != "ned")
    items, left_out, not_reverified = [], [], []
    for entry in curated["entries"]:
        print(f"--- {entry['id']}")
        if len(entry["blurb"]) > BLURB_MAX:
            raise SystemExit(f"{entry['id']}: blurb is {len(entry['blurb'])} characters")
        try:
            item = resolve(entry, cache, clusters, arxiv)
            if item is not None:
                item["verified"] = today
        except Unavailable as error:
            item = carried_over(entry, previous, previous_date)
            print(f"    NOT RE-VERIFIED THIS BUILD: {error}; "
                  + (f"kept as verified on {item['verified']}" if item else "never verified, left out"))
            if item is not None:
                not_reverified.append(entry["id"])
        except (ValueError, ET.ParseError) as error:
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
                        extra={"as_of": curated["as_of"], "left_out": left_out,
                               "not_reverified": not_reverified})
    manifest = {"credits": {"ned": {"short": "NED", "text": NED_ACK,
                                    "url": "https://ned.ipac.caltech.edu/"}},
                "accuracy": {"landmarks": ACCURACY},
                "left_out": left_out, "not_reverified": not_reverified}
    (out / "manifest-landmarks.json").write_text(json.dumps(manifest, indent=1))
    print(f"--- wrote {path} {path.stat().st_size:,} B: {len(items)} items, left out {left_out}, "
          f"not re-verified this build {not_reverified}, {time.time() - started:.1f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
