"""在室情報（``presence.py``。Redis）のテスト。conftest が偽の Redis を差し込む。"""

import json
import uuid
from dataclasses import asdict

import pytest
import redis

from . import presence
from .playback import Outcome, Playback, Status
from .presence import ROOM_TTL_SECONDS as ROOM_TTL
from .presence import Member, RoomLostError


def _member(room_id, name="user", *, is_host=False) -> Member:
    return Member(
        room_id=room_id,
        user_id=uuid.uuid4(),
        user_name=name,
        user_icon="icon",
        is_host=is_host,
    )


def _room() -> uuid.UUID:
    room_id = uuid.uuid4()
    presence.open_room(room_id, "1")
    return room_id


def test_members_are_listed_in_the_order_they_entered():
    room_id = _room()
    host = _member(room_id, "ねずこ", is_host=True)
    guests = [_member(room_id, f"guest{i}") for i in range(12)]
    for member in [host, *guests]:
        presence.add_member(member)

    listed = presence.list_members(room_id)

    assert [user["user_name"] for user in listed] == [
        "ねずこ",
        *(f"guest{i}" for i in range(12)),
    ]
    assert listed[0] == {
        "user_id": str(host.user_id),
        "user_name": "ねずこ",
        "user_icon": "icon",
        "is_host": True,
    }
    assert not any(user["is_host"] for user in listed[1:])
    assert presence.count_members(room_id) == 13


def test_an_empty_room_lists_nobody():
    assert presence.list_members(_room()) == []


def test_state_tells_the_host_and_the_part_being_played():
    room_id = _room()
    host, guest = _member(room_id, is_host=True), _member(room_id)
    presence.add_member(host)
    presence.add_member(guest)
    presence.set_part_id(room_id, "2")

    assert presence.state(room_id, host.user_id) == (True, "2")
    assert presence.state(room_id, guest.user_id) == (False, "2")


def test_state_of_a_room_that_is_not_here_raises():
    with pytest.raises(RoomLostError):
        presence.state(uuid.uuid4(), uuid.uuid4())


def test_removing_a_member_reports_who_is_left():
    room_id = _room()
    first, second = _member(room_id), _member(room_id)
    presence.add_member(first)
    presence.add_member(second)

    assert presence.remove_member(room_id, first.user_id) == 1
    assert [user["user_id"] for user in presence.list_members(room_id)] == [
        str(second.user_id)
    ]
    assert presence.remove_member(room_id, second.user_id) == 0
    # もういない人は消さない。
    assert presence.remove_member(room_id, second.user_id) is None


def test_the_earliest_member_left_becomes_the_host():
    room_id = _room()
    host, second, third = (
        _member(room_id, is_host=True),
        _member(room_id),
        _member(room_id),
    )
    for member in (host, second, third):
        presence.add_member(member)
    presence.remove_member(room_id, host.user_id)

    assert presence.promote_next_host(room_id) == second.user_id
    assert presence.state(room_id, second.user_id)[0] is True
    assert presence.state(room_id, third.user_id)[0] is False


def test_nobody_is_promoted_in_an_empty_room():
    assert presence.promote_next_host(_room()) is None


def test_promotion_picks_again_when_the_members_change_meanwhile(monkeypatch):
    """選んでから昇格させるまでに抜けた人を、ホストにしない。"""
    room_id = _room()
    leaving, staying = _member(room_id), _member(room_id)
    presence.add_member(leaving)
    presence.add_member(staying)
    pipeline_class = type(presence._client().pipeline())
    original = pipeline_class.multi
    calls = []

    def multi(self):
        calls.append(1)
        if len(calls) == 1:
            # 別の接続が、選ばれた人を退室させる（その中の multi も数える）。
            presence.remove_member(room_id, leaving.user_id)
        return original(self)

    monkeypatch.setattr(pipeline_class, "multi", multi)

    assert presence.promote_next_host(room_id) == staying.user_id
    assert len(calls) == 3
    assert presence.state(room_id, staying.user_id)[0] is True


def test_a_member_who_left_while_listing_is_skipped():
    room_id = _room()
    gone, here = _member(room_id), _member(room_id)
    presence.add_member(gone)
    presence.add_member(here)
    # 順序には残っているが、名前はもう無い（退室の途中）。
    presence._client().hdel(presence._members(room_id), str(gone.user_id))

    assert [user["user_id"] for user in presence.list_members(room_id)] == [
        str(here.user_id)
    ]


def test_counts_of_several_rooms_keep_their_order():
    rooms = [_room() for _ in range(3)]
    presence.add_member(_member(rooms[0]))
    presence.add_member(_member(rooms[2]))
    presence.add_member(_member(rooms[2]))

    assert presence.count_members_of(rooms) == [1, 0, 2]
    assert presence.count_members_of([]) == []


