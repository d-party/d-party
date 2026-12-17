"""常設ルーム（``fixed_rooms.py``）のテスト。WebSocket から読み込む流れと、しおり · 履歴 · 続きから。

REST API は ``api/test_fixed_rooms.py``。
"""

import base64
import datetime
import logging
import secrets
import threading
import uuid

import pytest
import redis
from asgiref.sync import async_to_sync
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from django.core.management import call_command
from django.db import DatabaseError, transaction
from django.utils import timezone

from . import closing, fixed_rooms, presence, repository
from .consumers import DmmPartyConsumer
from .factories import AnimeRoomFactory, enter
from .fixed_rooms import Episode
from .format import RoomMoved, RoomSend, User
from .models import ANIME_STORE, DMM_TV, FixedRoom, FixedRoomHistory, Room
from .playback import Playback
from .testing import (
    CONSUMER_LOGGER,
    connect,
    drain,
    events,
    in_thread,
    is_alive,
    join,
    log_fields,
    received_before_a_reaction,
    recv_all,
    recv_until,
    send_action,
    wait_until_blocked,
)

PLAYING = {"time": 95.0, "src": None, "paused": False, "rate": 1, "part_id": "1"}


def _key() -> str:
    return secrets.token_urlsafe(32)


def _fixed(**fields) -> FixedRoom:
    return fixed_rooms.create(
        fields.pop("owner_hash", fixed_rooms.hash_owner_key(_key())),
        fields.pop("name", "金曜アニメ会"),
        fields.pop("icon", "FaCat"),
    )


# --- 鍵と名前 -------------------------------------------------------------------------


def test_owner_key_is_hashed_only_in_its_shape():
    key = _key()

    assert len(key) == 43
    assert fixed_rooms.hash_owner_key(key) == fixed_rooms.hash_owner_key(key)
    assert len(fixed_rooms.hash_owner_key(key) or "") == 64
    for bad in [None, "", key[:-1], key + "a", "!" * 43, 123]:
        assert fixed_rooms.hash_owner_key(bad) is None


@pytest.mark.parametrize(
    ("value", "name"),
    [
        ("  金曜アニメ会 ", "金曜アニメ会"),
        ("a" * 30, "a" * 30),
        ("a" * 31, None),
        ("", None),
        ("   ", None),
        ("改行\nあり", None),
        ("向き" + chr(0x202E) + "を変える", None),
        ("組の無い\ud800サロゲート", None),
        (None, None),
        (5, None),
    ],
    ids=[
        "trimmed",
        "at_the_limit",
        "one_over",
        "empty",
        "blank",
        "newline",
        "bidi_override",
        "lone_surrogate",
        "none",
        "not_text",
    ],
)
def test_names_are_trimmed_and_checked(value, name):
    assert fixed_rooms.clean_name(value) == name


@pytest.mark.parametrize(
    ("value", "icon"),
    [
        ("FaCouch", "FaCouch"),
        ("FaRegFaceSmile", "FaRegFaceSmile"),
        ("a" * 64, "a" * 64),
        ("a" * 65, None),
        ("", None),
        ("Fa Cat", None),
        ("__proto__", None),
        ("FaCat\n", None),
        (None, None),
        (1, None),
    ],
    ids=[
        "default",
        "regular_variant",
        "at_the_limit",
        "one_over",
        "empty",
        "space",
        "proto",
        "newline",
        "none",
        "not_text",
    ],
)
def test_icons_are_checked_only_in_their_shape(value, icon):
    assert fixed_rooms.clean_icon(value) == icon


# --- 作る · 上限 ------------------------------------------------------------------------


@pytest.mark.django_db
def test_an_owner_can_have_up_to_five_fixed_rooms():
    owner = fixed_rooms.hash_owner_key(_key())
    for n in range(fixed_rooms.MAX_FIXED_ROOMS_PER_OWNER):
        _fixed(owner_hash=owner, name=f"部屋{n}")

    with pytest.raises(fixed_rooms.TooManyFixedRoomsError):
        _fixed(owner_hash=owner)
    # 別の鍵は別に数える。
    _fixed()
    assert [f.name for f in fixed_rooms.owned(owner)] == [f"部屋{n}" for n in range(5)]


@pytest.mark.django_db
def test_fixed_room_codes_are_twelve_characters_and_unique():
    first, second = _fixed(), _fixed()

    assert len(first.code) == 12
    assert first.code != second.code
    assert fixed_rooms.find(first.code) == first
    assert fixed_rooms.find(first.code[:11]) is None


@pytest.mark.django_db
def test_a_fixed_room_code_that_is_taken_is_drawn_again(monkeypatch):
    """コードの一意は DB の制約が守り、当たったら引き直す（作るときも、URL を作り直すときも）。"""
    taken, other = _fixed(), _fixed()
    codes = iter([taken.code, "0" * 12, taken.code, "1" * 12])
    monkeypatch.setattr(fixed_rooms, "new_fixed_room_code", lambda: next(codes))

    created = _fixed()
    rotated = fixed_rooms.rotate(other)

    assert created.code == "0" * 12
    assert rotated.code == "1" * 12
    assert FixedRoom.objects.filter(code=taken.code).count() == 1


# --- WebSocket から読み込む ---------------------------------------------------------------

ws = pytest.mark.django_db(transaction=True)


async def _load(communicator, code: str, **fields) -> dict:
    """常設ルームに読み込む（``create`` に ``fixed_code``）。最初に届いた応答を返す。"""
    await communicator.send_json_to(
        {
            "action": "create",
            "user_name": "host",
            "part_id": fields.pop("part_id", "1"),
            "title": fields.pop("title", "星屑のレガッタ 第1話"),
            "option": PLAYING,
            "fixed_code": code,
            "request_id": 1,
            **fields,
        }
    )
    first = await communicator.receive_json_from()
    # 断られたら、サーバーは続けて接続を閉じる（読む物は残っていない）。
    if first["action"] == "create":
        await drain(communicator)
    return first


@database_sync_to_async
def _reload(fixed: FixedRoom) -> FixedRoom:
    return FixedRoom.objects.select_related("session").get(pk=fixed.pk)


@database_sync_to_async
def _history(fixed: FixedRoom) -> list[tuple[str, dict, str]]:
    return list(
        FixedRoomHistory.objects.filter(fixed_room=fixed)
        .order_by("-watched_at", "-id")
        .values_list("service", "meta", "title")
    )


