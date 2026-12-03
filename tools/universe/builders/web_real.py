#!/usr/bin/env python3
"""Build the real galaxy web of the Map of the universe (web_real_t*.upc).

    python tools/universe/builders/web_real.py --sample     small, fast, every code path
    python tools/universe/builders/web_real.py              the full build
    python tools/universe/builders/web_real.py --probe      print what each source serves

Outputs go to $UNIVERSE_OUT/web/, downloads to $UNIVERSE_CACHE. The work is in
the `webreal` package next to this file; see its module docstring for the map.
"""

import sys
from pathlib import Path

# Run as a script, Python puts this file's directory on the path, not the
# repository root that the `tools.universe` package lives under.
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.universe.builders.webreal import cli  # noqa: E402

if __name__ == '__main__':
    sys.exit(cli.main())
