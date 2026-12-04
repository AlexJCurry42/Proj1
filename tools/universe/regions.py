"""Writing a galaxy-model layer as brightness tiers split into sky regions.

FORMATS.md section 2a. The points arrive sorted by priority (brightest
first). Tier 0 takes the first tier_sizes[0] points as one all-sky file;
each further tier takes the next tier_sizes[k] points (the last tier takes
what is left) and is split into one file per HEALPix NESTED pixel of the
layer's order (contract.GALAXY_LAYERS) that holds any of them. More real
stars later are more tiers (or larger ones) of the same layer: the format
does not change.

    entries = write_region_layer(out_dir, layer='milkyway_stars', xyz=xyz_pc,
                                 tier_sizes=(20000, 200000), lattice=lattice, cls=cls,
                                 attrs={'abs_g': bins, 'bp_rp': bins}, simulated=False,
                                 source='...', license='...', credit_ids=['gaia_dr3'],
                                 build=build, extra={'selection': '...'})
"""

from pathlib import Path

import numpy as np

from . import upc
from .contract import GALAXY_LAYERS, GALAXY_SCALES
from .healpix import npix, vec2pix_nest


def file_id(layer: str, tier: int, region, order: int) -> str:
    """layer_t<k> for tier 0, layer_t<k>_r<pixel, zero-padded> for a region."""
    if region is None:
        return f'{layer}_t{tier}'
    return f'{layer}_t{tier}_r{region:0{len(str(npix(order) - 1))}d}'


def tier_of(count: int, tier_sizes) -> np.ndarray:
    """Tier index of each of `count` points in priority order."""
    if not tier_sizes or any(int(n) < 1 for n in tier_sizes):
        raise ValueError('tier_sizes must be positive counts')
    edges = np.cumsum([int(n) for n in tier_sizes])
    return np.minimum(np.searchsorted(edges, np.arange(count), side='right'), len(tier_sizes) - 1)


def write_region_layer(out_dir, *, layer: str, xyz, tier_sizes, lattice: upc.Lattice, cls, attrs: dict,
                       simulated: bool, source: str, license: str, credit_ids, build: str,
                       extra: dict | None = None) -> list:
    """Write every file of one layer; return [{'path', 'tier', 'region', 'count', 'bytes', 'sha256'}]."""
    spec = GALAXY_LAYERS[layer]
    xyz = np.asarray(xyz, dtype=np.float64)
    n = len(xyz)
    if list(attrs) != list(spec.attrs):
        raise ValueError(f'{layer}: attribute blocks must be {spec.attrs}, got {tuple(attrs)}')
    v = lattice.quantise(xyz)                       # raises if any point is outside the lattice
    tier = tier_of(n, tier_sizes)
    # The region of a point is that of its stored (quantised) position, which
    # is what a reader sees: a point 0.5 pc from a pixel edge stays in its file.
    region = vec2pix_nest(spec.healpix_order, lattice.positions(v))
    scales = {name: GALAXY_SCALES[name] for name in spec.scaled}
    out_dir = Path(out_dir)
    entries = []
    for k in range(int(tier.max()) + 1 if n else 0):
        in_tier = tier == k
        groups = [(None, in_tier)] if k == 0 else [(int(r), in_tier & (region == r))
                                                   for r in np.unique(region[in_tier])]
        for r, m in groups:
            if not m.any():
                continue
            name = file_id(layer, k, r, spec.healpix_order) + '.upc'
            result = upc.write_upc(
                out_dir / name, layer=layer, tier=k, fraction=None, unit='pc', origin='SSB',
                lattice=lattice, v=v[m], cls=np.asarray(cls)[m], simulated=simulated, source=source,
                license=license, credit_ids=list(credit_ids), build=build,
                attrs=[upc.Attr(a, np.asarray(values, dtype=np.uint8)[m]) for a, values in attrs.items()],
                extra={**(extra or {}), 'healpix_order': spec.healpix_order, 'region': r, 'attr_scales': scales})
            entries.append({'path': name, 'tier': k, 'region': r, **result})
    return entries