@ws
async def test_loading_into_a_fixed_room_starts_a_session_with_its_url(caplog):
    caplog.set_level(logging.INFO, logger=CONSUMER_LOGGER)
    fixed = await database_sync_to_async(_fixed)()
    host = await connect()

    created = await _load(host, fixed.code)

    assert created["action"] == "create"
    assert created["room_code"] == fixed.code
    assert created["fixed_room"] == {
        "code": fixed.code,
        "name": "金曜アニメ会",
        "icon": "FaCat",
    }
    stored = await _reload(fixed)
    assert str(stored.session_id) == created["room_id"]
    assert (stored.bookmark_service, stored.bookmark_meta) == (
        "anime_store",
        {"part_id": "1"},
    )
    assert stored.bookmark_title == "星屑のレガッタ 第1話"
    assert stored.bookmark_position == 95.0
    assert stored.last_used_at is not None
    assert await _history(fixed) == [
        ("anime_store", {"part_id": "1"}, "星屑のレガッタ 第1話")
    ]
    # 本番のログで常設ルームの集まりを見分ける印。
    (record,) = events(caplog, "room_created")
    assert log_fields(record)["fixed_room"] is True

    guest = await connect()
    joined = await join(guest, created["room_id"])
    # 入った人の共有 URL も常設ルームの URL になる。
    assert joined["room_code"] == fixed.code
    assert joined["fixed_room"] == created["fixed_room"]
    await host.disconnect()
    await guest.disconnect()


@ws
async def test_a_new_url_ends_the_session_so_its_room_id_tells_nothing(caplog):
    """URL を再発行すると集まりを閉じる。集まりの ``room_id`` を控えていた人は入り直せず、新しいコードを受け取れない。

    いた人へは ``room_deleted`` が届く（``room_closed`` の ``reason`` は ``fixed_room_rotated``）。しおりには閉じた時点の
    話が残る。
    """
    caplog.set_level(logging.INFO, logger="streamer.closing")
    fixed = await database_sync_to_async(_fixed)()
    host = await connect()
    created = await _load(host, fixed.code)

    rotated = await database_sync_to_async(closing.rotate_fixed_room)(fixed)

    assert rotated.code != fixed.code
    assert (await recv_until(host, "server_message"))["message_type"] == "room_deleted"
    assert not await is_alive(created["room_id"])
    assert rotated.session is None
    assert rotated.bookmark_meta == {"part_id": "1"}
    # 読み込みのときの位置（95 秒）ではなく、閉じた時点の位置から少し戻した所（再生中なので、少し進んでいる）。
    assert rotated.bookmark_position == pytest.approx(
        95.0 - fixed_rooms.RESUME_REWIND_SECONDS, abs=2
    )
    (record,) = events(caplog, "room_closed", logger="streamer.closing")
    assert log_fields(record)["reason"] == "fixed_room_rotated"
    stranger = await connect()
    await stranger.send_json_to(
        {
            "action": "join",
            "room_id": created["room_id"],
            "user_name": "stranger",
            "request_id": 1,
        }
    )
    assert await stranger.receive_json_from() == {
        "action": "server_message",
        "message_type": "failed_join",
    }
    await host.disconnect()
    await stranger.disconnect()


@ws
async def test_a_first_session_closed_before_its_loader_enters_tells_the_loader(
    monkeypatch,
):
    """前の集まりが無い読み込みでも、読み込んだ人が入り終える前に閉じられたら ``room_deleted`` を返す。"""
    fixed = await database_sync_to_async(_fixed)()
    load_fixed_room = repository.load_fixed_room

    async def load_then_rotated(*args, **kwargs):
        ref, room, previous = await load_fixed_room(*args, **kwargs)
        await database_sync_to_async(repository.close_room_now)(room.room_id)
        return ref, room, previous

    monkeypatch.setattr(repository, "load_fixed_room", load_then_rotated)
    loader = await connect()

    assert await _load(loader, fixed.code) == {
        "action": "server_message",
        "message_type": "room_deleted",
    }
    await loader.disconnect()


@ws
async def test_a_loader_follows_a_second_load_that_closed_its_session_first(
    monkeypatch,
):
    """読み込んだ人が入り終える前に、ほかの人の読み込みがその集まりを前の集まりとして移して閉じたら、積まれていた
    ``room_moved`` が ``room_deleted`` より先に届く（知らせが追い越して、移る先を捨てさせない）。"""
    fixed = await database_sync_to_async(_fixed)()
    room_exists = repository.room_exists
    layer = get_channel_layer()

    async def moved_before_the_check(room):
        # 2 人目の読み込みが、この集まりを前の集まりとして移し（``room_moved``）、閉じた。
        moved = RoomMoved(
            service="anime-store",
            part_id="2",
            room_id=uuid.uuid4(),
            title="第2話",
            user=User(user_id=uuid.uuid4(), user_name="mio"),
        )
        await layer.group_send(
            str(room.room_id),
            RoomSend(response=moved, sender_channel_name="").model_dump(mode="json"),
        )
        await database_sync_to_async(repository.close_room_now)(room.room_id)
        return await room_exists(room)

    monkeypatch.setattr(repository, "room_exists", moved_before_the_check)
    loader = await connect()

    await loader.send_json_to(
        {
            "action": "create",
            "user_name": "host",
            "part_id": "1",
            "option": PLAYING,
            "fixed_code": fixed.code,
            "request_id": 1,
        }
    )

    assert (await loader.receive_json_from())["action"] == "room_moved"
    assert await loader.receive_json_from() == {
        "action": "server_message",
        "message_type": "room_deleted",
    }
    await loader.disconnect()


@ws
async def test_a_loader_is_told_directly_before_it_is_answered(monkeypatch):
    """入室の応答（create）をまだ返していない拡張機能は ``ping`` を送らないので、次に気付く機会が無い。チャンネル
    レイヤに知らせを積めなくても、直接 ``room_deleted`` を返す（作成中のまま止めない）。"""
    fixed = await database_sync_to_async(_fixed)()
    load_fixed_room = repository.load_fixed_room

    async def load_then_rotated(*args, **kwargs):
        ref, room, previous = await load_fixed_room(*args, **kwargs)
        await database_sync_to_async(repository.close_room_now)(room.room_id)
        return ref, room, previous

    layer = get_channel_layer()
    send = layer.send

    async def send_except_notices(channel, message):
        if message.get("type") == "room_send":
            raise ConnectionError("channel layer is down")
        return await send(channel, message)

    monkeypatch.setattr(repository, "load_fixed_room", load_then_rotated)
    monkeypatch.setattr(layer, "send", send_except_notices)
    loader = await connect()

    assert await _load(loader, fixed.code) == {
        "action": "server_message",
        "message_type": "room_deleted",
    }
    await loader.disconnect()


@ws
async def test_a_session_closed_before_its_loader_enters_ends_both_sessions(
    monkeypatch,
):
    """読み込んだ集まりが、読み込んだ人が入り終える前に閉じられたら（URL の再発行が重なった）、読み込んだ人へは
    ``room_deleted`` を返す（想定外の例外で切らない）。前の集まりは移す先が無いので、移さずに閉じる。"""
    fixed = await database_sync_to_async(_fixed)()
    first_host = await connect()
    first = await _load(first_host, fixed.code)
    load_fixed_room = repository.load_fixed_room

    async def load_then_rotated(*args, **kwargs):
        ref, room, previous = await load_fixed_room(*args, **kwargs)
        # 再発行が、新しい集まりを閉じた（読み込んだ人はまだ入っていない）。
        await database_sync_to_async(repository.close_room_now)(room.room_id)
        return ref, room, previous

    monkeypatch.setattr(repository, "load_fixed_room", load_then_rotated)
    loader = await connect()

    second = await _load(loader, fixed.code)

    assert second == {"action": "server_message", "message_type": "room_deleted"}
    deleted = await recv_until(first_host, "server_message")
    assert deleted["message_type"] == "room_deleted"
    assert not await is_alive(first["room_id"])
    await loader.disconnect()
    await first_host.disconnect()


