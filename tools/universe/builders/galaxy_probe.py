"""Probe for the galaxy-model builder: which sources answer from a runner, and
the published numbers its models cite, read from the papers themselves.

    python tools/universe/builders/galaxy_probe.py [--only gaia,phat,simbad,papers]

Read-only and small: TAP schema look-ups, TOP-n rows and COUNTs on one sky
patch, one request per paper (arXiv's API for abstracts, the e-print source
for the few tables needed), with a pause between requests. A refusal (403,
429, 503) is reported and the host is not asked again in this run.
"""

from __future__ import annotations

import argparse
import gzip
import io
import re
import sys
import tarfile
import time

from tools.universe.builders.nearby import gaia, net, tap
from tools.universe.builders.nearby.net import FetchError

DATALAB = tap.TapService("NOIRLab Astro Data Lab", "https://datalab.noirlab.edu/tap", "csv", use_async=False)
VIZIER = tap.TapService("VizieR (CDS)", "https://tapvizier.cds.unistra.fr/TAPVizieR/tap", "csv", use_async=False)
SIMBAD = tap.TapService("SIMBAD", "https://simbad.cds.unistra.fr/simbad/sim-tap", "csv", use_async=False)
MAST_PHAT = "https://archive.stsci.edu/hlsp/phat"

# arXiv ids of the papers whose numbers the models use: (id, what to look for in the text).
PAPERS = {
    "1904.05721": ("GRAVITY 2019, R0", r"R_?0|8178|kpc|pc"),
    "1809.03507": ("Bennett & Bovy 2019, z_sun", r"z_?\\?(odot|sun)|20\.8|pc"),
    "1602.07702": ("Bland-Hawthorn & Gerhard 2016, Galaxy review", None),
    "1504.01401": ("Wegg, Gerhard & Portail 2015, long bar", r"half-length|angle|kpc|deg"),
    "1910.03357": ("Reid et al. 2019, spiral arms", None),
    "2107.08029": ("Li et al. 2021, M31 distance", r"kpc|modulus|mag"),
    "1204.0010": ("Dalcanton et al. 2012, PHAT survey", None),
    "1409.0899": ("Williams et al. 2014, PHAT photometry", None),
    "1106.3564": ("Courteau et al. 2011, M31 structure", None),
    "1311.5888": ("Ibata et al. 2014, M31 halo (PAndAS)", None),
}
# Full texts read for numbers that are in tables, not abstracts: (id, regex of lines to print).
SOURCES = {
    "1602.07702": r"scale.?length|scale.?height|thick disc|thick disk|local density|bar angle|half.?length|"
                  r"power.?law|r\^\{?-|M_\\odot|stellar mass|\\Rsun|R_0|z_\\odot|bulge mass|halo mass",
    "1910.03357": r"&|pitch|Arm|arm|kink|width|beta|R_\{?kink",
    "1204.0010": r"inclination|position angle|near side|nearside|PA|incl|distance|776|785|kpc|brick",
    "1106.3564": r"scale.?length|R_d|r_d|Sersic|S\\'ersic|bulge|disk|disc|kpc|inclination|position angle",
    "1311.5888": r"power.?law|gamma|\\Gamma|r\^\{?-|slope|halo|kpc|stellar mass",
}

refused: set[str] = set()


def say(label: str, text) -> None:
    print(f"--- {label}\n{text}", flush=True)


def tap_try(service: tap.TapService, label: str, adql: str, show: int = 3000) -> dict | None:
    if service.base_url in refused:
        say(label, "skipped: this host refused earlier in the run")
        return None
    start = time.monotonic()
    try:
        cols = tap.query(service, adql, force_sync=True, timeout=600.0)
    except (FetchError, tap.TapError) as e:
        if re.search(r"HTTP (403|429|503)", str(e)):
            refused.add(service.base_url)
        say(label, f"FAILED after {time.monotonic() - start:.1f} s: {str(e)[:600]}")
        return None
    names = list(cols)
    n = len(cols[names[0]]) if names else 0
    lines = [",".join(names)] + [",".join(str(cols[c][i]) for c in names) for i in range(n)]
    say(f"{label} ({n} rows, {time.monotonic() - start:.1f} s)", "\n".join(lines)[:show])
    return cols


