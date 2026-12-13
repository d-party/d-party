"""WebSocket の action の流量制限（``throttle.py`` と consumer への組み込み）のテスト。"""

import logging

import pytest

from . import throttle
from .factories import CREATE_OPTION
from .testing import (
    events,
    received_before_a_notification,
    received_before_a_reaction,
    room_with_guests,
    settled,
)
from .throttle import ActionThrottle, Rate, TokenBucket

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
    assert all(throttle_.allow("join") for _ in range(100))


def test_deleting_a_room_is_limited():
    """``delete_room`` は DB のトランザクションになるので、連打させない（拡張機能は 1 回しか送らない）。"""
    throttle_ = ActionThrottle(clock=FakeClock())

    allowed = [throttle_.allow("delete_room") for _ in range(10)]

    assert allowed.count(True) == throttle.ACTION_RATES["delete_room"].burst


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


@pytest.mark.django_db(transaction=True)
class TestThrottledActions:
    """consumer は上限を超えた action を、検証も配信もせずに黙って捨てる（接続は切らない）。"""

    async def test_reactions_over_the_limit_are_not_broadcast(
        self, tight_reactions, caplog
    ):
        """上限を超えたリアクションは配らず、捨てたことを 1 回だけ記録する。"""
        caplog.set_level(logging.WARNING, logger="streamer.consumers")
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]

        for _ in range(10):
            await host.send_json_to(
                {"action": "reaction", "reaction_type": "smile", "request_id": 1}
            )

        # 番兵（流量の上限に掛からない操作の通知）が届けば、10 回分の処理は終わっている。
        received = await received_before_a_notification(host, guest)
        assert [m["action"] for m in received] == ["reaction"] * 3
        throttled = events(caplog, "action_throttled")
        # 捨てるたびではなく、接続と action の組ごとに 1 回だけ。
        assert len(throttled) == 1
        assert throttled[0].action == "reaction"
        await party.close()

    async def test_effects_are_limited_far_below_reactions(self):
        """画面全体をおおうので、連打しても配るのは既定の burst（2 回）まで。"""
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]

        for _ in range(10):
            await host.send_json_to(
                {"action": "effect", "effect_type": "fireworks", "request_id": 1}
            )

        # リアクションはエフェクトの上限に掛からないので、番兵にする。
        received = await received_before_a_reaction(host, guest)
        assert [m["action"] for m in received] == ["effect"] * 2
        assert throttle.ACTION_RATES["effect"].burst == 2
        await party.close()

    async def test_limits_are_per_connection(self, tight_reactions):
        """上限は接続ごと。ほかの人が使い切っても、自分の分は減らない。"""
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]

        for communicator in (host, guest):
            for _ in range(5):
                await communicator.send_json_to(
                    {"action": "reaction", "reaction_type": "smile", "request_id": 1}
                )

        # 送り主ごとに番兵を送る（リアクションは上限を使い切ったので、操作の通知にする）。
        for sender, receiver in ((host, guest), (guest, host)):
            received = await received_before_a_notification(sender, receiver)
            assert [m["action"] for m in received] == ["reaction"] * 3
        await party.close()

    async def test_throttled_messages_are_dropped_before_validation(self, monkeypatch):
        """上限を超えた分は中身を見ずに捨てる（壊れた入力でも切断しない）。"""
        monkeypatch.setitem(
            throttle.ACTION_RATES, "video_operation", Rate(burst=1, per_second=0)
        )
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]

        await host.send_json_to(
            {
                "action": "video_operation",
                "operation": "playing",
                "option": {**CREATE_OPTION, "paused": False},
                "request_id": 1,
            }
        )
        # 検証すれば 1008 で閉じる入力。
        await host.send_json_to({"action": "video_operation", "request_id": 2})

        received = await received_before_a_reaction(host, guest)
        assert [m["action"] for m in received] == ["video_operation"]
        # 2 通目を検証していれば 1008 で閉じ、番兵のリアクションが届かずに落ちる。ホストへも何も返らない。
        await settled(host)
        await party.close()