@ws
async def test_a_session_closed_while_its_loader_finishes_entering_ends_both_sessions(
    monkeypatch,
):
    """入った直後の確かめの後で閉じられても（再生状態を始める所で気付く）、読み込んだ人へは ``room_deleted`` を返し、
    前の集まりは移さずに閉じる（想定外の例外で切らない）。"""
    fixed = await database_sync_to_async(_fixed)()
    first_host = await connect()
    first = await _load(first_host, fixed.code)
    load_fixed_room = repository.load_fixed_room

    async def load_then_rotated(*args, **kwargs):
        ref, room, previous = await load_fixed_room(*args, **kwargs)
        await database_sync_to_async(repository.close_room_now)(room.room_id)
        return ref, room, previous

    async def still_there(room):
        # 入った直後の確かめは通った（その後で閉じられた）ことにする。
        return True

    monkeypatch.setattr(repository, "load_fixed_room", load_then_rotated)
    monkeypatch.setattr(repository, "room_exists", still_there)
    loader = await connect()

    second = await _load(loader, fixed.code)

    assert second == {"action": "server_message", "message_type": "room_deleted"}
    deleted = await recv_until(first_host, "server_message")
    assert deleted["message_type"] == "room_deleted"
    assert not await is_alive(first["room_id"])
    await loader.disconnect()
    await first_host.disconnect()


@ws
async def test_members_are_not_moved_to_a_session_closed_just_before_the_move(
    monkeypatch,
):
    """前の集まりの人を移す直前にも確かめる。新しい集まりが再生状態を始めた後で閉じられていたら、``room_moved`` は
    送らず、前の集まりは移さずに閉じる（閉じた集まりへ移ると failed_join になる）。読み込んだ人には ``room_deleted``。"""
    fixed = await database_sync_to_async(_fixed)()
    first_host = await connect()
    first = await _load(first_host, fixed.code)
    apply_operation = repository.apply_operation

    async def apply_then_rotated(room, *args, **kwargs):
        applied = await apply_operation(room, *args, **kwargs)
        if str(room.room_id) != first["room_id"]:
            # 新しい集まりが再生状態を始めた直後に、URL の再発行が閉じた。
            await database_sync_to_async(repository.close_room_now)(room.room_id)
        return applied

    monkeypatch.setattr(repository, "apply_operation", apply_then_rotated)
    loader = await connect()

    # ``_load`` は応答の後に届いたものを読み捨てるので、ここでは自分で送って受け取る。
    await loader.send_json_to(
        {
            "action": "create",
            "user_name": "host",
            "part_id": "2",
            "option": {**PLAYING, "part_id": "2"},
            "fixed_code": fixed.code,
            "request_id": 1,
        }
    )

    assert (await recv_until(loader, "create"))["fixed_room"]["code"] == fixed.code
    assert (await recv_until(loader, "server_message"))[
        "message_type"
    ] == "room_deleted"
    received = []
    while (message := await first_host.receive_json_from())[
        "action"
    ] != "server_message":
        received.append(message)
    assert message["message_type"] == "room_deleted"
    assert "room_moved" not in [m["action"] for m in received]
    assert not await is_alive(first["room_id"])
    await loader.disconnect()
    await first_host.disconnect()


@ws
async def test_an_ordinary_room_says_nothing_about_fixed_rooms():
    host = await connect()
    await host.send_json_to(
        {"action": "create", "user_name": "host", "part_id": "1", "request_id": 1}
    )
    created = await recv_until(host, "create")

    assert "fixed_room" not in created
    assert len(created["room_code"]) == 11
    await host.disconnect()


@ws
async def test_loading_again_moves_everyone_to_the_new_session():
    fixed = await database_sync_to_async(_fixed)()
    first_host = await connect()
    first = await _load(first_host, fixed.code)
    guest = await connect()
    await join(guest, first["room_id"])

    # 別の人が DMM TV の作品を読み込む（サービスをまたいでもよい）。
    loader = await connect(DmmPartyConsumer)
    second = await _load(
        loader, fixed.code, part_id="s1/c4", title="月面喫茶 第4話", user_name="mio"
    )

    assert second["action"] == "create"
    for communicator in (first_host, guest):
        moved = await recv_until(communicator, "room_moved")
        assert moved["service"] == "dmm-tv"
        assert moved["part_id"] == "s1/c4"
        assert moved["room_id"] == second["room_id"]
        assert moved["title"] == "月面喫茶 第4話"
        assert moved["user"]["user_name"] == "mio"
        # 移動を知らない版の拡張機能のため、続けて削除も届く。
        deleted = await recv_until(communicator, "server_message")
        assert deleted["message_type"] == "room_deleted"
    assert await is_alive(first["room_id"]) is False
    stored = await _reload(fixed)
    assert str(stored.session_id) == second["room_id"]
    # 前の集まりが閉じても、しおりは新しい作品のまま。
    assert (stored.bookmark_service, stored.bookmark_meta) == (
        "dmm_tv",
        {"season": "s1", "content": "c4"},
    )
    assert await _history(fixed) == [
        ("dmm_tv", {"season": "s1", "content": "c4"}, "月面喫茶 第4話"),
        ("anime_store", {"part_id": "1"}, "星屑のレガッタ 第1話"),
    ]
    for communicator in (first_host, guest, loader):
        await communicator.disconnect()


@ws
async def test_an_unknown_fixed_room_refuses_the_load(caplog):
    host = await connect()

    refused = await _load(host, "0" * 12)

    assert refused == {"action": "server_message", "message_type": "failed_load"}
    assert await database_sync_to_async(Room.objects.count)() == 0
    (record,) = events(caplog, "fixed_room_load_failed")
    # コードはログに出さない。
    assert "0" * 12 not in record.getMessage()
    await host.disconnect()


@ws
async def test_only_the_owner_loads_into_an_owner_only_fixed_room():
    key = _key()
    fixed = await database_sync_to_async(_fixed)(
        owner_hash=fixed_rooms.hash_owner_key(key)
    )
    await database_sync_to_async(fixed_rooms.update)(fixed, load_by_owner_only=True)

    stranger = await connect()
    refused = await _load(stranger, fixed.code, owner_key=_key())
    assert refused["message_type"] == "failed_load"
    await stranger.disconnect()

    owner = await connect()
    created = await _load(owner, fixed.code, owner_key=key)
    assert created["action"] == "create"
    await owner.disconnect()


