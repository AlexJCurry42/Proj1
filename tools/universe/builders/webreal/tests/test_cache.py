"""The survey cache reads each remote file once, and the host gate backs off."""

import urllib.error

import numpy as np
import pytest

from tools.universe.builders.webreal import cache, net
from tools.universe.builders.webreal.catalog import Catalog


def _cat(n=5):
    return Catalog.build('desi_dr1', np.arange(n) * 1.0, np.zeros(n), np.full(n, 0.1),
                         np.zeros(n), np.arange(n))


def test_reads_once_then_hits_and_replaces_stale(tmp_path, monkeypatch):
    stamp = {'v': 'a'}
    monkeypatch.setattr(net, 'head', lambda url: net.RemoteFile(url, 10, stamp['v'], None))
    code = tmp_path / 'src.py'
    code.write_text('cuts v1')
    calls = []

    def load():
        calls.append(1)
        return _cat(), {'kept': 5}

    root = tmp_path / 'c'
    cat, report = cache.cached_catalog('desi_dr1', ['u'], str(code), load, root)
    assert len(calls) == 1 and report['cache'].startswith('stored')
    cat2, report2 = cache.cached_catalog('desi_dr1', ['u'], str(code), load, root)
    assert len(calls) == 1 and report2['cache'].startswith('hit') and report2['kept'] == 5
    assert np.array_equal(cat.uid, cat2.uid)
    first = sorted(root.glob('*.npz'))
    assert (root / cache.KEY_FILE).read_text() == first[0].name + '\n'
    stamp['v'] = 'b'                        # the remote file changed
    cache.cached_catalog('desi_dr1', ['u'], str(code), load, root)
    assert len(calls) == 2
    assert len(list(root.glob('*.npz'))) == 1 and sorted(root.glob('*.npz')) != first
    code.write_text('cuts v2')              # the reducing code changed
    cache.cached_catalog('desi_dr1', ['u'], str(code), load, root)
    assert len(calls) == 3


def test_busy_head_uses_existing_product(tmp_path, monkeypatch):
    code = tmp_path / 'src.py'
    code.write_text('x')
    monkeypatch.setattr(net, 'head', lambda url: net.RemoteFile(url, 1, None, None))
    cache.cached_catalog('sdss_dr17', ['u'], str(code), lambda: (_cat(), {}), tmp_path)

    def refuse(url):
        raise net.FetchError('busy')
    monkeypatch.setattr(net, 'head', refuse)
    _, report = cache.cached_catalog('sdss_dr17', ['u'], str(code),
                                     lambda: pytest.fail('must not read'), tmp_path)
    assert 'without revalidation' in report['cache']


def test_gate_pauses_and_gives_up(monkeypatch):
    clock = {'t': 0.0}
    monkeypatch.setattr(net.time, 'monotonic', lambda: clock['t'])

    def sleep(s):
        clock['t'] += s
    monkeypatch.setattr(net.time, 'sleep', sleep)
    attempts = []

    def action():
        attempts.append(clock['t'])
        raise urllib.error.HTTPError('https://h/x', 503, 'busy', None, None)
    gate = net._HostGate()
    monkeypatch.setattr(net, 'GATE', gate)
    with pytest.raises(net.FetchError, match='keeps answering busy'):
        net._retrying(action, 'GET', 'https://h/x')
    gaps = np.diff(attempts)
    # Pauses 60, 120, 240, 480, 900, 900 s: never a tight loop, and finite.
    assert gaps.min() >= 60 and list(gaps[:4]) == [60, 120, 240, 480]
    assert sum(gaps) <= net.BUSY_GIVE_UP_S


def test_tier_edges_are_the_agreed_list():
    from tools.universe.builders.webreal import outputs
    assert outputs.tier_intervals(max_fraction=1.0) == [
        (0.0, 0.01), (0.01, 0.05), (0.05, 0.10), (0.10, 0.20), (0.20, 0.30), (0.30, 0.40), (0.40, 0.70),
        (0.70, 1.00)]
    assert outputs.tier_intervals(max_fraction=0.10) == [(0.0, 0.01), (0.01, 0.05), (0.05, 0.10)]


def test_credits_meet_the_meta_rules():
    """Run 47260434774: assemble refused the 2MRS credit's http URL."""
    import json
    from tools.universe.builders.webreal import pipeline
    credits = json.loads(pipeline.CREDITS_PATH.read_text())
    for key, c in credits.items():
        assert c["url"] is None or c["url"].startswith("https://"), key
        assert c["short"] and c["text"] and c["license"], key
