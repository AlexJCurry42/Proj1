"""Galaxy-cluster catalogues: where each one lives, how it is fetched, and how
its columns map onto one common record (DATA-DESIGN.md 2.8).

Two halves, kept apart on purpose:
  * fetching (network, cache, FITS / VOTable decoding) - only runs on the dev
    runner or the pipeline;
  * normalising (`normalise_*`) - pure functions from a mapping of column
    name to numpy array onto a `Catalogue`, unit-tested with synthetic input.

Every column name and unit used below was read off the real file on the dev
runner (`clusters.py --probe`); the run id is in the builder's report.
"""

from __future__ import annotations

import hashlib
import io
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Mapping

import numpy as np

USER_AGENT = "universe-map-data-builder/1.0 (galaxy-cluster catalogue merge)"
HEASARC_TAP = "https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync"
DOWNLOAD_ATTEMPTS = 3
DOWNLOAD_TIMEOUT_S = 180

SPECTROSCOPIC = "spectroscopic"
PHOTOMETRIC = "photometric"
# The catalogue gives a redshift from the literature without saying how it
# was measured. Never shipped as "spectroscopic" (clusters_merge.py).
UNRECORDED = "unrecorded"
MSUN_PER_1E14 = 1e14


@dataclass
class Catalogue:
    """One catalogue on the common record. Arrays are parallel, length N."""
    key: str                          # the name used in an item's `catalogs`
    names: list
    ra: np.ndarray                    # degrees, ICRS / J2000
    dec: np.ndarray
    z: np.ndarray                     # heliocentric; NaN = no redshift
    z_err: np.ndarray                 # 1 sigma; NaN = not given
    z_kind: list                      # SPECTROSCOPIC | PHOTOMETRIC | UNRECORDED | ""
    m500: np.ndarray                  # 1e14 solar masses; NaN = none
    alt_names: list = field(default_factory=list)   # per row: other designations

    def __post_init__(self):
        n = len(self.names)
        if not self.alt_names:
            self.alt_names = [[] for _ in range(n)]
        for label in ("ra", "dec", "z", "z_err", "m500"):
            if len(getattr(self, label)) != n:
                raise ValueError(f"{self.key}: column {label} has the wrong length")
        if len(self.z_kind) != n or len(self.alt_names) != n:
            raise ValueError(f"{self.key}: z_kind / alt_names have the wrong length")

    def __len__(self):
        return len(self.names)


@dataclass(frozen=True)
class Source:
    key: str
    credit_id: str
    reference: str
    license: str
    credit_text: str
    url: str                          # file URL, or the TAP table name for HEASARC
    via: str                          # "fits" | "fits.gz" | "heasarc-tap"
    expected_rows: tuple              # inclusive (low, high) for the raw table
    mass_ref: str | None              # how M500 was estimated, with its reference
    position_floor_arcmin: float      # see clusters_merge.match_radius_arcmin
    fallback_table: str | None = None  # HEASARC copy, used when the file fails


EROSITA_ACK = (
    "This work is based on data from eROSITA, the soft X-ray instrument aboard SRG, a joint "
    "Russian-German science mission supported by the Russian Space Agency (Roskosmos), in the "
    "interests of the Russian Academy of Sciences represented by its Space Research Institute "
    "(IKI), and the Deutsches Zentrum fuer Luft- und Raumfahrt (DLR). The SRG spacecraft was "
    "built by Lavochkin Association (NPOL) and its subcontractors, and is operated by NPOL with "
    "support from the Max Planck Institute for Extraterrestrial Physics (MPE). The development "
    "and construction of the eROSITA X-ray instrument was led by MPE, with contributions from "
    "the Dr. Karl Remeis Observatory Bamberg & ECAP (FAU Erlangen-Nuernberg), the University of "
    "Hamburg Observatory, the Leibniz Institute for Astrophysics Potsdam (AIP), and the "
    "Institute for Astronomy and Astrophysics of the University of Tuebingen, with the support "
    "of DLR and the Max Planck Society. The Argelander Institute for Astronomy of the "
    "University of Bonn and the Ludwig Maximilians Universitaet Munich also participated in the "
    "science preparation for eROSITA. The eROSITA data shown here were processed using the "
    "eSASS software system developed by the German eROSITA consortium.")