@ws
async def test_closing_a_session_bookmarks_where_it_was():
    fixed = await database_sync_to_async(_fixed)()
    host = await connect()
    created = await _load(host, fixed.code)
    room_id = created["room_id"]
    # 再生が 60 秒進んだ所で止めた。
    state, now_ms = presence.read_playback(room_id)
    assert state is not None
    presence.start_playback(
        room_id,
        Playback(
            rev=state.rev + 1,
            part_id="1",
            time=155.0,
            paused=True,
            rate=1.0,
            at=now_ms,
            title="星屑のレガッタ 第1話",
        ),
    )

    await host.send_json_to({"action": "delete_room", "request_id": 2})
    await recv_until(host, "server_message")

    stored = await _reload(fixed)
    assert stored.session_id is None
    assert stored.bookmark_position == 155.0 - fixed_rooms.RESUME_REWIND_SECONDS
    await host.disconnect()


def _fail_add_member(monkeypatch) -> None:
    """在室情報の Redis が応答しない（読み込んだ人を在室者として書けない）。"""

    def fail(member, conn=""):
        raise redis.TimeoutError

    monkeypatch.setattr(presence, "add_member", fail)


async def _load_and_fail(code: str) -> None:
    """``code`` の常設ルームへ読み込み、在室者になれずに 1011 で切られたことを確かめる。"""
    loader = await connect()
    await send_action(
        loader,
        "create",
        user_name="loader",
        part_id="2",
        title="第2話",
        option=PLAYING,
        fixed_code=code,
    )
    assert await loader.receive_output() == {"type": "websocket.close", "code": 1011}


@ws
class TestFailedLoad:
    """読み込んだ人が在室者になれなかったら、作った集まりを閉じ、常設ルームを前の集まりへ戻す。

    前の集まりにいた人へは、まだ移動を知らせていない（``room_moved`` は在室者になった後に送る）。戻さないと、
    前の集まりは常設ルームから外れたまま残り、誰もいない「続きから」の集まりなら cron の ``unused`` にも当たらない。
    """

    async def test_without_a_previous_session(self, monkeypatch, caplog):
        """続いていた集まりが無ければ、結び付きを外す（常設ルームは誰もいない状態に戻る）。"""
        fixed = await database_sync_to_async(_fixed)()
        _fail_add_member(monkeypatch)

        await _load_and_fail(fixed.code)

        assert (await _reload(fixed)).session_id is None
        assert not await database_sync_to_async(Room.objects.alive().exists)()
        assert [r.reason for r in events(caplog, "room_closed")] == ["create_failed"]

    async def test_a_session_with_people_goes_on(self, monkeypatch, caplog):
        """前の集まりは続き、常設ルームはそこへ戻る。そこにいた人には ``room_moved`` も ``room_deleted`` も届かない。"""
        fixed = await database_sync_to_async(_fixed)()
        host = await connect()
        first = await _load(host, fixed.code)
        guest = await connect()
        await join(guest, first["room_id"])
        await recv_all(host, "user_add", "user_list")
        _fail_add_member(monkeypatch)

        await _load_and_fail(fixed.code)

        assert str((await _reload(fixed)).session_id) == first["room_id"]
        assert await is_alive(first["room_id"])
        assert await received_before_a_reaction(host, guest) == []
        assert [r.reason for r in events(caplog, "room_closed")] == ["create_failed"]
        for communicator in (host, guest):
            await communicator.disconnect()

    async def test_a_failed_restore_still_closes(self, monkeypatch, caplog):
        """戻すのに失敗しても、作った集まりは閉じる（常設ルームの結び付きは外れ、前の集まりは続く）。"""
        fixed = await database_sync_to_async(_fixed)()
        host = await connect()
        first = await _load(host, fixed.code)

        def restore_fails(room, previous):
            raise DatabaseError

        monkeypatch.setattr(fixed_rooms, "restore_session", restore_fails)
        _fail_add_member(monkeypatch)

        await _load_and_fail(fixed.code)

        assert (await _reload(fixed)).session_id is None
        assert await is_alive(first["room_id"])
        assert len(events(caplog, "room_close_failed")) == 1
        assert [r.reason for r in events(caplog, "room_closed")] == ["create_failed"]
        await host.disconnect()

    async def test_an_unused_resumed_session_stays_for_the_cron(self, monkeypatch):
        """誰も入っていない「続きから」の集まりへも戻す（cron が ``unused`` として閉じられるように）。"""
        fixed = await database_sync_to_async(_fixed)()
        first = await database_sync_to_async(_session)(fixed)
        await database_sync_to_async(repository.close_room_now)(first.room_id)
        resumed = await database_sync_to_async(fixed_rooms.resume)(fixed.code)
        assert resumed is not None
        previous, _ = resumed
        _fail_add_member(monkeypatch)

        await _load_and_fail(fixed.code)

        assert (await _reload(fixed)).session_id == previous.room_id
        session_ids = await database_sync_to_async(fixed_rooms.session_ids)()
        assert previous.room_id in session_ids


class TestRestoreSession:
    """``fixed_rooms.restore_session`` は、前の集まりが続いているときだけ常設ルームをそこへ戻す。"""

    @pytest.mark.django_db
    @pytest.mark.parametrize("ended", ["closed", "presence_lost"])
    def test_an_ended_previous_session_is_not_linked(self, ended):
        """閉じた · 在室情報が消えた前の集まりへは戻さない（読み込んだ集まりを閉じると、結び付きが外れる）。"""
        fixed = _fixed()
        previous = _session(fixed)
        _, room, loaded_previous = fixed_rooms.load(
            fixed.code, "", Episode(ANIME_STORE, {"part_id": "2"}, "第2話", 0.0)
        )
        assert loaded_previous == previous
        if ended == "closed":
            repository.close_room_now(previous.room_id)
        else:
            presence.close_room(previous.room_id)

        fixed_rooms.restore_session(room, previous)

        assert FixedRoom.objects.get(pk=fixed.pk).session_id == room.room_id


@ws
class TestUnstorableTitleInASession:
    """題名の NUL（PostgreSQL に書けない）は、受信で U+FFFD になり、しおりに書ける。"""

    async def test_bookmark_is_written_on_close(self, caplog):
        """以前は閉じるときのしおりの書き込みが落ち（``fixed_room_fold_failed``）、位置が失われていた。"""
        fixed = await database_sync_to_async(_fixed)()
        host = await connect()
        created = await _load(host, fixed.code)

        await send_action(
            host,
            "video_operation",
            operation="seek",
            option={**PLAYING, "time": 500.0, "paused": True},
            base_rev=created["state"]["rev"],
            title="ep\u0000",
            op_id="seek",
        )
        assert (await recv_until(host, "op_result"))["status"] == "applied"
        await host.send_json_to({"action": "delete_room", "request_id": 2})
        await recv_until(host, "server_message")

        stored = await _reload(fixed)
        assert stored.session_id is None
        assert stored.bookmark_title == "ep\ufffd"
        # 止めた位置から戻した所（届くまでの時間の分だけ、操作の位置が進むことがある）。
        assert stored.bookmark_position == pytest.approx(
            500.0 - fixed_rooms.RESUME_REWIND_SECONDS, abs=1
        )
        assert events(caplog, "fixed_room_fold_failed", logger=None) == []
        await host.disconnect()


