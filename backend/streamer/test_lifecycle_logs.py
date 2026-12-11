"""入退室などの節目のログ（``event`` 付きの INFO）。増幅する操作は記録しない。"""

import asyncio
import logging
import uuid

import pytest
from channels.testing import WebsocketCommunicator

from . import consumers, repository
from .consumers import CLOSE_NORMAL, AnimePartyConsumer, DmmPartyConsumer
from .factories import CREATE_OPTION, stored_room

pytestmark = pytest.mark.django_db(transaction=True)

LOGGER = "streamer.consumers"
OPTION = {"time": 1.5, "src": None, "paused": False, "rate": 1, "part_id": "1"}


@pytest.fixture(autouse=True)
def capture_info(caplog):
    caplog.set_level(logging.INFO, logger=LOGGER)
    yield
    consumers._pending_room_deletes.clear()


async def _connect(
    consumer=AnimePartyConsumer, path: str = "/anime-store/party/"
) -> WebsocketCommunicator:
    communicator = WebsocketCommunicator(consumer.as_asgi(), path)
    connected, _ = await communicator.connect()
    assert connected
    return communicator


async def _recv_until(communicator, action: str) -> dict:
    while True:
        message = await communicator.receive_json_from()
        if message["action"] == action:
            return message


async def _recv_all(communicator, *actions: str) -> None:
    pending = set(actions)
    while pending:
        pending.discard((await communicator.receive_json_from())["action"])


async def _create(host) -> dict:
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
    await _recv_all(host, "user_list", "room_setting")
    return created


async def _join(guest, room_id: str) -> dict:
    await guest.send_json_to(
        {"action": "join", "room_id": room_id, "user_name": "guest", "request_id": 1}
    )
    joined = await _recv_until(guest, "join")
    await _recv_all(guest, "user_list", "room_setting")
    return joined


def _events(caplog, event: str) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == LOGGER and getattr(r, "event", None) == event
    ]


def _fields(record: logging.LogRecord, *names: str) -> dict:
    return {name: getattr(record, name) for name in names}


async def test_create_and_join_are_logged_with_ids_only(caplog):
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    joined = await _join(guest, created["room_id"])

    (room_created,) = _events(caplog, "room_created")
    assert _fields(room_created, "service", "room_id", "user_id") == {
        "service": "anime_store",
        "room_id": created["room_id"],
        "user_id": created["user"]["user_id"],
    }
    (user_joined,) = _events(caplog, "user_joined")
    assert _fields(user_joined, "room_id", "user_id") == {
        "room_id": created["room_id"],
        "user_id": joined["user"]["user_id"],
    }
    assert all(r.levelno == logging.INFO for r in (room_created, user_joined))
    # ユーザー名は入力なので載せない。
    assert not any(hasattr(r, "user_name") for r in caplog.records)
    assert "host" not in room_created.getMessage()
    assert "guest" not in user_joined.getMessage()
    await guest.disconnect()
    await host.disconnect()


async def test_leave_logs_the_close_code_and_remaining_members(caplog):
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    joined = await _join(guest, created["room_id"])
    await _recv_all(host, "user_add", "user_list")

    await guest.send_json_to({"action": "leave", "request_id": 2})
    assert await guest.receive_output() == {
        "type": "websocket.close",
        "code": CLOSE_NORMAL,
    }
    await _recv_until(host, "leave")

    (left,) = _events(caplog, "user_left")
    assert _fields(
        left, "room_id", "user_id", "is_host", "remaining", "close_code"
    ) == {
        "room_id": created["room_id"],
        "user_id": joined["user"]["user_id"],
        "is_host": False,
        "remaining": 1,
        "close_code": CLOSE_NORMAL,
    }
    await host.disconnect()


async def test_disconnect_logs_the_clients_close_code(caplog):
    host = await _connect()
    created = await _create(host)

    await host.disconnect(code=1001)

    (left,) = _events(caplog, "user_left")
    assert _fields(left, "room_id", "is_host", "remaining", "close_code") == {
        "room_id": created["room_id"],
        "is_host": True,
        "remaining": 0,
        "close_code": 1001,
    }


async def test_host_leaving_logs_the_host_change(caplog):
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    await _join(guest, created["room_id"])
    await _recv_all(host, "user_add", "user_list")

    await host.disconnect()
    # host_change は server_message として届く。
    await _recv_all(guest, "server_message", "leave", "user_list")

    (changed,) = _events(caplog, "host_changed")
    assert changed.room_id == created["room_id"]
    await guest.disconnect()


async def test_delete_room_logs_the_close_with_its_reason(caplog):
    host = await _connect()
    created = await _create(host)

    await host.send_json_to({"action": "delete_room", "request_id": 2})
    await _recv_until(host, "server_message")

    (closed,) = _events(caplog, "room_closed")
    assert _fields(closed, "room_id", "reason") == {
        "room_id": created["room_id"],
        "reason": "host_delete",
    }
    await host.disconnect()