SOURCES = {
    "eRASS1": Source(
        key="eRASS1", credit_id="erass1_clusters",
        reference="Bulbul et al. 2024, A&A 685, A106; Kluge et al. 2024, A&A 688, A210",
        license="eROSITA-DE DR1 public data; acknowledgement text required",
        credit_text=EROSITA_ACK,
        url=("https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/"
             "BulbulE_DR1/erass1cl_primary_v3.2.fits"),
        via="fits", expected_rows=(12247, 12247),
        mass_ref="X-ray count rate, weak-lensing calibrated (Bulbul et al. 2024, A&A 685, A106)",
        position_floor_arcmin=2.0),
    "ACT-DR5": Source(
        key="ACT-DR5", credit_id="act_dr5_clusters",
        reference="Hilton et al. 2021, ApJS 253, 3",
        license="public (NASA LAMBDA); cite the reference",
        credit_text="Atacama Cosmology Telescope DR5 cluster catalogue (Hilton et al. 2021), "
                    "from NASA's LAMBDA archive.",
        url=("https://lambda.gsfc.nasa.gov/data/suborbital/ACT/ACT_dr5/"
             "DR5_cluster-catalog_v1.1.fits"),
        via="fits", expected_rows=(4195, 4195),
        mass_ref="Sunyaev-Zel'dovich signal, richness-based weak-lensing calibration "
                 "(M500cCal; Hilton et al. 2021, ApJS 253, 3)",
        position_floor_arcmin=2.0),
    "SPT": Source(
        key="SPT", credit_id="spt_sz_clusters",
        reference="Bocquet et al. 2019, ApJ 878, 55; Bleem et al. 2015, ApJS 216, 27",
        license="public (South Pole Telescope data products); cite the references",
        credit_text="South Pole Telescope SPT-SZ 2500 square-degree cluster sample "
                    "(Bleem et al. 2015; Bocquet et al. 2019).",
        url=("https://pole.uchicago.edu/public/data/sptsz-clusters/"
             "2500d_cluster_sample_Bocquet19.fits"),
        via="fits", expected_rows=(600, 720),
        mass_ref="Sunyaev-Zel'dovich significance, weak-lensing calibrated "
                 "(Bocquet et al. 2019, ApJ 878, 55)",
        position_floor_arcmin=2.0),
    "PSZ2": Source(
        key="PSZ2", credit_id="planck_psz2",
        reference="Planck Collaboration XXVII 2016, A&A 594, A27",
        license="public (ESA Planck Legacy Archive, served by NASA/IPAC IRSA); cite the reference",
        credit_text="Planck 2015 catalogue of Sunyaev-Zel'dovich sources (PSZ2), "
                    "Planck Collaboration XXVII 2016; based on observations obtained with "
                    "Planck, an ESA science mission with instruments and contributions "
                    "directly funded by ESA Member States, NASA, and Canada.",
        url=("https://irsa.ipac.caltech.edu/data/Planck/release_2/catalogs/"
             "HFI_PCCS_SZ-union_R2.08.fits.gz"),
        via="fits.gz", expected_rows=(1653, 1653),
        mass_ref="Sunyaev-Zel'dovich signal with an X-ray (hydrostatic) calibration "
                 "(Planck Collaboration XXVII 2016, A&A 594, A27)",
        # Planck's beam is 5-10 arcmin; PSZ2 positions are uncertain by a few
        # arcmin (its POS_ERR column, median 2.4 arcmin at 95 per cent).
        position_floor_arcmin=5.0,
        fallback_table="plancksz2"),
    "MCXC": Source(
        key="MCXC", credit_id="mcxc",
        reference="Piffaretti et al. 2011, A&A 534, A109",
        license="public (NASA HEASARC); cite the reference",
        credit_text="MCXC meta-catalogue of X-ray detected clusters (Piffaretti et al. 2011), "
                    "from NASA's HEASARC.",
        url="mcxc", via="heasarc-tap", expected_rows=(1743, 1743),
        mass_ref="X-ray luminosity-mass relation (Piffaretti et al. 2011, A&A 534, A109)",
        position_floor_arcmin=2.0),
    "Abell": Source(
        key="Abell", credit_id="abell_aco",
        reference="Abell, Corwin & Olowin 1989, ApJS 70, 1",
        license="public (NASA HEASARC); cite the reference",
        credit_text="Abell catalogue of rich clusters (Abell, Corwin & Olowin 1989), "
                    "from NASA's HEASARC.",
        url="abell", via="heasarc-tap", expected_rows=(5250, 5250),
        mass_ref=None,
        # Optical centroids of loose galaxy concentrations found by eye on
        # sky-survey plates: good to a few arcmin.
        position_floor_arcmin=3.0),
}