# --- しおりと履歴（同期の関数） ------------------------------------------------------


def _session(fixed: FixedRoom, part_id: str = "1", title: str = "第1話") -> Room:
    _, room, _ = fixed_rooms.load(
        fixed.code, "", Episode(ANIME_STORE, {"part_id": part_id}, title, 30.0)
    )
    return room


@pytest.mark.django_db
def test_moving_to_the_next_episode_follows_into_the_bookmark_and_history():
    fixed = _fixed()
    room = _session(fixed)

    fixed_rooms.follow_part(
        room,
        Playback(
            rev=3, part_id="2", time=0.5, paused=False, rate=1, at=0, title="第2話"
        ),
    )

    fixed.refresh_from_db()
    assert (fixed.bookmark_meta, fixed.bookmark_title) == ({"part_id": "2"}, "第2話")
    assert fixed.bookmark_position == 0.5
    assert [e.title for e in fixed.history.order_by("-watched_at", "-id")] == [
        "第2話",
        "第1話",
    ]


@pytest.mark.django_db
def test_starting_the_same_episode_again_does_not_add_a_history_row():
    fixed = _fixed()
    room = _session(fixed)
    fixed_rooms.session_closed(room, None, 0)

    fixed_rooms.resume(fixed.code)

    assert fixed.history.count() == 1


@pytest.mark.django_db
def test_history_keeps_only_the_newest_rows(monkeypatch):
    monkeypatch.setattr(fixed_rooms, "HISTORY_LIMIT", 3)
    fixed = _fixed()
    room = _session(fixed, "1", "第1話")
    for n in range(2, 6):
        fixed_rooms.follow_part(
            room,
            Playback(
                rev=n,
                part_id=str(n),
                time=0,
                paused=False,
                rate=1,
                at=0,
                title=f"第{n}話",
            ),
        )

    assert [e.title for e in fixed.history.order_by("-watched_at", "-id")] == [
        "第5話",
        "第4話",
        "第3話",
    ]


def _move_to(room: Room, part_id: str) -> None:
    """ルームの再生状態を ``part_id`` の話にする（話を移す操作が当たった、の代わり）。"""
    presence.start_playback(
        room.room_id,
        Playback(
            rev=int(part_id),
            part_id=part_id,
            time=0,
            paused=False,
            rate=1,
            at=0,
            title=f"第{part_id}話",
        ),
    )


@pytest.mark.django_db(transaction=True)
class TestEpisodeFollowedAtOnce:
    """話を移した後の書き込み（``repository.follow_part``）が本当に並んだとき。ルームの行のロックが守る。"""

    def test_episodes_moved_from_two_connections_at_once_leave_the_latest(
        self, monkeypatch
    ):
        """話を移した後の書き込みが 2 つの接続で同時に走っても、ルームの話もしおりも最新の話になる。

        ``repository.follow_part`` はルームの行をロックしてから今の再生状態を読む。先の方を状態を読んだ所で
        止め、その間に状態を次の話へ進めてから後の方を走らせる。後の方はロックを待ち、先の方が書き終えて
        から最新の話を読んで書く（ロックが無ければ、後の方が先に書き終え、止めていた先の方が前の話で
        上書きする）。
        """
        fixed = _fixed()
        room = _session(fixed)
        _move_to(room, "2")
        inside, release = threading.Event(), threading.Event()
        original = presence.read_playback

        def read_then_pause(room_id):
            read = original(room_id)
            # 先に走った方だけを止める。
            if not inside.is_set():
                inside.set()
                release.wait(10)
            return read

        monkeypatch.setattr(presence, "read_playback", read_then_pause)

        def follow():
            # 接続ごとに自分の行を持つ（consumer と同じ）。
            row = Room.objects.get(pk=room.pk)
            return async_to_sync(repository.follow_part)(row)

        results: dict[str, object] = {}
        threads = []
        try:
            threads.append(in_thread(follow, results, "first"))
            assert inside.wait(10)
            _move_to(room, "3")
            threads.append(in_thread(follow, results, "second"))
            wait_until_blocked(threads[1])
        finally:
            release.set()
            for thread in threads:
                thread.join(10)
        assert not any(thread.is_alive() for thread in threads)

        assert results == {"first": None, "second": None}
        room.refresh_from_db()
        fixed.refresh_from_db()
        assert room.meta == {"part_id": "3"}
        assert (fixed.bookmark_meta, fixed.bookmark_title) == (
            {"part_id": "3"},
            "第3話",
        )


@pytest.mark.django_db
def test_a_room_that_is_not_a_session_is_left_alone():
    fixed = _fixed()
    other = AnimeRoomFactory(part_id="9")

    fixed_rooms.follow_part(
        other, Playback(rev=1, part_id="9", time=0, paused=False, rate=1, at=0)
    )
    fixed_rooms.session_closed(other, None, 0)

    fixed.refresh_from_db()
    assert not fixed.has_bookmark
    assert fixed.history.count() == 0


@pytest.mark.django_db
def test_a_session_whose_presence_is_gone_is_not_live():
    fixed = _fixed()
    room = _session(fixed)
    fixed.refresh_from_db()
    assert fixed_rooms.live_session(fixed) == room

    presence.close_room(room.room_id)

    assert fixed_rooms.live_session(fixed) is None


@pytest.mark.django_db
def test_a_failing_bookmark_write_does_not_stop_the_room_from_closing(
    monkeypatch, caplog
):
    fixed = _fixed()
    room = _session(fixed)

    def broken(*args):
        raise DatabaseError("no such table")

    monkeypatch.setattr(fixed_rooms, "session_closed", broken)

    assert repository.close_room_now(room.room_id) is True
    assert not Room.objects.alive().filter(room_id=room.room_id).exists()
    (failed,) = events(caplog, "fixed_room_fold_failed", "streamer.repository")
    assert failed.levelno == logging.ERROR


@ws
async def test_a_failing_fixed_room_lookup_does_not_stop_people_from_joining(
    monkeypatch, caplog
):
    """本番の migrate は新しい Pod の後に走る。常設ルームの表がまだ無くても、ふつうのルームには入れる。"""
    room = await database_sync_to_async(AnimeRoomFactory)()

    def broken(room_id):
        raise DatabaseError("no such table")

    monkeypatch.setattr(fixed_rooms, "ref_of_session", broken)

    assert await repository.fixed_room_of(room) is None
    (failed,) = events(caplog, "fixed_room_lookup_failed", "streamer.repository")
    assert failed.room_id == str(room.room_id)


