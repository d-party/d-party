"""在室情報（``presence.py``。Redis）のテスト。conftest が偽の Redis を差し込む。"""

import uuid

import pytest
import redis

from . import presence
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
    # もういない人を消しても壊れない。
    assert presence.remove_member(room_id, second.user_id) == 0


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
        if not calls:
            # 別の接続が、選ばれた人を退室させる。
            presence.remove_member(room_id, leaving.user_id)
        calls.append(1)
        return original(self)

    monkeypatch.setattr(pipeline_class, "multi", multi)

    assert presence.promote_next_host(room_id) == staying.user_id
    assert len(calls) == 2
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
    presence.add_member(_member(room_id, is_host=True))
    presence.set_part_id(room_id, "2")
    presence.promote_next_host(room_id)

    client = presence._client()
    for key in presence._keys(room_id):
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