# ----------------------------------------------------------------- fetching --

def _open(url: str, data: bytes | None = None):
    request = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_S)


def download(url: str, cache_dir: Path, *, data: bytes | None = None,
             cache_name: str | None = None, log: Callable = print) -> Path:
    """Fetch `url` once into the cache and return the cached path."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    name = cache_name or url.rsplit("/", 1)[-1]
    path = cache_dir / name
    if path.exists() and path.stat().st_size > 0:
        log(f"    cache hit  {name}  {path.stat().st_size:,} B")
        return path
    last_error = None
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        started = time.time()
        try:
            with _open(url, data) as response:
                body = response.read()
            partial = path.with_suffix(path.suffix + ".part")
            partial.write_bytes(body)
            partial.replace(path)
            log(f"    fetched    {name}  {len(body):,} B in {time.time() - started:.1f} s"
                f"  sha256 {hashlib.sha256(body).hexdigest()[:16]}")
            return path
        except OSError as error:      # URLError and timeouts are OSErrors
            last_error = error
            log(f"    attempt {attempt}/{DOWNLOAD_ATTEMPTS} failed for {name}: {error}")
            time.sleep(5 * attempt)
    raise RuntimeError(f"could not fetch {url}: {last_error}")


def _columns_from_table(table) -> dict:
    """An astropy Table as {column name: plain numpy array}; masked cells
    become NaN (numbers) or "" (text), and text is stripped str, never bytes."""
    columns = {}
    for name in table.colnames:
        column = table[name]
        values = np.ma.asarray(column)
        if values.dtype.kind in "SUO":
            filled = np.asarray(np.ma.filled(values, b"" if values.dtype.kind == "S" else ""))
            text = [v.decode("utf-8", "replace") if isinstance(v, bytes) else str(v)
                    for v in filled.ravel()]
            columns[name] = np.array([t.strip() for t in text], dtype=object)
        elif values.dtype.kind in "fiub" and values.ndim == 1:
            if values.dtype.kind == "f":
                columns[name] = np.asarray(np.ma.filled(values.astype(float), np.nan))
            else:
                columns[name] = np.asarray(np.ma.filled(values, 0))
        # Multi-dimensional and exotic columns are not used by any normaliser.
    return columns


def read_fits_table(path: Path, compressed: bool = False) -> dict:
    """The first binary-table extension of a FITS file as plain columns."""
    import gzip

    from astropy.io import fits
    from astropy.table import Table
    raw = gzip.decompress(path.read_bytes()) if compressed else path.read_bytes()
    with fits.open(io.BytesIO(raw), memmap=False) as hdus:
        for hdu in hdus:
            if isinstance(hdu, fits.BinTableHDU):
                return _columns_from_table(Table(hdu.data))
    raise RuntimeError(f"{path.name}: no binary table extension")


def heasarc_query(query: str, cache_dir: Path, cache_key: str, log: Callable = print) -> Path:
    """Run one ADQL query at HEASARC and return the cached VOTable. HEASARC
    answers only as VOTable with BINARY serialisation (DATA-DESIGN.md
    section 8), which astropy decodes."""
    form = urllib.parse.urlencode({"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "votable",
                                   "MAXREC": "2000000", "QUERY": query}).encode()
    path = download(HEASARC_TAP, cache_dir, data=form,
                    cache_name=f"heasarc_{cache_key}.vot", log=log)
    head = path.read_bytes()[:4000].decode("utf-8", "replace")
    if 'value="ERROR"' in head:
        path.unlink()
        raise RuntimeError(f"HEASARC TAP error for {cache_key}: {head[:600]}")
    return path


def heasarc_table(table: str, cache_dir: Path, log: Callable = print) -> dict:
    """A whole HEASARC table over TAP, as plain columns."""
    from astropy.io.votable import parse_single_table
    path = heasarc_query(f"SELECT * FROM {table}", cache_dir, table, log)
    return _columns_from_table(parse_single_table(str(path)).to_table())


def fetch_columns(source: Source, cache_dir: Path, log: Callable = print) -> dict:
    """The raw columns of one catalogue, from its primary location or, if that
    fails and a HEASARC copy exists, from the copy."""
    if source.via == "heasarc-tap":
        return heasarc_table(source.url, cache_dir, log)
    try:
        path = download(source.url, cache_dir, log=log)
        return read_fits_table(path, compressed=source.via == "fits.gz")
    except RuntimeError:
        if not source.fallback_table:
            raise
        log(f"    primary failed; using the HEASARC copy `{source.fallback_table}`")
        return heasarc_table(source.fallback_table, cache_dir, log)


# -------------------------------------------------------------- normalising --

def _need(columns: Mapping, key: str, *names: str) -> list:
    missing = [n for n in names if n not in columns]
    if missing:
        raise KeyError(f"{key}: catalogue lacks column(s) {missing}; "
                       f"it has {sorted(columns)}")
    return [columns[n] for n in names]


def _nan_where(values, bad) -> np.ndarray:
    out = np.array(values, dtype=float)
    out[bad] = np.nan
    return out


def _split_names(text: str) -> list:
    return [part.strip() for part in str(text).replace(";", ",").split(",") if part.strip()]


def normalise_erass1(columns: Mapping) -> Catalogue:
    """eRASS1 primary cluster catalogue v3.2 (Bulbul et al. 2024, Table B.1;
    Kluge et al. 2024). BEST_Z_TYPE is 'photo_z', 'spec_z' or 'lit_z';
    M500 is in units of 1e13 solar masses."""
    name, ra, dec, z, z_err, z_type, m500 = _need(
        columns, "eRASS1", "NAME", "RA", "DEC", "BEST_Z", "BEST_ZERR", "BEST_Z_TYPE", "M500")
    kind_of = {"spec_z": SPECTROSCOPIC, "photo_z": PHOTOMETRIC, "lit_z": UNRECORDED}
    unknown = sorted({t for t in z_type if t not in kind_of})
    if unknown:
        raise ValueError(f"eRASS1: unexpected BEST_Z_TYPE values {unknown}")
    bad_z = ~(np.asarray(z, float) > 0)
    return Catalogue(
        key="eRASS1", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, bad_z),
        z_err=_nan_where(z_err, ~(np.asarray(z_err, float) > 0)),
        z_kind=[kind_of[t] for t in z_type],
        m500=_nan_where(np.asarray(m500, float) / 10.0, ~(np.asarray(m500, float) > 0)))


def normalise_act_dr5(columns: Mapping) -> Catalogue:
    """ACT DR5 v1.1 (Hilton et al. 2021, Table 1). redshiftType is 'spec' or
    'phot'; masses are in 1e14 solar masses."""
    name, ra, dec, z, z_err, z_type, m500 = _need(
        columns, "ACT-DR5", "name", "RADeg", "decDeg", "redshift", "redshiftErr",
        "redshiftType", "M500cCal")
    kind_of = {"spec": SPECTROSCOPIC, "phot": PHOTOMETRIC}
    unknown = sorted({t for t in z_type if t not in kind_of})
    if unknown:
        raise ValueError(f"ACT-DR5: unexpected redshiftType values {unknown}")
    return Catalogue(
        key="ACT-DR5", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, ~(np.asarray(z, float) > 0)),
        z_err=_nan_where(z_err, ~(np.asarray(z_err, float) > 0)),
        z_kind=[kind_of[t] for t in z_type],
        m500=_nan_where(m500, ~(np.asarray(m500, float) > 0)))


def normalise_spt(columns: Mapping) -> Catalogue:
    """SPT-SZ 2500d (Bocquet et al. 2019). REDSHIFT = 0 marks an unconfirmed
    candidate; SPECZ = 1 marks a spectroscopic redshift; M500 is in
    1e14 solar masses / h70."""
    name, ra, dec, z, z_err, specz, m500 = _need(
        columns, "SPT", "SPT_ID", "RA", "DEC", "REDSHIFT", "REDSHIFT_UNC", "SPECZ", "M500")
    z = np.asarray(z, float)
    confirmed = z > 0
    return Catalogue(
        key="SPT", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, ~confirmed),
        z_err=_nan_where(z_err, ~(np.asarray(z_err, float) > 0)),
        z_kind=[(SPECTROSCOPIC if s == 1 else PHOTOMETRIC) if ok else ""
                for s, ok in zip(np.asarray(specz), confirmed)],
        m500=_nan_where(m500, ~(np.asarray(m500, float) > 0) | ~confirmed))


def normalise_psz2(columns: Mapping) -> Catalogue:
    """Planck PSZ2 union catalogue R2.08 (Planck Collaboration XXVII 2016,
    Table 8). REDSHIFT = -1 and MSZ = 0 mean "none". The catalogue compiles
    redshifts from the literature and follow-up without recording how each was
    measured, so their kind is UNRECORDED. The MCXC, ACT, SPT and REDMAPPER
    columns are the collaboration's own cross-identifications."""
    upper = {k.upper(): v for k, v in columns.items()}
    name, ra, dec, z, msz = _need(upper, "PSZ2", "NAME", "RA", "DEC", "REDSHIFT", "MSZ")
    z = np.asarray(z, float)
    has_z = z > 0
    alt = []
    for i in range(len(name)):
        row = []
        for column in ("MCXC", "ACT", "SPT"):
            value = str(upper[column][i]).strip() if column in upper else ""
            if value:
                row.append(value)
        alt.append(row)
    return Catalogue(
        key="PSZ2", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, ~has_z),
        z_err=np.full(len(name), np.nan),
        z_kind=[UNRECORDED if ok else "" for ok in has_z],
        m500=_nan_where(msz, ~(np.asarray(msz, float) > 0)), alt_names=alt)