@pytest.mark.django_db
def test_the_cron_runs_before_the_fixed_room_table_exists(monkeypatch, caplog):
    expired = AnimeRoomFactory()
    Room.objects.filter(pk=expired.pk).update(
        created_at=timezone.now() - datetime.timedelta(hours=25)
    )

    def broken():
        raise DatabaseError("no such table")

    monkeypatch.setattr(fixed_rooms, "session_ids", broken)

    call_command("close_expired_rooms")

    # 常設ルームの集まりを調べられなくても、寿命の切れたルームは閉じる。
    assert not Room.objects.alive().filter(pk=expired.pk).exists()
    assert [
        r.levelno
        for r in events(
            caplog,
            "fixed_room_lookup_failed",
            "streamer.management.commands.close_expired_rooms",
        )
    ] == [logging.ERROR]


# --- 続きから ------------------------------------------------------------------------


@pytest.mark.django_db
def test_resume_starts_a_paused_session_at_the_bookmark():
    fixed = _fixed()
    room = _session(fixed)
    now_ms = presence.server_time()
    presence.start_playback(
        room.room_id,
        Playback(
            rev=5, part_id="1", time=600.0, paused=False, rate=1.0, at=now_ms - 20_000
        ),
    )
    repository.close_room_now(room.room_id)
    fixed.refresh_from_db()
    assert 600.0 + 20 - 10 - 1 < fixed.bookmark_position < 600.0 + 20 - 10 + 1

    started = fixed_rooms.resume(fixed.code)

    assert started is not None
    resumed, created = started
    assert created is True
    assert resumed.room_id != room.room_id
    assert resumed.part_id == "1"
    state, _ = presence.read_playback(resumed.room_id)
    assert state is not None
    assert state.paused is True
    assert state.time == pytest.approx(fixed.bookmark_position)
    # 続いている集まりがあれば、それを返す（2 つ作らない）。
    assert fixed_rooms.resume(fixed.code) == (resumed, False)


@pytest.mark.django_db
def test_resume_needs_something_loaded():
    fixed = _fixed()

    with pytest.raises(fixed_rooms.NothingToResumeError):
        fixed_rooms.resume(fixed.code)
    assert fixed_rooms.resume("0" * 12) is None
    assert fixed_rooms.resume("not a code") is None


@ws
async def test_the_first_to_join_a_resumed_session_becomes_its_host():
    fixed = await database_sync_to_async(_fixed)()
    room = await database_sync_to_async(_session)(fixed)
    await database_sync_to_async(repository.close_room_now)(room.room_id)
    resumed, _ = await database_sync_to_async(fixed_rooms.resume)(fixed.code)

    guest = await connect()
    joined = await join(guest, str(resumed.room_id))

    assert joined["user"]["is_host"] is True
    assert joined["state"]["paused"] is True
    # 再生状態の無いまま閉じたので、しおりは読み込んだ位置（30 秒）のまま。
    assert joined["state"]["time"] == 30.0
    assert joined["fixed_room"]["code"] == fixed.code
    await guest.disconnect()


# --- cron ----------------------------------------------------------------------------


def _backdate(room: Room, minutes: int) -> None:
    Room.objects.filter(pk=room.pk).update(
        created_at=timezone.now() - datetime.timedelta(minutes=minutes)
    )


@pytest.mark.django_db
def test_a_resumed_session_nobody_entered_is_closed_by_the_cron(caplog):
    fixed = _fixed()
    fixed_rooms.session_closed(_session(fixed), None, 0)
    started = fixed_rooms.resume(fixed.code)
    assert started is not None
    unused, _ = started
    _backdate(unused, 10)
    # 誰かが入った集まりと、常設ルームのものではない作りたてのルームは閉じない。
    used_fixed = _fixed()
    used = _session(used_fixed)
    enter(used, is_host=True)
    _backdate(used, 10)
    ordinary = AnimeRoomFactory()
    _backdate(ordinary, 10)

    call_command("close_expired_rooms")

    assert not Room.objects.alive().filter(pk=unused.pk).exists()
    assert Room.objects.alive().filter(pk=used.pk).exists()
    assert Room.objects.alive().filter(pk=ordinary.pk).exists()
    fixed.refresh_from_db()
    assert fixed.session_id is None
    assert fixed.has_bookmark
    closed = events(caplog, "room_closed", "streamer.closing")
    assert [(r.room_id, r.reason) for r in closed] == [(str(unused.pk), "unused")]


@pytest.mark.django_db
def test_dmm_sessions_keep_their_service():
    fixed = _fixed()
    _, room, _ = fixed_rooms.load(
        fixed.code, "", Episode(DMM_TV, {"season": "s", "content": "c"}, "月面", 0)
    )

    assert room.service == "dmm_tv"
    assert room.part_id == "s/c"