async def test_setting_update_and_owner_leave_delete_are_logged(caplog):
    host = await _connect()
    created = await _create(host)

    await host.send_json_to(
        {"action": "update_setting", "owner_leave_delete": True, "request_id": 2}
    )
    await _recv_until(host, "room_setting")
    await host.disconnect()

    (updated,) = _events(caplog, "room_setting_updated")
    assert updated.room_id == created["room_id"]
    assert updated.setting == {
        "one_way": False,
        "owner_leave_delete": True,
        "disable_reaction": False,
    }
    (closed,) = _events(caplog, "room_closed")
    assert closed.reason == "owner_left"


async def test_a_grace_delete_that_finds_someone_back_logs_nothing(caplog):
    host = await _connect()
    created = await _create(host)
    await host.disconnect()
    guest = await _connect()
    await _join(guest, created["room_id"])  # 予約を取り消す
    caplog.clear()

    # 別ワーカーの予約が残っていた場合。削除前の生存確認で何もしない。
    consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
    await consumers._pending_room_deletes[created["room_id"]]

    assert _events(caplog, "room_closed") == []
    assert _events(caplog, "room_close_failed") == []
    await guest.disconnect()


async def test_the_grace_delete_logs_the_close_as_empty(caplog):
    host = await _connect()
    created = await _create(host)
    await host.disconnect()
    assert created["room_id"] in consumers._pending_room_deletes

    consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
    await consumers._pending_room_deletes[created["room_id"]]

    (closed,) = _events(caplog, "room_closed")
    assert _fields(closed, "service", "room_id", "reason") == {
        "service": "anime_store",
        "room_id": created["room_id"],
        "reason": "empty",
    }


async def test_a_failing_grace_delete_is_logged_instead_of_lost(monkeypatch, caplog):
    host = await _connect()
    created = await _create(host)
    await host.disconnect()

    async def boom(room_id):
        raise RuntimeError("database is gone")

    monkeypatch.setattr(repository, "close_room_if_empty", boom)
    consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
    task = consumers._pending_room_deletes[created["room_id"]]
    await task  # タスク自身は落ちない（例外は記録して飲む）。
    assert task.exception() is None

    (failed,) = _events(caplog, "room_close_failed")
    assert failed.levelno == logging.ERROR
    assert failed.room_id == created["room_id"]
    assert "database is gone" in failed.exc_text


async def test_failed_join_logs_only_a_well_formed_room_id(caplog):
    missing = str(uuid.uuid4())
    for room_id in (missing, "not-a-uuid"):
        guest = await _connect()
        await guest.send_json_to(
            {"action": "join", "room_id": room_id, "user_name": "g", "request_id": 1}
        )
        assert (await guest.receive_json_from())["message_type"] == "failed_join"
        await guest.disconnect()

    first, second = _events(caplog, "join_failed")
    assert first.room_id == missing
    assert second.room_id is None
    assert "not-a-uuid" not in caplog.text


async def test_spectators_are_logged_on_both_ends(caplog):
    host = await _connect()
    created = await _create(host)
    spectator = await _connect()
    await spectator.send_json_to(
        {"action": "spectate", "room_id": created["room_id"], "request_id": 1}
    )
    await _recv_until(spectator, "spectate")
    await spectator.disconnect(code=1000)

    (joined,) = _events(caplog, "spectator_joined")
    (left,) = _events(caplog, "spectator_left")
    assert joined.room_id == left.room_id == created["room_id"]
    assert left.close_code == 1000
    assert not hasattr(joined, "user_id")

    missing = await _connect()
    await missing.send_json_to(
        {"action": "spectate", "room_id": str(uuid.uuid4()), "request_id": 1}
    )
    assert (await missing.receive_json_from())["message_type"] == "failed_spectate"
    await missing.disconnect()
    assert len(_events(caplog, "spectate_failed")) == 1
    await host.disconnect()


async def test_amplified_operations_are_not_logged(caplog):
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    await _join(guest, created["room_id"])
    await _recv_all(host, "user_add", "user_list")
    caplog.clear()

    await host.send_json_to(
        {
            "action": "video_operation",
            "operation": "playing",
            "option": OPTION,
            "request_id": 2,
        }
    )
    await _recv_until(guest, "video_operation")
    await host.send_json_to(
        {"action": "reaction", "reaction_type": "good", "request_id": 3}
    )
    await _recv_until(guest, "reaction")
    await guest.send_json_to({"action": "sync_request", "request_id": 4})
    await _recv_until(guest, "sync_response")
    # 配信が終わるのを待ってから数える。
    await asyncio.sleep(0)

    assert [r for r in caplog.records if r.name == LOGGER] == []
    await guest.disconnect()
    await host.disconnect()


async def test_dmm_tv_rooms_are_logged_under_their_own_service(caplog):
    host = await _connect(DmmPartyConsumer, "/dmm-tv/party/")
    created = await _create(host)
    await host.send_json_to({"action": "delete_room", "request_id": 2})
    await _recv_until(host, "server_message")

    (room_created,) = _events(caplog, "room_created")
    (room_closed,) = _events(caplog, "room_closed")
    assert room_created.service == room_closed.service == "dmm_tv"
    assert room_closed.room_id == created["room_id"]
    assert room_closed.reason == "host_delete"
    await host.disconnect()