def normalise_mcxc(columns: Mapping) -> Catalogue:
    """MCXC at HEASARC (Piffaretti et al. 2011). Redshifts are those of the
    ROSAT and Einstein survey catalogues it merges, compiled from the
    literature without a per-cluster record of how each was measured, so their
    kind is UNRECORDED. mass_500 is in solar masses at HEASARC (3.4e14 for the
    first row in run 47069003336), not the 1e14 of the printed table."""
    name, alt_name, other, ra, dec, z, m500 = _need(
        columns, "MCXC", "name", "alt_name", "other_names", "ra", "dec", "redshift", "mass_500")
    z = np.asarray(z, float)
    has_z = z > 0
    return Catalogue(
        key="MCXC", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, ~has_z),
        z_err=np.full(len(name), np.nan),
        z_kind=[UNRECORDED if ok else "" for ok in has_z],
        m500=_nan_where(np.asarray(m500, float) / MSUN_PER_1E14,
                        ~(np.asarray(m500, float) > 0)),
        alt_names=[_split_names(a) + _split_names(o) for a, o in zip(alt_name, other)])


def normalise_abell(columns: Mapping) -> Catalogue:
    """Abell / ACO at HEASARC (Abell, Corwin & Olowin 1989). Only measured
    redshifts are used; the catalogue has no masses."""
    name, ra, dec, z = _need(columns, "Abell", "name", "ra", "dec", "redshift")
    z = np.asarray(z, float)
    has_z = z > 0
    return Catalogue(
        key="Abell", names=[str(n) for n in name], ra=np.asarray(ra, float),
        dec=np.asarray(dec, float), z=_nan_where(z, ~has_z),
        z_err=np.full(len(name), np.nan),
        z_kind=[UNRECORDED if ok else "" for ok in has_z],
        m500=np.full(len(name), np.nan))


NORMALISERS = {"eRASS1": normalise_erass1, "ACT-DR5": normalise_act_dr5,
               "SPT": normalise_spt, "PSZ2": normalise_psz2,
               "MCXC": normalise_mcxc, "Abell": normalise_abell}


def describe_columns(columns: Mapping, rows: int = 2) -> str:
    """A compact listing of raw columns (the --probe output)."""
    lines = []
    for name in columns:
        values = columns[name]
        sample = ", ".join(repr(v) for v in values[:rows])
        lines.append(f"      {name:<24} {str(values.dtype):<8} {sample[:110]}")
    return "\n".join(lines)