def probe_gaia() -> None:
    patch = gaia.sky_chunk_condition(20)
    where = "parallax < 10 AND parallax_over_error > 10 AND ruwe < 1.4"
    for g in ("10", "11", "12"):
        tap_try(gaia.IRSA, f"IRSA Gaia DR3, one of 48 patches: {where} AND G < {g}",
                f"SELECT COUNT(*) AS n FROM gaia_dr3_source WHERE {where} AND phot_g_mean_mag < {g} AND {patch}")
    tap_try(gaia.IRSA, "IRSA gaia_dr3_source columns (extinction, distances)",
            "SELECT column_name FROM TAP_SCHEMA.columns WHERE table_name = 'gaia_dr3_source' AND "
            "(column_name LIKE '%gspphot%' OR column_name LIKE 'ag_%' OR column_name LIKE '%dist%')")


def probe_phat() -> None:
    tap_try(DATALAB, "Data Lab: PHAT schemas and tables",
            "SELECT schema_name, table_name, description FROM TAP_SCHEMA.tables WHERE schema_name LIKE '%phat%'")
    tap_try(DATALAB, "Data Lab: PHAT columns",
            "SELECT table_name, column_name, datatype, description FROM TAP_SCHEMA.columns "
            "WHERE table_name LIKE 'phat%' ", show=8000)
    for table in ("phat_v2.phot_mod", "phat_v2.phot_v2"):
        tap_try(DATALAB, f"Data Lab: {table} TOP 3", f"SELECT TOP 3 * FROM {table}", show=4000)
    tap_try(VIZIER, "VizieR: tables mentioning PHAT or Andromeda Treasury",
            "SELECT table_name, description FROM TAP_SCHEMA.tables WHERE description LIKE '%PHAT%' "
            "OR description LIKE '%Andromeda Treasury%' OR table_name LIKE 'J/ApJS/215/9%'")
    try:
        body = net.fetch(MAST_PHAT, timeout=60.0, retries=1).decode("utf-8", "replace")
        text = re.sub(r"<[^>]+>", " ", body)
        hits = [m.group(0) for m in re.finditer(r"[^.]{0,200}(licen|citation|cite|acknowledg|public|Treasury)[^.]{0,200}",
                                                text, re.I)]
        say(f"MAST {MAST_PHAT} ({len(body)} bytes)", "\n".join(" ".join(h.split()) for h in hits[:15]))
    except FetchError as e:
        say(f"MAST {MAST_PHAT}", f"FAILED: {str(e)[:400]}")


def probe_simbad() -> None:
    tap_try(SIMBAD, "SIMBAD: M31 and Sgr A* positions",
            "SELECT main_id, ra, dec, coo_bibcode FROM basic WHERE main_id IN ('M  31', 'NAME Sgr A*')")


def _arxiv(url: str) -> bytes | None:
    if "arxiv" in refused:
        return None
    try:
        body = net.fetch(url, timeout=120.0, retries=1)
    except FetchError as e:
        if re.search(r"HTTP (403|429|503)", str(e)):
            refused.add("arxiv")
        say(url, f"FAILED: {str(e)[:300]}")
        return None
    time.sleep(4.0)
    return body


