"""切断された参加者の再接続（Pod の入れ替え · 回線の瞬断）。

自分から去ったのではない切断では、参加者をすぐには退室させず、``AWAY_GRACE_SECONDS`` の間は
戻りを待つ。戻ってきたら同じ参加者として続け、戻らなければ掃除（``sweep_away``）が退室させる。
"""

import asyncio
import json
import logging

import pytest
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator

from . import consumers, presence, repository
from .consumers import AnimePartyConsumer, sweep_away
from .entries import entries_total
from .factories import CREATE_OPTION, stored_room
from .models import Room

pytestmark = pytest.mark.django_db(transaction=True)

SERVER_RESTART = 1012
ABNORMAL = 1006


@pytest.fixture(autouse=True)
def forget_pending_room_deletes():
    yield
    consumers._pending_room_deletes.clear()


async def _connect() -> WebsocketCommunicator:
    communicator = WebsocketCommunicator(
        AnimePartyConsumer.as_asgi(), "/anime-store/party/"
    )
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


async def _create(communicator) -> dict:
    await communicator.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )
    created = await _recv_until(communicator, "create")
    await _drain(communicator)
    return created


async def _join(communicator, room_id: str, name: str = "guest", **extra) -> dict:
    await communicator.send_json_to(
        {
            "action": "join",
            "room_id": room_id,
            "user_name": name,
            "request_id": 1,
            **extra,
        }
    )
    return await _recv_until(communicator, "join")


async def _room_with_guest():
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    joined = await _join(guest, created["room_id"])
    await _drain(host)
    await _drain(guest)
    return host, created, guest, joined


def _events(caplog, event: str) -> list[logging.LogRecord]:
    return [r for r in caplog.records if getattr(r, "event", None) == event]


@database_sync_to_async
def _is_alive(room_id: str) -> bool:
    return Room.objects.alive().filter(room_id=room_id).exists()


def _names(room_id: str) -> list[str]:
    return [user["user_name"] for user in presence.list_members(room_id)]


async def test_the_resume_token_goes_only_to_its_owner():
    host = await _connect()
    await host.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )
    created = await _recv_until(host, "create")
    guest = await _connect()
    joined = await _join(guest, created["room_id"])

    assert created["resume_token"].startswith(created["user"]["user_id"] + ".")
    assert joined["resume_token"].startswith(joined["user"]["user_id"] + ".")
    assert created["resume_token"] != joined["resume_token"]
    # ほかの人へ配る入室の通知と一覧には載らない。
    broadcasts = [*await _drain(host), *await _drain(guest)]
    assert "secret" not in str(broadcasts)
    assert joined["resume_token"] not in str(broadcasts)
    assert created["resume_token"] not in str(broadcasts)
    for communicator in (host, guest):
        await communicator.disconnect()


@pytest.mark.parametrize("code", [SERVER_RESTART, ABNORMAL])
async def test_a_dropped_host_comes_back_as_the_same_host(code, caplog):
    caplog.set_level(logging.INFO)
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    entries = await database_sync_to_async(entries_total)()

    await host.disconnect(code=code)

    # 退室も委譲もしない。ほかの人には何も配らない。
    assert await _drain(guest) == []
    assert _names(room_id) == ["host", "guest"]
    assert presence.state(room_id, created["user"]["user_id"])[0] is True
    (away,) = _events(caplog, "user_away")
    assert (away.user_id, away.close_code) == (created["user"]["user_id"], code)
    assert _events(caplog, "user_left") == []

    back = await _connect()
    resumed = await _join(
        back, room_id, name="ignored", resume_token=created["resume_token"]
    )

    assert resumed["user"] == created["user"]
    assert resumed["user"]["is_host"] is True
    assert resumed["resume_token"] == created["resume_token"]
    rest = await _drain(back)
    assert [message["action"] for message in rest] == ["user_list", "room_setting"]
    assert [user["user_name"] for user in rest[0]["user_list"]] == ["host", "guest"]
    # ほかの人から見るとずっと在室していたので、入室は配らず、入室数にも数えない。
    assert await _drain(guest) == []
    assert await database_sync_to_async(entries_total)() == entries
    assert [r.user_id for r in _events(caplog, "user_resumed")] == [
        created["user"]["user_id"]
    ]
    # 戻った後は、ホストとして動ける（ルーム設定はホストだけが変えられる）。
    await back.send_json_to(
        {"action": "update_setting", "one_way": True, "request_id": 2}
    )
    assert (await guest.receive_json_from())["one_way"] is True
    # 期限が過ぎても掃除されない。
    await sweep_away()
    assert _names(room_id) == ["host", "guest"]
    for communicator in (back, guest):
        await communicator.disconnect()