@pytest.mark.django_db(transaction=True)
class TestUrlReissueWithALiveSession:
    """URL の再発行で続いていた集まりを閉じる手順（``closing.rotate_fixed_room``）。

    先に常設ルームの側（コード · 結び付き · しおり）を書き終え、それからルームをふつうに閉じる。
    """

    def test_the_session_is_unbound_before_it_is_closed(self, monkeypatch):
        """閉じ始める時点で、集まりはもう結び付いておらず（新しいコードを引けない）、しおりには集まりの今の話と
        位置（から少し戻した所）が書いてある。"""
        fixed = _fixed()
        room = _session(fixed)
        # 読み込んだ後、集まりは次の話の 100 秒で止まっている（読み込みのときのしおりとは違う）。
        presence.start_playback(
            room.room_id,
            Playback(
                rev=2,
                part_id="2",
                time=100.0,
                paused=True,
                rate=1.0,
                at=presence.server_time(),
                title="第2話",
            ),
        )
        seen: dict[str, object] = {}
        close_and_notify = closing.close_and_notify

        def observe(room_id, **fields):
            stored = FixedRoom.objects.get(pk=fixed.pk)
            seen.update(
                ref=fixed_rooms.ref_of_session(room_id),
                code=stored.code,
                bookmark=(
                    stored.bookmark_meta,
                    stored.bookmark_title,
                    stored.bookmark_position,
                ),
            )
            return close_and_notify(room_id, **fields)

        monkeypatch.setattr(closing, "close_and_notify", observe)

        rotated = closing.rotate_fixed_room(fixed)

        assert rotated.code != fixed.code
        assert seen == {
            "ref": None,
            "code": rotated.code,
            "bookmark": (
                {"part_id": "2"},
                "第2話",
                100.0 - fixed_rooms.RESUME_REWIND_SECONDS,
            ),
        }
        assert not Room.objects.alive().filter(pk=room.pk).exists()

    def test_a_session_bound_while_waiting_for_the_lock_is_closed_too(self):
        """読み込み · 「続きから」が常設ルームの行を持っている間に再発行が待ったら、その処理が結び付けた新しい
        集まりを閉じる（見落とすと、新しい集まりの入室の応答から新しいコードが漏れる）。"""
        fixed = _fixed()
        _session(fixed)
        locked, release = threading.Event(), threading.Event()

        def bind_a_new_session():
            # 読み込み（``fixed_rooms.load``）と同じく、行のロックを持ったまま新しい集まりを作って結び付ける。
            with transaction.atomic():
                row = FixedRoom.objects.select_for_update().get(pk=fixed.pk)
                locked.set()
                release.wait(10)
                room = AnimeRoomFactory(part_id="3")
                presence.open_room(room.room_id)
                row.session = room
                row.save(update_fields=["session"])
                return room.room_id

        results: dict[str, object] = {}
        threads = [in_thread(bind_a_new_session, results, "bound")]
        try:
            assert locked.wait(10)
            threads.append(
                in_thread(
                    lambda: (
                        closing.rotate_fixed_room(
                            FixedRoom.objects.get(pk=fixed.pk)
                        ).code
                    ),
                    results,
                    "code",
                )
            )
            wait_until_blocked(threads[1])
        finally:
            release.set()
            for thread in threads:
                thread.join(10)

        assert not any(thread.is_alive() for thread in threads)
        stored = FixedRoom.objects.get(pk=fixed.pk)
        assert (stored.code, stored.session_id) == (results["code"], None)
        assert not Room.objects.alive().filter(pk=results["bound"]).exists()

    def test_a_failure_to_close_still_returns_the_new_url(self, monkeypatch, caplog):
        """集まりを閉じるのに失敗しても（DB · Redis の一時的な失敗）、URL はもう変わっているので新しいコードを返し、
        失敗は記録する。外れた集まりからは新しいコードを引けない。"""
        fixed = _fixed()
        room = _session(fixed)

        def failing_close(room_id, **fields):
            raise DatabaseError("connection lost")

        monkeypatch.setattr(closing, "close_and_notify", failing_close)

        rotated = closing.rotate_fixed_room(fixed)

        assert rotated.code != fixed.code
        assert rotated.session_id is None
        assert fixed_rooms.ref_of_session(room.room_id) is None
        (record,) = events(caplog, "room_close_failed", logger="streamer.closing")
        assert record.levelname == "ERROR"

    def test_it_does_not_hold_the_fixed_room_while_waiting_for_the_room(self):
        """ルームの行を握った処理（ルームを閉じる · 話を移す。ルーム → 常設ルームの順にロックする）がいても、
        常設ルームの側は先に書き終える（常設ルームを握ったままルームを待たないので、逆の順で待ち合わない）。"""
        fixed = _fixed()
        room = _session(fixed)
        locked, release = threading.Event(), threading.Event()

        def hold_the_room():
            # ルームを閉じる処理と同じく、先にルームの行を握る。
            with transaction.atomic():
                list(Room.objects.select_for_update().filter(pk=room.pk).values("pk"))
                locked.set()
                release.wait(10)

        results: dict[str, object] = {}
        threads = [in_thread(hold_the_room, results, "holder")]
        try:
            assert locked.wait(10)
            threads.append(
                in_thread(
                    lambda: (
                        closing.rotate_fixed_room(
                            FixedRoom.objects.get(pk=fixed.pk)
                        ).code
                    ),
                    results,
                    "code",
                )
            )
            wait_until_blocked(threads[1])
            # 再発行はルームを閉じる所で待っている。常設ルームの側はもう書き終えている（コミット済み）。
            stored = FixedRoom.objects.values("code", "session_id").get(pk=fixed.pk)
        finally:
            release.set()
            for thread in threads:
                thread.join(10)

        assert not any(thread.is_alive() for thread in threads)
        assert stored == {"code": results["code"], "session_id": None}
        assert stored["code"] != fixed.code
        assert not Room.objects.alive().filter(pk=room.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_deleting_closes_a_session_bound_while_waiting_for_the_lock():
    """読み込み · 「続きから」が常設ルームの行を持っている間に削除が待ったら、その処理が結び付けた新しい集まりを
    閉じる（見落とすと、常設ルームが消えたことを知らないまま見続ける人が残る）。"""
    fixed = _fixed()
    _session(fixed)
    locked, release = threading.Event(), threading.Event()

    def bind_a_new_session():
        with transaction.atomic():
            row = FixedRoom.objects.select_for_update().get(pk=fixed.pk)
            locked.set()
            release.wait(10)
            room = AnimeRoomFactory(part_id="3")
            presence.open_room(room.room_id)
            row.session = room
            row.save(update_fields=["session"])
            return room.room_id

    results: dict[str, object] = {}
    threads = [in_thread(bind_a_new_session, results, "bound")]
    try:
        assert locked.wait(10)
        threads.append(
            in_thread(
                lambda: closing.delete_fixed_room(FixedRoom.objects.get(pk=fixed.pk)),
                results,
                "deleted",
            )
        )
        wait_until_blocked(threads[1])
    finally:
        release.set()
        for thread in threads:
            thread.join(10)

    assert not any(thread.is_alive() for thread in threads)
    assert not FixedRoom.objects.filter(pk=fixed.pk).exists()
    assert not Room.objects.alive().filter(pk=results["bound"]).exists()


@pytest.mark.django_db(transaction=True)
def test_deleting_a_fixed_room_already_gone_does_nothing(monkeypatch, caplog):
    """もう消えた常設ルームの削除（管理画面とオーナーの削除が重なった）は、手元の古い行が覚えている集まりを閉じに
    行かない · 削除を記録し直さない（行をロックして読み直し、無ければ何もしない）。"""
    caplog.set_level(logging.INFO, logger="streamer.fixed_rooms")
    fixed = _fixed()
    room = _session(fixed)
    # 古い行（続いている集まりを覚えている）を持ったまま、ほかの処理が行を消した。
    stale = FixedRoom.objects.select_related("session").get(pk=fixed.pk)
    FixedRoom.objects.filter(pk=fixed.pk).delete()
    closed = []
    monkeypatch.setattr(
        closing, "close_and_notify", lambda *args, **kwargs: closed.append(args)
    )

    closing.delete_fixed_room(stale)

    assert closed == []
    assert Room.objects.alive().filter(pk=room.pk).exists()
    assert events(caplog, "fixed_room_deleted", logger="streamer.fixed_rooms") == []


@pytest.mark.django_db(transaction=True)
def test_a_failure_to_close_the_deleted_session_is_only_logged(monkeypatch, caplog):
    """常設ルームを消した後、集まりを閉じるのに失敗しても（DB · Redis の一時的な失敗）、削除は失敗にしない（記録だけ）。"""
    fixed = _fixed()
    _session(fixed)

    def failing_close(room_id, **fields):
        raise DatabaseError("connection lost")

    monkeypatch.setattr(closing, "close_and_notify", failing_close)

    closing.delete_fixed_room(FixedRoom.objects.get(pk=fixed.pk))

    assert not FixedRoom.objects.filter(pk=fixed.pk).exists()
    (record,) = events(caplog, "room_close_failed", logger="streamer.closing")
    assert record.levelname == "ERROR"


def _add_history(fixed: FixedRoom, count: int, *, start=None, step=None) -> None:
    """``count`` 行の履歴を、古い方から 1 分ずつ新しくして足す（第1話 が一番古い）。"""
    start = start or timezone.now() - datetime.timedelta(days=1)
    step = datetime.timedelta(minutes=1) if step is None else step
    FixedRoomHistory.objects.bulk_create(
        FixedRoomHistory(
            fixed_room=fixed,
            service=ANIME_STORE.key,
            meta={"part_id": str(n)},
            title=f"第{n}話",
            watched_at=start + step * n,
        )
        for n in range(1, count + 1)
    )


def _titles(page: fixed_rooms.HistoryPage) -> list[str]:
    return [entry.title for entry in page.entries]


@pytest.mark.django_db
class TestHistoryPage:
    """視聴履歴は新しい順に ``HISTORY_PAGE_SIZE`` 行ずつ返し、カーソルで続きを読む。"""

    def test_reads_every_row_once_in_pages(self, monkeypatch):
        """カーソルをたどると、全部の行を新しい順に 1 回ずつ読み、最後のページの続きは無い。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 3)
        fixed = _fixed()
        _add_history(fixed, 7)

        titles, cursor, pages = [], None, 0
        while True:
            page = fixed_rooms.history_page(fixed, cursor)
            titles += _titles(page)
            pages += 1
            if page.next_cursor is None:
                break
            cursor = page.next_cursor

        assert titles == [f"第{n}話" for n in range(7, 0, -1)]
        assert pages == 3

    def test_a_full_last_page_has_no_next_cursor(self, monkeypatch):
        """行の数がページの大きさちょうどなら、続きのカーソルを返さない（空のページを読ませない）。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 3)
        fixed = _fixed()
        _add_history(fixed, 3)

        page = fixed_rooms.history_page(fixed)

        assert (_titles(page), page.next_cursor) == (["第3話", "第2話", "第1話"], None)

    def test_rows_with_the_same_time_are_split_by_id(self, monkeypatch):
        """同じ時刻の行がページの境目にあっても、落としたり重ねたりしない（id で並べる）。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 2)
        fixed = _fixed()
        _add_history(fixed, 5, step=datetime.timedelta(0))

        first = fixed_rooms.history_page(fixed)
        second = fixed_rooms.history_page(fixed, first.next_cursor)
        third = fixed_rooms.history_page(fixed, second.next_cursor)

        assert _titles(first) + _titles(second) + _titles(third) == [
            "第5話",
            "第4話",
            "第3話",
            "第2話",
            "第1話",
        ]
        assert third.next_cursor is None

    def test_rows_added_while_reading_do_not_shift_the_next_page(self, monkeypatch):
        """読む間に新しい話が足されても、続きのページは前のページの最後の行の次から始まる。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 2)
        fixed = _fixed()
        _add_history(fixed, 4)
        first = fixed_rooms.history_page(fixed)

        FixedRoomHistory.objects.create(
            fixed_room=fixed,
            service=ANIME_STORE.key,
            meta={"part_id": "5"},
            title="第5話",
            watched_at=timezone.now(),
        )

        assert _titles(first) == ["第4話", "第3話"]
        assert _titles(fixed_rooms.history_page(fixed, first.next_cursor)) == [
            "第2話",
            "第1話",
        ]

    def test_a_deleted_row_does_not_break_the_next_page(self, monkeypatch):
        """カーソルの行（前のページの最後）が消えても（切り詰め · 消去 · 管理画面）、続きはその次から読める。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 2)
        fixed = _fixed()
        _add_history(fixed, 4)
        first = fixed_rooms.history_page(fixed)

        fixed.history.get(title="第3話").delete()

        assert _titles(fixed_rooms.history_page(fixed, first.next_cursor)) == [
            "第2話",
            "第1話",
        ]

    def test_a_cursor_reads_only_its_own_rooms_rows(self, monkeypatch):
        """ほかの常設ルームのカーソルを渡されても、その常設ルームの行だけを返す（値の比較なので行は混ざらない）。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 2)
        family, friends = _fixed(name="家族用"), _fixed(name="友だち")
        _add_history(family, 3)
        _add_history(friends, 3)
        cursor = fixed_rooms.history_page(family).next_cursor

        page = fixed_rooms.history_page(friends, cursor)

        assert {entry.fixed_room_id for entry in page.entries} == {friends.pk}

    @pytest.mark.parametrize(
        "offset",
        ["+09:00", "+20:00", "-15:30", "+05:00:00.500000"],
        ids=["jst", "beyond-postgres", "negative", "fractional"],
    )
    def test_a_cursor_in_another_offset_points_to_the_same_place(
        self, monkeypatch, offset
    ):
        """時差の違うカーソルも UTC に揃えて同じ所を指す。PostgreSQL が受け付けない時差（±16:00 以上 · 秒の端数）を
        問い合わせに渡さない（渡すと 500 になる）。"""
        monkeypatch.setattr(fixed_rooms, "HISTORY_PAGE_SIZE", 2)
        fixed = _fixed()
        _add_history(fixed, 4)
        last = fixed_rooms.history_page(fixed).entries[-1]
        sign, hours, minutes = offset[0], int(offset[1:3]), int(offset[4:6])
        seconds = float(offset[7:]) if len(offset) > 6 else 0.0
        delta = datetime.timedelta(hours=hours, minutes=minutes, seconds=seconds)
        tz = datetime.timezone(delta if sign == "+" else -delta)
        raw = f"{last.watched_at.astimezone(tz).isoformat()}|{last.id}"
        cursor = base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")

        assert _titles(fixed_rooms.history_page(fixed, cursor)) == ["第2話", "第1話"]

    @pytest.mark.parametrize(
        "cursor",
        [
            "not-base64!",
            "",
            "x" * 200,
            # `<時刻>|<id>` の形でないもの
            "MjAyNi0xMi0xN1QwMDowMDowMCswMDowMA",  # 区切りが無い
            "MjAyNi0xMi0xN1QwMDowMDowMHwx",  # 時差の無い時刻
            "MjAyNi0xMi0xN1QwMDowMDowMCswMDowMHww",  # id が 0
            "MjAyNi0xMi0xN1QwMDowMDowMCswMDowMHw5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OQ",  # bigint を超える
            "bm90IGEgdGltZXwx",  # 時刻でない
            "MDAwMS0wMS0wMVQwMDowMDowMCswMTowMHwx",  # UTC に揃えると 1 年より前
        ],
        ids=[
            "not-base64",
            "empty",
            "too-long",
            "no-separator",
            "naive-time",
            "zero-id",
            "huge-id",
            "not-a-time",
            "before-year-one",
        ],
    )
    def test_refuses_cursors_it_did_not_make(self, cursor):
        """形の違うカーソルは DB を引かずに断る（範囲外の id で問い合わせが落ちない）。"""
        fixed = _fixed()

        with pytest.raises(fixed_rooms.InvalidCursorError):
            fixed_rooms.history_page(fixed, cursor)
