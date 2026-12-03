"""Galaxy kind and cosmic-web environment of fill points (DATA-DESIGN.md 3.4
steps 5-6), by the rules the real catalogue uses, so colour and filament
shading do not reveal the seam.

Kind: drawn per point from the real catalogue's mix in the same distance
shell (`kind_fractions` of the interchange: cls kinds 0 galaxy, 1 red,
2 blue, 3 quasar), with a deterministic uniform of the particle's index.
Beyond the deepest real shell no survey defines a mix: those points are
kind 0 ("galaxy", unclassified), not quasars, because the fill stands for
galaxies.

Environment: environment.classify_environment, the one implementation both
web builders use, applied to the fill's own ALL-SKY catalogue at sampling
fraction 1 (every particle with u < p, mask ignored), whose expected density
is exactly n_t(r), the density it was drawn with. The same shells are
classified as for the real catalogue (n_target from the interchange decides),
so the shipped fill points, a subset of that catalogue, carry tags made on a
field of the same density as the real one. Unclassified points keep cls
bit 7 clear (contract update U3).
"""

from __future__ import annotations

import numpy as np

from tools.universe import tiers

from . import environment, skyshells

# All-sky catalogue reaches this far beyond the outermost classified shell, so
# the classifier never sees its edge inside a classified shell (R_s <= 18 Mpc
# there, and the coverage test needs about 2.5 R_s).
ENV_MARGIN_MPC = 100.0


def environment_radius(ic) -> float:
    """Outer radius of the all-sky catalogue used for environments (0 if no
    shell is classified)."""
    ok = np.flatnonzero(environment.classifiable_shells(ic.n_target))
    return float(ic.edges[ok[-1] + 1] + ENV_MARGIN_MPC) if len(ok) else 0.0


def draw_kinds(r, index, level_index, seed, target) -> np.ndarray:
    """Kind per point (uint8) from the real mix of its shell."""
    shell = target.shell_of(r)
    kind = np.zeros(len(r), dtype=np.uint8)
    inside = shell != skyshells.OUTSIDE
    if not inside.any():
        return kind
    u = np.empty(len(r))
    for lv in np.unique(level_index):
        sel = level_index == lv
        u[sel] = tiers.uniform(index[sel], f'web_fill:{int(seed)}:L{int(lv) + 1}:kind')
    cum = np.cumsum(np.asarray(target.ic.kind_fractions, dtype=np.float64), axis=1)
    cum[:, -1] = 1.0 + 1e-12
    rows = cum[shell[inside]]
    kind[inside] = (u[inside, None] >= rows).sum(axis=1).astype(np.uint8)
    return kind


def classify(xyz, target, r_sample, log=None):
    """environment.classify_environment on the all-sky fill catalogue."""
    ic = target.ic

    def expected(points):
        r = np.sqrt(np.einsum('ij,ij->i', points, points))
        return np.where(r < r_sample, target.density(r), 0.0)

    return environment.classify_environment(xyz, ic.edges, ic.n_target, expected_density=expected, log=log)