@pytest.mark.parametrize("code", [1000, 1001, 1005])
async def test_a_user_who_closes_the_connection_leaves_at_once(code):
    host, created, guest, _ = await _room_with_guest()

    await guest.disconnect(code=code)

    assert (await host.receive_json_from())["action"] == "leave"
    assert _names(created["room_id"]) == ["host"]
    await host.disconnect()


async def test_an_away_user_who_does_not_come_back_leaves_after_the_grace(
    monkeypatch, caplog
):
    caplog.set_level(logging.INFO)
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    await guest.disconnect(code=SERVER_RESTART)

    # 猶予の間は掃除しない。
    await sweep_away()
    assert _names(room_id) == ["host", "guest"]
    assert await _drain(host) == []

    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
    late = await _connect()
    late_joined = await _join(late, room_id, name="late")
    await _drain(host)
    await late.disconnect(code=ABNORMAL)
    await sweep_away()

    left = await host.receive_json_from()
    assert (left["action"], left["user"]["user_name"]) == ("leave", "late")
    listed = await host.receive_json_from()
    assert [user["user_name"] for user in listed["user_list"]] == ["host", "guest"]
    (record,) = _events(caplog, "user_left")
    assert (record.reason, record.remaining, record.is_host) == (
        "away_expired",
        2,
        False,
    )
    # 掃除された後に戻ると、新しい参加者として入る（ほかの人へ入室を配る）。
    back = await _connect()
    again = await _join(
        back, room_id, name="late", resume_token=late_joined["resume_token"]
    )
    assert again["user"]["user_id"] != late_joined["user"]["user_id"]
    assert (await host.receive_json_from())["action"] == "user_add"
    for communicator in (host, back):
        await communicator.disconnect()


async def test_the_host_is_handed_over_when_the_away_host_does_not_come_back(
    monkeypatch,
):
    host, created, guest, joined = await _room_with_guest()
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

    await host.disconnect(code=SERVER_RESTART)
    await sweep_away()

    messages = await _drain(guest)
    assert [message["action"] for message in messages] == [
        "server_message",
        "leave",
        "user_list",
    ]
    assert messages[0]["message_type"] == "host_change"
    assert messages[2]["user_list"] == [{**joined["user"], "is_host": True}]
    await guest.disconnect()


async def test_the_room_of_an_away_owner_is_deleted_only_after_the_grace(monkeypatch):
    """「オーナー退室で削除」のルームは、オーナーが切れただけでは消さない。"""
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    await host.send_json_to(
        {"action": "update_setting", "owner_leave_delete": True, "request_id": 2}
    )
    await _recv_until(guest, "room_setting")
    await _drain(host)
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

    await host.disconnect(code=SERVER_RESTART)

    assert await _is_alive(room_id) is True
    assert await _drain(guest) == []

    await sweep_away()

    deleted = await guest.receive_json_from()
    assert deleted == {"action": "server_message", "message_type": "room_deleted"}
    assert await _is_alive(room_id) is False
    await guest.disconnect()


async def test_a_room_everyone_dropped_from_is_closed_after_both_graces(monkeypatch):
    host = await _connect()
    created = await _create(host)
    room_id = created["room_id"]
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

    await host.disconnect(code=SERVER_RESTART)
    await sweep_away()

    # 最後の 1 人が退室したときと同じく、無人の猶予の後で消す。
    assert _names(room_id) == []
    assert await _is_alive(room_id) is True
    assert room_id in consumers._pending_room_deletes
    consumers._schedule_room_delete(await stored_room(room_id), delay=0)
    await consumers._pending_room_deletes[room_id]
    assert await _is_alive(room_id) is False


