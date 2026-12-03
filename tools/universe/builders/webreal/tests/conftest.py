"""Tests of the real-web builder: pure logic on synthetic inputs, no network.

Run from the repository root:
    python -m pytest tools/universe/builders/webreal/tests
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[5]))
