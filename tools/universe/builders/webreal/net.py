"""HTTP access for the real-web builder.

One polite client for every source: a generic User-Agent (no personal or
repository details), bounded retries with back-off, resumable ranged reads for
the multi-gigabyte catalogues, and a small on-disk cache for whole files.
Nothing here knows about astronomy.
"""

from __future__ import annotations

import hashlib
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

USER_AGENT = 'universe-map-builder/1.0 (python-urllib)'
CONNECT_TIMEOUT_S = 60
RETRIES = 5
BACKOFF_S = (2, 5, 15, 30, 60)
READ_BLOCK = 1 << 20


class FetchError(RuntimeError):
    """A source could not be read after every retry."""


@dataclass(frozen=True)
class RemoteFile:
    """What a HEAD request says about a remote file."""
    url: str
    size: int | None
    modified: str | None
    etag: str | None

    def identity(self) -> str:
        """A string that changes when the remote file changes."""
        return f'{self.url}|{self.size}|{self.modified}|{self.etag}'


def _request(url: str, headers: dict[str, str] | None = None, method: str = 'GET',
             data: bytes | None = None) -> urllib.request.Request:
    merged = {'User-Agent': USER_AGENT, 'Accept': '*/*'}
    merged.update(headers or {})
    return urllib.request.Request(url, headers=merged, method=method, data=data)


def _retrying(action, what: str):
    """Run `action()`; on a network error wait and try again, RETRIES times."""
    last: Exception | None = None
    for attempt in range(RETRIES):
        try:
            return action()
        except urllib.error.HTTPError as err:
            # 4xx other than "too many requests" will not get better by waiting.
            if 400 <= err.code < 500 and err.code != 429:
                raise FetchError(f'{what}: HTTP {err.code}') from err
            last = err
        except (urllib.error.URLError, OSError, TimeoutError) as err:
            last = err
        time.sleep(BACKOFF_S[min(attempt, len(BACKOFF_S) - 1)])
    raise FetchError(f'{what}: {last!r} after {RETRIES} attempts')


def head(url: str) -> RemoteFile:
    """Size and modification stamp of a remote file."""
    def action():
        with urllib.request.urlopen(_request(url, method='HEAD'), timeout=CONNECT_TIMEOUT_S) as r:
            size = r.headers.get('Content-Length')
            return RemoteFile(url, int(size) if size else None,
                              r.headers.get('Last-Modified'), r.headers.get('ETag'))
    return _retrying(action, f'HEAD {url}')


def get_bytes(url: str, start: int | None = None, stop: int | None = None,
              max_bytes: int = 256 << 20, timeout: int = 600) -> bytes:
    """A whole (small) response, or bytes [start, stop) of it, in memory."""
    headers = {}
    if start is not None:
        headers['Range'] = f'bytes={start}-{stop - 1}'

    def action():
        with urllib.request.urlopen(_request(url, headers), timeout=timeout) as r:
            if start is not None and r.status != 206:
                raise FetchError(f'{url}: server ignored the byte range (HTTP {r.status})')
            body = r.read(max_bytes + 1)
            if len(body) > max_bytes:
                raise FetchError(f'{url}: response larger than the {max_bytes} byte ceiling')
            return body
    return _retrying(action, f'GET {url}')


def post_form(url: str, fields: dict[str, str], max_bytes: int = 512 << 20,
              timeout: int = 900) -> bytes:
    """POST a form (TAP services) and return the whole response."""
    data = urllib.parse.urlencode(fields).encode()
    headers = {'Content-Type': 'application/x-www-form-urlencoded'}

    def action():
        with urllib.request.urlopen(_request(url, headers, 'POST', data), timeout=timeout) as r:
            body = r.read(max_bytes + 1)
            if len(body) > max_bytes:
                raise FetchError(f'{url}: response larger than the {max_bytes} byte ceiling')
            return body
    return _retrying(action, f'POST {url}')


def stream_range(url: str, start: int, stop: int, block: int = READ_BLOCK) -> Iterator[bytes]:
    """Yield bytes [start, stop) of a remote file in order.

    A dropped connection is resumed from the first byte not yet yielded, so a
    22 GB catalogue survives the occasional reset without starting again.
    """
    position = start
    failures = 0
    while position < stop:
        try:
            req = _request(url, {'Range': f'bytes={position}-{stop - 1}'})
            with urllib.request.urlopen(req, timeout=CONNECT_TIMEOUT_S) as r:
                if r.status != 206:
                    raise FetchError(f'{url}: server ignored the byte range (HTTP {r.status})')
                while position < stop:
                    chunk = r.read(min(block, stop - position))
                    if not chunk:
                        break
                    position += len(chunk)
                    failures = 0
                    yield chunk
        except FetchError:
            raise
        except (urllib.error.URLError, OSError, TimeoutError) as err:
            failures += 1
            if failures > RETRIES:
                raise FetchError(f'GET {url} at byte {position}: {err!r}') from err
            time.sleep(BACKOFF_S[min(failures - 1, len(BACKOFF_S) - 1)])


def cached_download(url: str, cache_dir: Path, name: str, sha256: str | None = None,
                    max_bytes: int = 512 << 20) -> Path:
    """Download a whole file once into `cache_dir/name`; verify sha256 if pinned.

    The file is written under a temporary name and renamed, so an interrupted
    download never leaves a truncated file that looks complete.
    """
    cache_dir.mkdir(parents=True, exist_ok=True)
    path = cache_dir / name
    if not path.exists():
        partial = path.with_name(path.name + '.part')
        written = 0
        info = head(url)
        with open(partial, 'wb') as out:
            if info.size is None:
                body = get_bytes(url, max_bytes=max_bytes)
                out.write(body)
                written = len(body)
            else:
                if info.size > max_bytes:
                    raise FetchError(f'{url}: {info.size} bytes exceeds the ceiling {max_bytes}')
                for chunk in stream_range(url, 0, info.size):
                    out.write(chunk)
                    written += len(chunk)
                if written != info.size:
                    raise FetchError(f'{url}: got {written} of {info.size} bytes')
        os.replace(partial, path)
    if sha256 is not None:
        actual = file_sha256(path)
        if actual != sha256:
            path.unlink()
            raise FetchError(f'{url}: sha256 {actual} does not match the pinned {sha256}')
    return path


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(READ_BLOCK), b''):
            digest.update(block)
    return digest.hexdigest()
