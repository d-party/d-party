"""Shared pytest configuration.

Channels' ``RedisChannelLayer`` keeps a connection pool whose asyncio locks are
bound to the event loop of the first test that uses them; reusing it across the
fresh event loop that pytest-asyncio creates for each test
(``asyncio_default_fixture_loop_scope = "function"``) leads to
non-deterministic "bound to a different event loop" errors. Tests don't need a
real Redis, so we swap in the in-process ``InMemoryChannelLayer`` and clear the
cached backend around every test for full isolation.
"""

import fakeredis
import pytest


@pytest.fixture(autouse=True)
def use_in_memory_channel_layer(settings):
    settings.CHANNEL_LAYERS = {
        "default": {"BACKEND": "channels.layers.InMemoryChannelLayer"},
    }
    from channels import layers

    layers.channel_layers.backends.clear()
    yield
    layers.channel_layers.backends.clear()


@pytest.fixture(autouse=True)
def use_fake_presence_redis(monkeypatch):
    """在室情報（``streamer/presence.py``）を、テストごとに空の偽の Redis に持たせる。"""
    from streamer import presence

    client = fakeredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(presence, "_redis", client)
    return client


@pytest.fixture(autouse=True)
def use_local_memory_cache(settings):
    """Use an in-process cache so the stats cache needs no real Redis in tests.

    Each test gets its own ``LOCATION`` so cached statistics never leak between
    tests; ``cache.clear()`` keeps a single test's assertions isolated too.
    """
    from django.core.cache import cache

    settings.CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "stats-tests",
        },
    }
    cache.clear()
    yield
    cache.clear()


@pytest.fixture(autouse=True)
def stop_away_sweeper(monkeypatch):
    """離席者の掃除（ワーカーごとの常駐タスク）を止める。テストは ``sweep_away`` を直に呼ぶ。"""
    from streamer import consumers

    monkeypatch.setattr(consumers, "SWEEPER_ENABLED", False)


@pytest.fixture(autouse=True)
def forget_pending_room_deletes():
    """空になったルームの猶予つき削除の予約を、テストをまたいで残さない。

    予約（``consumers._pending_room_deletes``）はプロセス全体で持つので、前のテストのものが残ると
    後のテストのルームの扱いに混ざる。
    """
    yield
    from streamer import consumers

    consumers._pending_room_deletes.clear()


@pytest.fixture(autouse=True)
def forget_open_connections():
    """worker ごとの接続（``consumers._connections``）を、テストをまたいで残さない。

    閉じずに終わったテストの接続が残ると、後のテストが上限で断られる。上限で断ったことの記録の
    時刻も戻す。
    """
    yield
    from streamer import consumers

    consumers._connections.clear()
    consumers._connection_refused_logged_at = None
