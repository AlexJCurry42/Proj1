"""Polite HTTP for the nearby builders: retries, a size ceiling, an on-disk cache.

Public astronomy services are shared and sometimes slow. Every request here
identifies the client generically, is retried with a growing pause, is read
with a hard size ceiling (a misbehaving endpoint cannot fill the runner's
disk), and is cached by a key the caller chooses so a re-run asks nothing
twice. No personal detail of the repository or its owner is ever sent.
"""

from __future__ import annotations

import hashlib
import time
import urllib.error
import urllib.request
from pathlib import Path

USER_AGENT = "universe-map-builder/1.0 (planetarium data pipeline)"


class FetchError(RuntimeError):
    """A request failed after every retry, or broke a stated expectation."""


def fetch(url: str, *, data: bytes | None = None, timeout: float = 300.0, retries: int = 3,
          pause: float = 10.0, max_bytes: int = 400_000_000, sleep=time.sleep) -> bytes:
    """GET (or POST when ``data`` is given) with retries; returns the body.

    Raises FetchError carrying the last error and, for HTTP errors, the start
    of the response body (TAP services explain a rejected query there).
    """
    return fetch_with_url(url, data=data, timeout=timeout, retries=retries, pause=pause,
                          max_bytes=max_bytes, sleep=sleep)[0]


def fetch_with_url(url: str, *, data: bytes | None = None, timeout: float = 300.0,
                   retries: int = 3, pause: float = 10.0, max_bytes: int = 400_000_000,
                   sleep=time.sleep) -> tuple[bytes, str]:
    """As fetch, also returning the final URL after redirects.

    An asynchronous TAP service answers a job submission with a redirect to
    the job; the final URL is how the caller learns where its job lives.
    """
    last = "no attempt made"
    for attempt in range(1, retries + 1):
        request = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT})
        if data is not None:
            request.add_header("Content-Type", "application/x-www-form-urlencoded")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read(max_bytes + 1)
                final_url = response.geturl()
            if len(body) > max_bytes:
                raise FetchError(f"{url}: response exceeds the {max_bytes}-byte ceiling")
            return body, final_url
        except urllib.error.HTTPError as e:
            detail = e.read(600).decode("utf-8", "replace").strip()
            last = f"HTTP {e.code} {e.reason}: {' '.join(detail.split())[:300]}"
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            last = f"{type(e).__name__}: {e}"
        if attempt < retries:
            sleep(pause * attempt)
    raise FetchError(f"{url}: failed after {retries} attempts; last error: {last}")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def cached(cache: Path, key: str, suffix: str, produce) -> tuple[bytes, bool]:
    """Return (bytes, was_cached) for ``key``: from ``cache`` if present, else ``produce()``.

    The cache file name is the sha256 of the key, so any change to a URL or a
    query is a different entry; nothing stale can answer a new question.
    """
    path = cache / f"{sha256_hex(key.encode('utf-8'))[:32]}{suffix}"
    if path.is_file():
        return path.read_bytes(), True
    body = produce()
    tmp = path.with_suffix(path.suffix + ".part")
    tmp.write_bytes(body)
    tmp.replace(path)
    return body, False


def fetch_pinned(url: str, sha256: str, cache: Path, **kwargs) -> tuple[bytes, bool]:
    """Fetch a frozen file and refuse it unless its sha256 is the pinned one.

    The check runs before the body is cached, so a wrong download is never
    kept, and again on a cache hit, so a damaged cache file cannot pass.
    """
    def produce() -> bytes:
        body = fetch(url, **kwargs)
        if sha256_hex(body) != sha256:
            raise FetchError(f"{url}: sha256 {sha256_hex(body)} differs from the pinned {sha256}")
        return body

    body, was_cached = cached(cache, f"pinned:{url}:{sha256}", ".bin", produce)
    if sha256_hex(body) != sha256:
        raise FetchError(f"cached copy of {url} is damaged (sha256 {sha256_hex(body)}); delete the cache")
    return body, was_cached