async def test_a_resume_before_the_server_notices_the_drop_replaces_the_connection(
    caplog,
):
    """回線が切れても、サーバーが古い接続の切断に気付く前に再接続が来る。"""
    caplog.set_level(logging.INFO)
    host, created, guest, joined = await _room_with_guest()
    room_id = created["room_id"]

    back = await _connect()
    resumed = await _join(back, room_id, resume_token=joined["resume_token"])

    assert resumed["user"] == joined["user"]
    # 古い接続は、退室の後始末をせずに閉じられる。
    closed = await guest.receive_output()
    assert closed == {"type": "websocket.close", "code": consumers.CLOSE_SUPERSEDED}
    await guest.disconnect(code=ABNORMAL)
    assert _names(room_id) == ["host", "guest"]
    assert await _drain(host) == []
    assert _events(caplog, "user_away") == []
    assert _events(caplog, "user_left") == []
    # 配信は新しい接続にだけ届く。
    await host.send_json_to(
        {"action": "reaction", "reaction_type": "smile", "request_id": 3}
    )
    assert (await _recv_until(back, "reaction"))["reaction_type"] == "smile"
    for communicator in (host, back):
        await communicator.disconnect()


async def test_the_old_connection_cleaning_up_late_does_not_remove_the_member():
    """取って代わられたことを知らされる前に古い接続が閉じても、戻った参加者は消えない。"""
    host, created, guest, joined = await _room_with_guest()
    room_id = created["room_id"]
    # 新しい接続が在室を引き継いだ（古い接続への通知はまだ届いていない）。
    assert presence.resume(room_id, joined["resume_token"], "new-connection")

    await guest.send_json_to({"action": "leave", "request_id": 2})
    await guest.receive_output()

    assert _names(room_id) == ["host", "guest"]
    assert await _drain(host) == []
    await host.disconnect()


async def test_the_old_connection_dropping_late_does_not_make_the_member_away(caplog):
    caplog.set_level(logging.INFO)
    host, created, guest, joined = await _room_with_guest()
    room_id = created["room_id"]
    assert presence.resume(room_id, joined["resume_token"], "new-connection")

    await guest.disconnect(code=ABNORMAL)

    assert _events(caplog, "user_away") == []
    assert presence.expired_away(float("inf")) == []
    await host.disconnect()


async def test_a_connection_that_already_left_ignores_being_superseded():
    host, created, guest, joined = await _room_with_guest()
    conn = json.loads(
        presence._client().hget(
            presence._members(created["room_id"]), joined["user"]["user_id"]
        )
    )["conn"]
    await guest.send_json_to({"action": "leave", "request_id": 2})
    assert (await guest.receive_output())["type"] == "websocket.close"

    await get_channel_layer().send(conn, {"type": "superseded"})

    # 2 回目の close は送らない。
    assert await guest.receive_nothing()
    await guest.disconnect()
    await host.disconnect()


async def test_whoever_enters_a_room_left_without_a_host_becomes_the_host(caplog):
    """全員が抜けた後、猶予の間に入り直したルームにホストがいない、ということにしない。"""
    caplog.set_level(logging.INFO)
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    await guest.disconnect()
    await host.disconnect()

    first = await _connect()
    joined = await _join(first, room_id, name="first")
    rest = await _drain(first)

    assert joined["user"]["is_host"] is True
    # join の応答の is_host を見ない拡張機能にも、host_change で伝える。
    assert {"action": "server_message", "message_type": "host_change"} in rest
    assert len(_events(caplog, "host_changed")) == 1
    second = await _connect()
    assert (await _join(second, room_id, name="second"))["user"]["is_host"] is False
    assert "host_change" not in str(await _drain(second))
    for communicator in (first, second):
        await communicator.disconnect()


@pytest.mark.parametrize("token", [None, 123, ["x"], "x" * 500])
async def test_a_malformed_resume_token_is_treated_as_none(token):
    host = await _connect()
    created = await _create(host)

    guest = await _connect()
    joined = await _join(guest, created["room_id"], resume_token=token)

    assert joined["user"]["is_host"] is False
    assert (await host.receive_json_from())["action"] == "user_add"
    for communicator in (host, guest):
        await communicator.disconnect()


