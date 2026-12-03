"""Write the linear matter power spectrum the simulated fill is drawn from.

    python tools/universe/builders/fill_pk.py [OUT]   (needs camb; not a build step)

The fill's initial conditions are a Gaussian random field with the linear
matter power spectrum at z = 0 of the map's one cosmology (tools/universe/
cosmo.py: Planck 2018 TT,TE,EE+lowE+lensing, Planck Collaboration VI 2020,
A&A 641, A6, Table 2). The spectrum is computed once with CAMB and committed
as tools/universe/curated/fill_linear_pk.txt, so a build needs no CAMB and
cannot change because a library changed. Rerun this script only if the
cosmology changes; it prints sigma_8 for the check against Planck (0.8111).
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[1] / 'curated' / 'fill_linear_pk.txt'

# Planck 2018 TT,TE,EE+lowE+lensing (Table 2, column 6) and one 0.06 eV
# neutrino: the parameters tools/universe/cosmo.py is defined by.
PARAMS = dict(H0=67.36, ombh2=0.02237, omch2=0.1200, mnu=0.06, omk=0.0, tau=0.0544,
              As=float(np.exp(3.044)) * 1e-10, ns=0.9649)


def main(out=OUT) -> int:
    import camb

    pars = camb.set_params(WantTransfer=True, kmax=50.0, **PARAMS)
    pars.set_matter_power(redshifts=[0.0], kmax=50.0)
    res = camb.get_results(pars)
    h = PARAMS['H0'] / 100.0
    kh, _, pk = res.get_matter_power_spectrum(minkh=1e-4, maxkh=30.0, npoints=1000)
    sigma8 = float(res.get_sigma8_0())
    k_mpc, p_mpc = kh * h, pk[0] / h**3
    header = (f'Linear matter power spectrum at z = 0 for the simulated fill (web_fill).\n'
              f'CAMB {camb.__version__}, Planck 2018 TT,TE,EE+lowE+lensing: {PARAMS}\n'
              f'sigma_8 = {sigma8:.4f} (Planck 2018: 0.8111). Written by tools/universe/builders/fill_pk.py.\n'
              f'columns: k [1/Mpc], P(k) [Mpc^3] (no factors of h)')
    np.savetxt(out, np.column_stack([k_mpc, p_mpc]), fmt='%.8e', header=header)
    print(f'wrote {out}: {len(k_mpc)} rows, sigma_8 = {sigma8:.4f}')
    return 0


if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else OUT))
