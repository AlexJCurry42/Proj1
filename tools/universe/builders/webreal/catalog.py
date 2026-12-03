"""The common in-memory catalogue every source is reduced to.

Columns are parallel numpy arrays (16 million rows fit in about 0.6 GB).
A row is one spectrum of one galaxy or quasar as its survey published it:
position, heliocentric redshift, survey, kind, a stable id and a quality rank
used only to choose between duplicates.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, fields

import numpy as np

# Survey keys in order of precedence when two surveys hold the same object
# (best redshift precision first; DATA-DESIGN.md 2.6 step 2). The index is the
# `cls` source code of A4 and the key is the credit id of contract update U4.
SOURCES = ('desi_dr1', 'sdss_dr17', '6dfgs', '2mrs', 'milliquas')

# `cls` kind codes (A4).
KIND_GALAXY, KIND_RED, KIND_BLUE, KIND_QUASAR = 0, 1, 2, 3
KIND_NAMES = ('galaxy', 'red', 'blue', 'quasar')


@dataclass
class Catalog:
    ra: np.ndarray        # float64, degrees, ICRS
    dec: np.ndarray       # float64, degrees, ICRS
    z: np.ndarray         # float64, heliocentric redshift as catalogued
    src: np.ndarray       # uint8, index into SOURCES
    kind: np.ndarray      # uint8, KIND_*
    uid: np.ndarray       # uint64, stable id: a hash of (survey, the survey's own id)
    quality: np.ndarray   # float32, higher is better; compared only within one survey

    def __len__(self) -> int:
        return len(self.ra)

    def select(self, keep: np.ndarray) -> 'Catalog':
        return Catalog(**{f.name: getattr(self, f.name)[keep] for f in fields(self)})

    @staticmethod
    def concat(parts: list['Catalog']) -> 'Catalog':
        return Catalog(**{f.name: np.concatenate([getattr(p, f.name) for p in parts])
                          for f in fields(Catalog)})

    @staticmethod
    def build(source: str, ra, dec, z, kind, native_id, quality=None) -> 'Catalog':
        """Assemble a survey's rows; `native_id` is integers or strings."""
        count = len(ra)
        return Catalog(
            ra=np.asarray(ra, dtype=np.float64), dec=np.asarray(dec, dtype=np.float64),
            z=np.asarray(z, dtype=np.float64),
            src=np.full(count, SOURCES.index(source), dtype=np.uint8),
            kind=np.asarray(kind, dtype=np.uint8),
            uid=stable_ids(source, native_id),
            quality=(np.zeros(count, dtype=np.float32) if quality is None
                     else np.asarray(quality, dtype=np.float32)))

    def counts_by_source(self) -> dict[str, int]:
        tally = np.bincount(self.src, minlength=len(SOURCES))
        return {name: int(tally[i]) for i, name in enumerate(SOURCES)}

    def counts_by_kind(self) -> dict[str, int]:
        tally = np.bincount(self.kind, minlength=len(KIND_NAMES))
        return {name: int(tally[i]) for i, name in enumerate(KIND_NAMES)}


def _mix64(values: np.ndarray) -> np.ndarray:
    """SplitMix64 finaliser (Steele, Lea & Flood 2014): a bijection on uint64
    that turns structured ids (DESI TARGETIDs share high bits) into well-mixed ones."""
    x = values.astype(np.uint64, copy=True)
    with np.errstate(over='ignore'):
        x += np.uint64(0x9E3779B97F4A7C15)
        x ^= x >> np.uint64(30)
        x *= np.uint64(0xBF58476D1CE4E5B9)
        x ^= x >> np.uint64(27)
        x *= np.uint64(0x94D049BB133111EB)
        x ^= x >> np.uint64(31)
    return x


def stable_ids(source: str, native_id) -> np.ndarray:
    """A 64-bit id per object that depends only on the survey and the survey's
    own identifier, so it is the same in every build that contains the object."""
    salt = np.uint64(int.from_bytes(hashlib.sha256(source.encode()).digest()[:8], 'little'))
    native = np.asarray(native_id)
    if native.dtype.kind in 'iu':
        return _mix64(native.astype(np.uint64) ^ salt)
    as_int = np.fromiter(
        (int.from_bytes(hashlib.sha256(str(item).strip().encode()).digest()[:8], 'little')
         for item in native), dtype=np.uint64, count=len(native))
    return _mix64(as_int ^ salt)