def probe_papers() -> None:
    body = _arxiv("https://export.arxiv.org/api/query?max_results=50&id_list=" + ",".join(PAPERS))
    if body:
        text = body.decode("utf-8", "replace")
        for entry in re.findall(r"<entry>(.*?)</entry>", text, re.S):
            ident = re.search(r"<id>http://arxiv.org/abs/([^<v]+)", entry)
            ref = re.search(r"<arxiv:journal_ref[^>]*>(.*?)</arxiv:journal_ref>", entry, re.S)
            summary = re.search(r"<summary>(.*?)</summary>", entry, re.S)
            title = re.search(r"<title>(.*?)</title>", entry, re.S)
            say(f"arXiv {ident.group(1) if ident else '?'}: {' '.join(title.group(1).split()) if title else ''}",
                f"journal: {' '.join(ref.group(1).split()) if ref else '-'}\n"
                + (" ".join(summary.group(1).split()) if summary else "(no abstract)"))
    for ident, pattern in SOURCES.items():
        raw = _arxiv(f"https://export.arxiv.org/e-print/{ident}")
        if raw is None:
            continue
        texts = []
        try:
            with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as tar:
                for member in tar.getmembers():
                    if member.isfile() and member.name.endswith(".tex"):
                        texts.append((member.name, tar.extractfile(member).read().decode("utf-8", "replace")))
        except tarfile.TarError:
            texts.append(("main", gzip.decompress(raw).decode("utf-8", "replace") if raw[:2] == b"\x1f\x8b"
                          else raw.decode("utf-8", "replace")))
        lines = []
        for name, text in texts:
            for line in text.splitlines():
                if re.search(pattern, line) and not line.lstrip().startswith("%"):
                    lines.append(f"{name}: {line.strip()[:400]}")
        say(f"e-print {ident} ({PAPERS[ident][0]}): {len(texts)} tex files, {len(lines)} matching lines",
            "\n".join(lines[:400]))


S2_BATCH = "https://api.semanticscholar.org/graph/v1/paper/batch?fields=title,year,venue,journal,externalIds,abstract"
# arXiv answered 429 in run 47291251978 and is not asked again; these are read
# from Semantic Scholar's API (abstracts only) in ONE request.
S2_PAPERS = ["arXiv:" + i for i in PAPERS] + [
    "arXiv:0909.3846",    # Chemin, Carignan & Foster 2009, M31 H I kinematics
    "arXiv:0912.4133",    # Corbelli et al. 2010, M31 rotation curve
]


def probe_abstracts() -> None:
    import json
    import urllib.error
    import urllib.request
    request = urllib.request.Request(S2_BATCH, data=json.dumps({"ids": S2_PAPERS}).encode(),
                                     headers={"User-Agent": net.USER_AGENT, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            raw = response.read(5_000_000)
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        say("Semantic Scholar batch", f"FAILED (not retried): {e}")
        return
    for ident, paper in zip(S2_PAPERS, json.loads(raw)):
        if not paper:
            say(ident, "not found")
            continue
        say(f"{ident}: {paper.get('title')} ({paper.get('year')}; {paper.get('journal')})",
            paper.get("abstract") or "(no abstract)")


def probe_phat_columns() -> None:
    cols = tap_try(DATALAB, "Data Lab: phat_v2.phot_mod columns",
                   "SELECT column_name, datatype, description FROM TAP_SCHEMA.columns "
                   "WHERE table_name = 'phat_v2.phot_mod'", show=20000)
    del cols
    for limit in ("20", "21", "22"):
        tap_try(DATALAB, f"Data Lab: phat_v2.phot_mod COUNT with f814w_vega < {limit}",
                f"SELECT COUNT(*) AS n FROM phat_v2.phot_mod WHERE f814w_vega < {limit}")
    tap_try(DATALAB, "Data Lab: phat_v2.phot_mod brightest 5 in F814W",
            "SELECT TOP 5 ra, dec, f475w_vega, f814w_vega FROM phat_v2.phot_mod ORDER BY f814w_vega", show=2000)
    tap_try(DATALAB, "Data Lab: gaia_dr3 tables",
            "SELECT table_name FROM TAP_SCHEMA.tables WHERE schema_name = 'gaia_dr3'")
    from tools.universe.builders.nearby import hipparcos
    tap_try(hipparcos.HEASARC, "HEASARC rc3 columns",
            "SELECT column_name, description FROM TAP_SCHEMA.columns WHERE table_name = 'rc3'", show=8000)
    tap_try(hipparcos.HEASARC, "HEASARC rc3: NGC 224",
            "SELECT * FROM rc3 WHERE name LIKE 'NGC 224%' OR name LIKE 'NGC  224%'", show=4000)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", default="gaia,phat,simbad,papers")
    args = parser.parse_args(argv)
    steps = {"gaia": probe_gaia, "phat": probe_phat, "simbad": probe_simbad, "papers": probe_papers,
             "abstracts": probe_abstracts, "phatcols": probe_phat_columns}
    for name in args.only.split(","):
        steps[name]()
    return 0


if __name__ == "__main__":
    sys.exit(main())
