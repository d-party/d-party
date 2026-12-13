"""常設ルーム（``fixed_rooms.py``）のテスト。WebSocket から読み込む流れと、しおり · 履歴 · 続きから。

REST API は ``api/test_fixed_rooms.py``。
"""

import datetime
import logging
import secrets

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.core.management import call_command
from django.db import DatabaseError
from django.utils import timezone

from . import consumers, fixed_rooms, presence, repository
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .factories import AnimeRoomFactory, enter
from .fixed_rooms import Episode
from .models import ANIME_STORE, DMM_TV, FixedRoom, FixedRoomHistory, Room
from .playback import Playback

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
        (None, None),
        (5, None),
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


@pytest.fixture(autouse=True)
def forget_pending_room_deletes():
    yield
    consumers._pending_room_deletes.clear()


async def _connect(consumer=AnimePartyConsumer, path="/anime-store/party/"):
    communicator = WebsocketCommunicator(consumer.as_asgi(), path)
    connected, _ = await communicator.connect()
    assert connected
    return communicator


async def _drain(communicator) -> list[dict]:
    messages = []
    while not await communicator.receive_nothing():
        messages.append(await communicator.receive_json_from())
    return messages


async def _recv_until(communicator, action: str) -> dict:
    while True:
        message = await communicator.receive_json_from()
        if message["action"] == action:
            return message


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
        await _drain(communicator)
    return first


async def _join(communicator, room_id: str) -> dict:
    await communicator.send_json_to(
        {"action": "join", "room_id": room_id, "user_name": "guest", "request_id": 1}
    )
    joined = await _recv_until(communicator, "join")
    await _drain(communicator)
    return joined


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


@database_sync_to_async
def _alive(room_id: object) -> bool:
    return Room.objects.alive().filter(room_id=room_id).exists()


@ws
async def test_loading_into_a_fixed_room_starts_a_session_with_its_url():
    fixed = await database_sync_to_async(_fixed)()
    host = await _connect()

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

    guest = await _connect()
    joined = await _join(guest, created["room_id"])
    # 入った人の共有 URL も常設ルームの URL になる。
    assert joined["room_code"] == fixed.code
    assert joined["fixed_room"] == created["fixed_room"]
    await host.disconnect()
    await guest.disconnect()


@ws
async def test_an_ordinary_room_says_nothing_about_fixed_rooms():
    host = await _connect()
    await host.send_json_to(
        {"action": "create", "user_name": "host", "part_id": "1", "request_id": 1}
    )
    created = await _recv_until(host, "create")

    assert "fixed_room" not in created
    assert len(created["room_code"]) == 11
    await host.disconnect()


@ws
async def test_loading_again_moves_everyone_to_the_new_session():
    fixed = await database_sync_to_async(_fixed)()
    first_host = await _connect()
    first = await _load(first_host, fixed.code)
    guest = await _connect()
    await _join(guest, first["room_id"])

    # 別の人が DMM TV の作品を読み込む（サービスをまたいでもよい）。
    loader = await _connect(DmmPartyConsumer, "/dmm-tv/party/")
    second = await _load(
        loader, fixed.code, part_id="s1/c4", title="月面喫茶 第4話", user_name="mio"
    )

    assert second["action"] == "create"
    for communicator in (first_host, guest):
        moved = await _recv_until(communicator, "room_moved")
        assert moved["service"] == "dmm-tv"
        assert moved["part_id"] == "s1/c4"
        assert moved["room_id"] == second["room_id"]
        assert moved["title"] == "月面喫茶 第4話"
        assert moved["user"]["user_name"] == "mio"
        # 移動を知らない版の拡張機能のため、続けて削除も届く。
        deleted = await _recv_until(communicator, "server_message")
        assert deleted["message_type"] == "room_deleted"
    assert await _alive(first["room_id"]) is False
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
    host = await _connect()

    refused = await _load(host, "0" * 12)

    assert refused == {"action": "server_message", "message_type": "failed_load"}
    assert await database_sync_to_async(Room.objects.count)() == 0
    (record,) = [
        r for r in caplog.records if r.__dict__.get("event") == "fixed_room_load_failed"
    ]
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

    stranger = await _connect()
    refused = await _load(stranger, fixed.code, owner_key=_key())
    assert refused["message_type"] == "failed_load"
    await stranger.disconnect()

    owner = await _connect()
    created = await _load(owner, fixed.code, owner_key=key)
    assert created["action"] == "create"
    await owner.disconnect()


@ws
async def test_closing_a_session_bookmarks_where_it_was():
    fixed = await database_sync_to_async(_fixed)()
    host = await _connect()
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
    await _recv_until(host, "server_message")

    stored = await _reload(fixed)
    assert stored.session_id is None
    assert stored.bookmark_position == 155.0 - fixed_rooms.RESUME_REWIND_SECONDS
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
    (failed,) = [
        r for r in caplog.records if r.__dict__.get("event") == "fixed_room_fold_failed"
    ]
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
    (failed,) = [
        r
        for r in caplog.records
        if r.__dict__.get("event") == "fixed_room_lookup_failed"
    ]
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
        for r in caplog.records
        if r.__dict__.get("event") == "fixed_room_lookup_failed"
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

    guest = await _connect()
    joined = await _join(guest, str(resumed.room_id))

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
    closed = [r for r in caplog.records if r.__dict__.get("event") == "room_closed"]
    assert [(r.room_id, r.reason) for r in closed] == [(str(unused.pk), "unused")]


@pytest.mark.django_db
def test_dmm_sessions_keep_their_service():
    fixed = _fixed()
    _, room, _ = fixed_rooms.load(
        fixed.code, "", Episode(DMM_TV, {"season": "s", "content": "c"}, "月面", 0)
    )

    assert room.service == "dmm_tv"
    assert room.part_id == "s/c"