async def test_a_spectator_dropped_by_the_server_is_not_made_away(caplog):
    caplog.set_level(logging.INFO)
    host = await _connect()
    created = await _create(host)
    viewer = await _connect()
    await viewer.send_json_to(
        {"action": "spectate", "room_id": created["room_id"], "request_id": 1}
    )
    await _recv_until(viewer, "spectate")

    await viewer.disconnect(code=SERVER_RESTART)

    assert _events(caplog, "user_away") == []
    assert len(_events(caplog, "spectator_left")) == 1
    assert presence.expired_away(float("inf")) == []
    await host.disconnect()


async def test_the_sweep_skips_users_whose_room_is_gone(monkeypatch):
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
    await guest.disconnect(code=SERVER_RESTART)
    await database_sync_to_async(Room.objects.filter(room_id=room_id).delete)()

    await sweep_away()

    assert await _drain(host) == []
    assert presence.expired_away(float("inf")) == []
    await host.disconnect()


class TestSweeper:
    async def test_each_worker_sweeps_on_its_own_once_someone_connects(
        self, monkeypatch
    ):
        monkeypatch.setattr(consumers, "SWEEPER_ENABLED", True)
        monkeypatch.setattr(consumers, "AWAY_SWEEP_SECONDS", 0.01)
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        monkeypatch.setattr(consumers, "_sweeper", None)
        host, created, guest, _ = await _room_with_guest()
        sweeper = consumers._sweeper
        assert sweeper is not None

        await guest.disconnect(code=SERVER_RESTART)

        assert (await host.receive_json_from())["action"] == "leave"
        # 接続が増えても、ワーカーに 1 つだけ。
        other = await _connect()
        assert consumers._sweeper is sweeper
        for communicator in (host, other):
            await communicator.disconnect()
        sweeper.cancel()

    async def test_a_failed_sweep_is_logged_and_the_next_one_still_runs(
        self, monkeypatch, caplog
    ):
        monkeypatch.setattr(consumers, "AWAY_SWEEP_SECONDS", 0.01)
        runs = []
        ran_again = asyncio.Event()

        async def sweep():
            runs.append(1)
            if len(runs) == 1:
                raise RuntimeError("boom")
            ran_again.set()

        monkeypatch.setattr(consumers, "sweep_away", sweep)
        task = asyncio.create_task(consumers._sweep_forever())

        await asyncio.wait_for(ran_again.wait(), timeout=5)
        task.cancel()

        assert len(_events(caplog, "away_sweep_failed")) == 1

    async def test_a_sweeper_of_a_finished_event_loop_is_replaced(self, monkeypatch):
        monkeypatch.setattr(consumers, "SWEEPER_ENABLED", True)
        finished = asyncio.get_running_loop().create_future()
        finished.cancel()
        monkeypatch.setattr(consumers, "_sweeper", finished)

        consumers.ensure_sweeper()

        assert consumers._sweeper is not finished
        consumers._sweeper.cancel()


async def test_someone_entering_before_the_host_is_handed_over_does_not_become_a_host(
    monkeypatch,
):
    """ホストが抜けてから委譲されるまでの間の入室。委譲と同じ人（最も早く入った人）がホスト。"""
    host, created, guest, joined = await _room_with_guest()
    room_id = created["room_id"]
    presence.remove_member(room_id, created["user"]["user_id"])

    late = await _connect()
    late_joined = await _join(late, room_id, name="late")

    assert late_joined["user"]["is_host"] is False
    assert "host_change" not in str(await _drain(late))
    assert {"action": "server_message", "message_type": "host_change"} in (
        await _drain(guest)
    )
    assert presence.state(room_id, joined["user"]["user_id"])[0] is True
    for communicator in (host, guest, late):
        await communicator.disconnect()


