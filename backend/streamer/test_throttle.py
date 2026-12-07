"""WebSocket の action の流量制限（``throttle.py`` と consumer への組み込み）のテスト。"""

import logging

import pytest

from . import throttle
from .test_consumer_actions import OPTION, _drain, _room_with_guests
from .throttle import ActionThrottle, Rate, TokenBucket

pytestmark = pytest.mark.django_db(transaction=True)

# 拡張機能のホストは 5 秒ごとに video_operation を送る（RoomSession の HEARTBEAT_MS）。
ACTION_HEARTBEAT_PER_SECOND = 1 / 5


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_bucket_allows_a_burst_then_refills_over_time():
    clock = FakeClock()
    bucket = TokenBucket(Rate(burst=3, per_second=2), clock)

    assert [bucket.take() for _ in range(4)] == [True, True, True, False]

    clock.now = 0.5  # 1 回分たまる
    assert bucket.take()
    assert not bucket.take()


def test_bucket_does_not_save_more_than_the_burst():
    clock = FakeClock()
    bucket = TokenBucket(Rate(burst=2, per_second=10), clock)

    clock.now = 60.0
    assert [bucket.take() for _ in range(3)] == [True, True, False]


def test_actions_without_a_rate_are_not_limited():
    throttle_ = ActionThrottle({"reaction": Rate(burst=1, per_second=0)})

    assert throttle_.allow("reaction")
    assert not throttle_.allow("reaction")
    assert all(throttle_.allow("delete_room") for _ in range(100))


def test_every_rate_lets_the_extension_heartbeat_through():
    """拡張機能のホストは 5 秒ごとに video_operation を送る。どの上限もそれを下回らない。"""
    assert (
        throttle.ACTION_RATES["video_operation"].per_second
        >= ACTION_HEARTBEAT_PER_SECOND
    )
    for rate in throttle.ACTION_RATES.values():
        assert rate.burst >= 1
        assert rate.per_second > 0


@pytest.fixture
def tight_reactions(monkeypatch):
    """リアクションを 3 回までにする（時間がたっても増えない）。"""
    monkeypatch.setitem(throttle.ACTION_RATES, "reaction", Rate(burst=3, per_second=0))


async def test_reactions_over_the_limit_are_not_broadcast(tight_reactions, caplog):
    caplog.set_level(logging.WARNING, logger="streamer.consumers")
    host, _, [(guest, _)] = await _room_with_guests("guest")

    for _ in range(10):
        await host.send_json_to(
            {"action": "reaction", "reaction_type": "smile", "request_id": 1}
        )

    received = [m for m in await _drain(guest) if m["action"] == "reaction"]
    assert len(received) == 3
    throttled = [
        r for r in caplog.records if getattr(r, "event", None) == "action_throttled"
    ]
    # 捨てるたびではなく、接続と action の組ごとに 1 回だけ。
    assert len(throttled) == 1
    assert throttled[0].action == "reaction"
    await host.disconnect()
    await guest.disconnect()


async def test_effects_are_limited_far_below_reactions():
    """画面全体をおおうので、連打しても配るのは既定の burst（2 回）まで。"""
    host, _, [(guest, _)] = await _room_with_guests("guest")

    for _ in range(10):
        await host.send_json_to(
            {"action": "effect", "effect_type": "fireworks", "request_id": 1}
        )

    received = [m for m in await _drain(guest) if m["action"] == "effect"]
    assert len(received) == throttle.ACTION_RATES["effect"].burst == 2
    await host.disconnect()
    await guest.disconnect()


async def test_limits_are_per_connection(tight_reactions):
    host, _, [(guest, _)] = await _room_with_guests("guest")

    for communicator in (host, guest):
        for _ in range(5):
            await communicator.send_json_to(
                {"action": "reaction", "reaction_type": "smile", "request_id": 1}
            )

    assert len([m for m in await _drain(guest) if m["action"] == "reaction"]) == 3
    assert len([m for m in await _drain(host) if m["action"] == "reaction"]) == 3
    await host.disconnect()
    await guest.disconnect()


async def test_throttled_messages_are_dropped_before_validation(monkeypatch):
    """上限を超えた分は中身を見ずに捨てる（壊れた入力でも切断しない）。"""
    monkeypatch.setitem(
        throttle.ACTION_RATES, "video_operation", Rate(burst=1, per_second=0)
    )
    host, _, [(guest, _)] = await _room_with_guests("guest")

    await host.send_json_to(
        {
            "action": "video_operation",
            "operation": "playing",
            "option": OPTION,
            "request_id": 1,
        }
    )
    # 検証すれば 1008 で閉じる入力。
    await host.send_json_to({"action": "video_operation", "request_id": 2})

    received = [m for m in await _drain(guest) if m["action"] == "video_operation"]
    assert len(received) == 1
    assert await host.receive_nothing()
    await host.disconnect()
    await guest.disconnect()
