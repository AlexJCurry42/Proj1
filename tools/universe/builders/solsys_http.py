"""Polite, cached HTTP GET for the Solar System builders.

One responsibility: fetch a URL at most once per cache lifetime, retrying
transient failures, identifying the client generically. Standard library only,
because the small-body and spacecraft builders also run in the monthly refresh,
which installs nothing.

The cache lives under $UNIVERSE_CACHE/solsys/ (the dev and build workflows
restore that directory between runs), so a re-run does not hit JPL or Wikimedia
again for data it already holds.
"""
from __future__ import annotations

import hashlib
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

# Generic identification: no personal details, per the project's rule for
# requests to outside services.
USER_AGENT = "planetarium-universe-builder/1 (static open-data pipeline on GitHub Actions)"

# JPL asks API users not to send concurrent requests; these builders are
# sequential and additionally pause between uncached requests to one host.
MIN_SECONDS_BETWEEN_REQUESTS = 0.4

# Transient statuses worth another attempt; anything else is a real answer.
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
ATTEMPTS = 4
BACKOFF_SECONDS = 5.0

_last_request_at = 0.0


class FetchError(RuntimeError):
    """A URL could not be fetched after every attempt."""


def cache_dir() -> Path:
    root = os.environ.get("UNIVERSE_CACHE")
    base = Path(root) if root else Path.cwd() / ".universe-cache"
    path = base / "solsys"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _cache_path(url: str, label: str) -> Path:
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    safe = "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in label)[:60]
    return cache_dir() / f"{safe}-{digest}"


def fetch(url: str, label: str, max_age_hours: float | None, timeout: float = 180.0,
          accept: Callable[[bytes], bool] | None = None) -> bytes:
    """Return the body of `url`, from the cache when it is fresh enough.

    `max_age_hours=None` means the resource never changes (a frozen image);
    a number bounds how stale a cached API answer may be. `accept`, when
    given, decides whether a body is a real answer: some services (Horizons)
    report a refused request with HTTP 200 and an explanation, which must be
    neither cached nor retried; `fetch` returns it uncached for the caller's
    parser to report.
    """
    path = _cache_path(url, label)
    if path.exists():
        age_hours = (time.time() - path.stat().st_mtime) / 3600.0
        if max_age_hours is None or age_hours <= max_age_hours:
            cached = path.read_bytes()
            if accept is None or accept(cached):
                return cached

    global _last_request_at
    last_error = "no attempt made"
    for attempt in range(1, ATTEMPTS + 1):
        wait = MIN_SECONDS_BETWEEN_REQUESTS - (time.monotonic() - _last_request_at)
        if wait > 0:
            time.sleep(wait)
        _last_request_at = time.monotonic()
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read()
            if accept is not None and not accept(body):
                return body
            tmp = path.with_suffix(".part")
            tmp.write_bytes(body)
            tmp.replace(path)
            return body
        except urllib.error.HTTPError as err:
            excerpt = err.read(300).decode("utf-8", "replace").replace("\n", " ")
            last_error = f"HTTP {err.code}: {excerpt}"
            if err.code not in RETRY_STATUSES:
                break
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            last_error = f"{type(err).__name__}: {err}"
        if attempt < ATTEMPTS:
            time.sleep(BACKOFF_SECONDS * attempt)
    raise FetchError(f"{label}: {last_error} [{url[:200]}]")