async def test_one_failing_away_user_does_not_stop_the_sweep(monkeypatch, caplog):
    host, created, guest, _ = await _room_with_guest()
    other_host = await _connect()
    other = await _create(other_host)
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
    await guest.disconnect(code=SERVER_RESTART)
    await other_host.disconnect(code=SERVER_RESTART)
    load_setting = repository.load_setting
    failed = []

    async def flaky(room):
        if not failed:
            failed.append(str(room.room_id))
            raise RuntimeError("boom")
        return await load_setting(room)

    monkeypatch.setattr(repository, "load_setting", flaky)
    await sweep_away()

    # 失敗した 1 人は退室させておらず（後始末が抜けない）、次の掃除で片付く。
    assert len(_events(caplog, "away_sweep_failed")) == 1
    rooms = {created["room_id"], other["room_id"]}
    (kept,) = failed
    (swept,) = rooms - {kept}
    assert len(presence.expired_away(float("inf"))) == 1
    await sweep_away()
    assert presence.expired_away(float("inf")) == []
    assert _names(created["room_id"]) == ["host"]
    assert _names(other["room_id"]) == []
    assert swept != kept
    await host.disconnect()


class TestLifespan:
    """ワーカーの起動時から掃除を回す（接続が 1 つも来なくても、前の Pod の離席者を片付ける）。"""

    async def test_the_sweeper_runs_from_startup_until_shutdown(self, monkeypatch):
        from d_party.asgi import application  # noqa: PLC0415 - settings の読み込み後に

        monkeypatch.setattr(consumers, "SWEEPER_ENABLED", True)
        monkeypatch.setattr(consumers, "_sweeper", None)
        inbox: asyncio.Queue = asyncio.Queue()
        sent = []

        async def send(message):
            sent.append(message["type"])

        running = asyncio.create_task(
            application({"type": "lifespan"}, inbox.get, send)
        )
        await inbox.put({"type": "lifespan.startup"})
        await asyncio.sleep(0.01)
        sweeper = consumers._sweeper
        assert sweeper is not None
        assert not sweeper.done()
        assert sent == ["lifespan.startup.complete"]

        await inbox.put({"type": "lifespan.shutdown"})
        await asyncio.wait_for(running, timeout=5)

        assert sent == ["lifespan.startup.complete", "lifespan.shutdown.complete"]
        assert consumers._sweeper is None
        await asyncio.sleep(0)
        assert sweeper.cancelled()

    def test_stopping_without_a_sweeper_does_nothing(self, monkeypatch):
        monkeypatch.setattr(consumers, "_sweeper", None)

        consumers.stop_sweeper()

        assert consumers._sweeper is None


async def test_someone_chosen_as_the_host_by_another_connection_is_told(monkeypatch):
    """同時に入った接続（や委譲）に選ばれていた人にも、自分がホストだと伝える。"""
    host, created, guest, _ = await _room_with_guest()
    room_id = created["room_id"]
    await guest.disconnect()
    await host.disconnect()

    async def chosen_elsewhere(room):
        # 入室してから自分で確かめるまでの間に、別の接続がこの人をホストに決めた。
        assert presence.ensure_host(room.room_id) is not None

    monkeypatch.setattr(repository, "ensure_host", chosen_elsewhere)
    first = await _connect()
    joined = await _join(first, room_id, name="first")

    assert joined["user"]["is_host"] is True
    assert {"action": "server_message", "message_type": "host_change"} in (
        await _drain(first)
    )
    await first.disconnect()


async def test_a_room_lost_while_entering_is_closed(monkeypatch):
    host, created, _, _ = await _room_with_guest()
    room_id = created["room_id"]

    async def lost(room):
        presence.close_room(room.room_id)

    monkeypatch.setattr(repository, "ensure_host", lost)
    late = await _connect()
    await late.send_json_to(
        {"action": "join", "room_id": room_id, "user_name": "late", "request_id": 1}
    )

    deleted = await _recv_until(host, "server_message")
    assert deleted["message_type"] == "room_deleted"
    assert not await _is_alive(room_id)


async def test_someone_who_came_back_during_the_sweep_is_not_removed(monkeypatch):
    """掃除が拾ってから退室させるまでの間に戻ってきた人。"""
    host, created, guest, joined = await _room_with_guest()
    room_id = created["room_id"]
    monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
    await guest.disconnect(code=SERVER_RESTART)
    find_alive_room = repository.find_alive_room

    async def comes_back(found_room_id):
        assert presence.resume(room_id, joined["resume_token"], "new-conn")
        return await find_alive_room(found_room_id)

    monkeypatch.setattr(repository, "find_alive_room", comes_back)
    await sweep_away()

    assert _names(room_id) == ["host", "guest"]
    assert await _drain(host) == []
    await host.disconnect()