def test_entries_count_everyone_who_entered_but_not_a_resume():
    """延べ人数は入室順の採番。退室しても減らず、再接続で戻っても増えない。"""
    room_id = _room()
    host = _enter(room_id, "host", is_host=True)
    guest = _enter(room_id, "guest", conn="conn-2")
    presence.remove_member(room_id, guest.user_id)
    assert presence.mark_away(room_id, host.user_id, "conn-1", deadline=100.0)
    assert presence.resume(room_id, host.token, "conn-9") is not None

    assert presence.count_entries(room_id) == 2
    assert presence.count_entries(uuid.uuid4()) == 0


def test_closing_a_room_removes_everything():
    room_id = _room()
    presence.add_member(_member(room_id, is_host=True))

    presence.close_room(room_id)

    assert presence.room_exists(room_id) is False
    assert presence.count_members(room_id) == 0
    assert presence._client().keys("dparty:*") == []


def test_every_key_expires():
    """閉じ損ねたルームのキーが残り続けない。"""
    room_id = _room()
    host = _member(room_id, is_host=True)
    presence.add_member(host, "conn-1")
    presence.set_part_id(room_id, "2")
    presence.promote_next_host(room_id)
    assert presence.mark_away(room_id, host.user_id, "conn-1", deadline=100.0)

    client = presence._client()
    for key in [*presence._keys(room_id), presence.AWAY]:
        assert 0 < client.ttl(key) <= presence.ROOM_TTL_SECONDS


def test_a_write_after_closing_does_not_leave_a_key_forever():
    room_id = _room()
    presence.close_room(room_id)

    presence.set_part_id(room_id, "2")

    assert presence._client().ttl(presence._meta(room_id)) > 0
    # 目印は無いので、ルームが戻ったことにはならない。
    assert presence.room_exists(room_id) is False


def test_the_client_is_built_once_from_the_settings(monkeypatch, settings):
    settings.PRESENCE_REDIS_URL = "redis://presence.invalid:6380/2"
    monkeypatch.setattr(presence, "_redis", None)

    client = presence._client()

    assert isinstance(client, redis.Redis)
    kwargs = client.connection_pool.connection_kwargs
    assert (kwargs["host"], kwargs["port"], kwargs["db"]) == (
        "presence.invalid",
        6380,
        2,
    )
    assert kwargs["socket_timeout"] == presence.SOCKET_TIMEOUT_SECONDS
    assert presence._client() is client


# --- 離席と再接続 -------------------------------------------------------------


def _enter(room_id, name="user", *, conn="conn-1", is_host=False) -> Member:
    member = _member(room_id, name, is_host=is_host)
    member.token = f"{member.user_id}.secret-{name}"
    presence.add_member(member, conn)
    return member


def test_the_resume_token_is_never_listed():
    room_id = _room()
    _enter(room_id, is_host=True)

    (listed,) = presence.list_members(room_id)

    assert set(listed) == {"user_id", "user_name", "user_icon", "is_host"}


def test_a_room_without_a_host_gets_one_when_someone_enters():
    room_id = _room()
    host = _enter(room_id, is_host=True)
    guest = _enter(room_id)
    assert presence.ensure_host(room_id) is None
    presence.remove_member(room_id, host.user_id)
    presence.remove_member(room_id, guest.user_id)
    assert presence.ensure_host(room_id) is None

    back = _enter(room_id)
    assert back.is_host is False
    assert presence.ensure_host(room_id) == back.user_id
    _enter(room_id)

    assert presence.ensure_host(room_id) is None
    assert presence.state(room_id, back.user_id)[0] is True


def test_entering_before_the_host_is_handed_over_picks_the_same_host():
    """ホストが抜けてから委譲されるまでの間に入った人ではなく、委譲と同じ人を選ぶ。"""
    room_id = _room()
    host = _enter(room_id, is_host=True)
    oldest = _enter(room_id)
    presence.remove_member(room_id, host.user_id)

    _enter(room_id)

    assert presence.ensure_host(room_id) == oldest.user_id
    assert presence.promote_next_host(room_id) == oldest.user_id


def test_a_member_written_before_reconnecting_existed_cannot_be_resumed():
    """Pod の入れ替え中は、前の版が書いた在室者（token も conn も無い）が混ざる。"""
    room_id = _room()
    member = _enter(room_id)
    presence._client().hset(
        presence._keys(room_id)[1],
        str(member.user_id),
        json.dumps({"user_name": "old", "user_icon": ""}),
    )

    assert presence.resume(room_id, f"{member.user_id}.x", "conn") is None
    assert presence.mark_away(room_id, member.user_id, "conn", 0) is False
    assert presence.remove_member(room_id, member.user_id, "conn") is None
    assert presence.remove_member(room_id, member.user_id) == 0


