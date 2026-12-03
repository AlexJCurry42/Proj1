"""Builder: the Sun's neighbourhood (stars_near_t0.upc, stars_near_t1.upc, stars_named.json)."""

from __future__ import annotations

import argparse
import sys

from tools.universe.builders.nearby import probe


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", action="store_true",
                        help="only report which catalogue services answer and their schemas")
    args = parser.parse_args(argv)
    if args.probe:
        answered = probe.run()
        return 0 if any(v for k, v in answered.items() if k.startswith("gaia:")) else 1
    parser.error("only --probe is implemented yet")
    return 2


if __name__ == "__main__":
    sys.exit(main())
