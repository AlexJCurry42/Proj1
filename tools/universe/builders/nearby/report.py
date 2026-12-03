"""The run summary and the validation gate every nearby builder shares.

A builder records stage counts and timings with ``stage`` and its sanity
checks with ``check``; ``gate`` stops the build before anything is written
if any check failed, so a log alone shows what ran and why it stopped.
"""

from __future__ import annotations

import time


class ValidationError(RuntimeError):
    """One or more sanity checks failed; nothing may be written."""


class Report:
    def __init__(self, title: str, log=print):
        self.title = title
        self.log = log
        self.start = time.monotonic()
        self.failures: list[str] = []
        self.log(f"== {title}")

    def stage(self, label: str, value) -> None:
        """One line of the summary: a count, a size or a fact, with the elapsed time."""
        if isinstance(value, int):
            value = f"{value:,}"
        self.log(f"  [{time.monotonic() - self.start:7.1f} s] {label}: {value}")

    def check(self, label: str, ok: bool, detail: str = "") -> bool:
        """Record one sanity check; a failure is remembered for ``gate``."""
        self.log(f"  check {'PASS' if ok else 'FAIL'}: {label}" + (f" ({detail})" if detail else ""))
        if not ok:
            self.failures.append(f"{label}" + (f": {detail}" if detail else ""))
        return ok

    def gate(self) -> None:
        """Raise ValidationError if any check failed."""
        if self.failures:
            raise ValidationError(f"{self.title}: {len(self.failures)} check(s) failed: "
                                  + "; ".join(self.failures))
        self.log(f"  all checks passed ({time.monotonic() - self.start:.1f} s)")