def test_an_away_member_stays_listed_and_resumes_as_the_same_member():
    room_id = _room()
    host = _enter(room_id, "host", is_host=True)
    _enter(room_id, "guest", conn="conn-2")

    assert presence.mark_away(room_id, host.user_id, "conn-1", deadline=100.0)

    assert [user["user_name"] for user in presence.list_members(room_id)] == [
        "host",
        "guest",
    ]
    assert presence.expired_away(99.0) == []
    resumed = presence.resume(room_id, host.token, "conn-9")
    assert resumed is not None
    member, previous = resumed
    assert (member.user_id, member.user_name, member.is_host) == (
        host.user_id,
        "host",
        True,
    )
    assert (member.token, previous) == (host.token, "conn-1")
    # 戻ったので、期限が来ても掃除されない。
    assert presence.expired_away(1000.0) == []
    assert presence.expire_away(str(room_id), str(host.user_id), 1000.0) is None


@pytest.mark.parametrize(
    "token",
    ["", "not-a-uuid.secret", "{user_id}.wrong", "{other}.secret-user"],
)
def test_a_wrong_token_resumes_nobody(token):
    room_id = _room()
    member = _enter(room_id)
    token = token.format(user_id=member.user_id, other=uuid.uuid4())

    assert presence.resume(room_id, token, "conn-9") is None


def test_a_connection_that_was_superseded_cannot_touch_the_member():
    """再接続に取って代わられた古い接続の後始末は、戻った参加者を離席にも退室にもしない。"""
    room_id = _room()
    member = _enter(room_id, conn="old")
    assert presence.resume(room_id, member.token, "new") is not None

    assert presence.mark_away(room_id, member.user_id, "old", deadline=0.0) is False
    assert presence.remove_member(room_id, member.user_id, "old") is None

    assert presence.expired_away(1000.0) == []
    assert presence.count_members(room_id) == 1
    assert presence.remove_member(room_id, member.user_id, "new") == 0


def test_an_away_member_who_does_not_come_back_is_removed_once():
    room_id = _room()
    host = _enter(room_id, "host", is_host=True)
    _enter(room_id, "guest", conn="conn-2")
    presence.mark_away(room_id, host.user_id, "conn-1", deadline=100.0)

    assert presence.expired_away(100.0) == [(str(room_id), str(host.user_id))]
    # 期限の前には消さない。
    assert presence.expire_away(str(room_id), str(host.user_id), 99.0) is None
    gone = presence.expire_away(str(room_id), str(host.user_id), 100.0)

    assert gone is not None
    assert (gone.user_id, gone.user_name, gone.is_host) == (host.user_id, "host", True)
    assert [user["user_name"] for user in presence.list_members(room_id)] == ["guest"]
    # 別のワーカーの掃除が重なっても、2 回目は何もしない。
    assert presence.expire_away(str(room_id), str(host.user_id), 100.0) is None
    assert presence.expired_away(1000.0) == []
    # 掃除された後のトークンでは戻れない。
    assert presence.resume(room_id, host.token, "conn-9") is None


def test_the_away_mark_of_a_closed_room_is_just_dropped():
    room_id = _room()
    member = _enter(room_id)
    presence.mark_away(room_id, member.user_id, "conn-1", deadline=100.0)
    presence.close_room(room_id)

    assert presence.expire_away(str(room_id), str(member.user_id), 100.0) is None
    assert presence.expired_away(1000.0) == []


def test_a_resume_racing_the_sweep_wins_or_loses_as_a_whole(monkeypatch):
    """掃除が読んでから消すまでの間に戻ってきたら、掃除はやり直して何もしない。"""
    room_id = _room()
    member = _enter(room_id)
    presence.mark_away(room_id, member.user_id, "conn-1", deadline=100.0)
    pipeline_class = type(presence._client().pipeline())
    original = pipeline_class.multi
    calls = []

    def multi(self):
        calls.append(1)
        if len(calls) == 1:
            assert presence.resume(room_id, member.token, "conn-9") is not None
        return original(self)

    monkeypatch.setattr(pipeline_class, "multi", multi)

    assert presence.expire_away(str(room_id), str(member.user_id), 100.0) is None
    assert presence.count_members(room_id) == 1


def test_the_host_goes_to_someone_present_before_someone_away():
    room_id = _room()
    host = _enter(room_id, "host", is_host=True)
    away = _enter(room_id, "away", conn="conn-2")
    present = _enter(room_id, "present", conn="conn-3")
    presence.mark_away(room_id, away.user_id, "conn-2", deadline=100.0)
    presence.remove_member(room_id, host.user_id)

    assert presence.promote_next_host(room_id) == present.user_id

    # 全員が離席なら、最も早く入った人（戻ってくればその人がホスト）。
    presence.mark_away(room_id, present.user_id, "conn-3", deadline=100.0)
    assert presence.promote_next_host(room_id) == away.user_id


# --- 再生状態 -------------------------------------------------------------------


def _playing(rev: int = 1) -> Playback:
    return Playback(rev=rev, part_id="1", time=10.0, paused=False, rate=1.0, at=1000)


def test_a_room_has_no_playback_until_it_is_started():
    state, now_ms = presence.read_playback(_room())

    assert state is None
    assert now_ms > 0


def test_playback_stored_by_the_previous_release_is_read_and_carried_on():
    """デプロイの途中は新旧の Pod が並ぶ。前の版が書いた ``changed`` 付きの状態も読んで続ける。"""
    room_id = _room()
    raw = json.dumps({**asdict(_playing(4)), "changed": 1000})
    presence._client().set(presence._playback(room_id), raw)

    assert presence.read_playback(room_id)[0] == _playing(4)
    outcome, _, _ = presence.update_playback(
        room_id,
        uuid.uuid4(),
        lambda state, *_: Outcome(Status.APPLIED, _playing(state.rev + 1), store=True),
    )
    assert outcome.state == _playing(5)
    assert presence.read_playback(room_id)[0] == _playing(5)


def test_update_playback_tells_the_step_who_the_host_is_and_stores_the_result():
    room_id = _room()
    host, guest = _member(room_id, is_host=True), _member(room_id)
    presence.add_member(host)
    presence.add_member(guest)
    seen = []

    def step(state, now_ms, is_host):
        seen.append((state, is_host))
        return Outcome(
            Status.APPLIED, _playing((state.rev if state else 0) + 1), store=True
        )

    first, now_ms, by_host = presence.update_playback(room_id, host.user_id, step)
    second, _, by_guest = presence.update_playback(room_id, guest.user_id, step)

    assert (by_host, by_guest) == (True, False)
    assert seen == [(None, True), (_playing(1), False)]
    assert (first.state.rev, second.state.rev) == (1, 2)
    assert presence.read_playback(room_id)[0] == _playing(2)
    assert abs(presence.read_playback(room_id)[1] - now_ms) < 60_000
    assert 0 < presence._client().ttl(presence._playback(room_id)) <= ROOM_TTL


def test_update_playback_leaves_the_state_alone_unless_told_to_store():
    room_id = _room()
    presence.update_playback(
        room_id,
        uuid.uuid4(),
        lambda *_: Outcome(Status.APPLIED, _playing(), store=True),
    )

    presence.update_playback(
        room_id, uuid.uuid4(), lambda *_: Outcome(Status.NOOP, _playing(9))
    )

    assert presence.read_playback(room_id)[0] == _playing(1)


def test_update_playback_retries_when_another_operation_gets_in_first():
    """読んでから書くまでに別の操作が入ったら、新しい状態からやり直す（rev が飛ばない）。"""
    room_id = _room()
    calls = []

    def step(state, now_ms, is_host):
        calls.append(state)
        if len(calls) == 1:
            # 判定している間に、別の接続の操作が先に書いた。
            presence._client().set(presence._playback(room_id), _playing(7).dumps())
        return Outcome(
            Status.APPLIED, _playing((state.rev if state else 0) + 1), store=True
        )

    outcome, _, _ = presence.update_playback(room_id, uuid.uuid4(), step)

    assert calls == [None, _playing(7)]
    assert outcome.state.rev == 8
    assert presence.read_playback(room_id)[0] == _playing(8)


def test_update_playback_does_not_leave_a_state_behind_a_room_closed_meanwhile():
    """初めての操作を判定している間にルームが閉じられたら、閉じたルームに再生状態を書かない。"""
    room_id = _room()

    def step(state, now_ms, is_host):
        # 判定している間に、別の接続がルームを閉じた（まだ無い :playback の DEL は何も変えない）。
        presence.close_room(room_id)
        return Outcome(Status.APPLIED, _playing(), store=True)

    with pytest.raises(RoomLostError):
        presence.update_playback(room_id, uuid.uuid4(), step)

    assert not presence._client().exists(presence._playback(room_id))


def test_update_playback_in_a_lost_room_raises():
    with pytest.raises(RoomLostError):
        presence.update_playback(
            uuid.uuid4(), uuid.uuid4(), lambda *_: Outcome(Status.NOOP, None)
        )


def test_closing_a_room_removes_its_playback():
    room_id = _room()
    presence.update_playback(
        room_id,
        uuid.uuid4(),
        lambda *_: Outcome(Status.APPLIED, _playing(), store=True),
    )

    presence.close_room(room_id)

    assert presence.read_playback(room_id)[0] is None
