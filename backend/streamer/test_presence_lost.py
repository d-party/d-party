"""在室情報（Redis）が消えたルームの扱い。

Redis が再起動するとルームの在室情報は消える。そのルームではもう同期できないので、
気付いた時点でルームを終わらせ、残っている接続へ ``room_deleted`` を送る。
"""

import asyncio
import logging

import pytest
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator

from . import consumers, presence, repository
from .consumers import AnimePartyConsumer
from .factories import CREATE_OPTION, stored_room
from .format import HostSend, ServerMessage
from .models import ANIME_STORE, Room

pytestmark = pytest.mark.django_db(transaction=True)

OPTION = {"time": 12.5, "src": "blob:x", "paused": False, "rate": 1, "part_id": "1"}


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


async def _room_with_guest():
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
    room_id = (await _recv_until(host, "create"))["room_id"]
    guest = await _connect()
    await guest.send_json_to(
        {"action": "join", "room_id": room_id, "user_name": "guest", "request_id": 1}
    )
    await _recv_until(guest, "join")
    await _drain(host)
    await _drain(guest)
    return host, guest, room_id


@database_sync_to_async
def _is_alive(room_id: str) -> bool:
    return Room.objects.alive().filter(room_id=room_id).exists()


def _closed(caplog) -> list[tuple[str, str]]:
    return [
        (record.room_id, record.reason)
        for record in caplog.records
        if getattr(record, "event", None) == "room_closed"
    ]


async def test_an_action_in_a_lost_room_ends_it_for_everyone(caplog):
    caplog.set_level(logging.INFO)
    host, guest, room_id = await _room_with_guest()
    await guest.send_json_to(
        {"action": "reaction", "reaction_type": "smile", "request_id": 2}
    )
    await _recv_until(host, "reaction")
    # 在室情報だけが消える（数えていたリアクションは残る）ことは実際には無いが、残っていれば足す。
    presence._client().delete(*presence._keys(room_id))

    await guest.send_json_to(
        {
            "action": "video_operation",
            "operation": "play",
            "option": OPTION,
            "request_id": 2,
        }
    )

    for communicator in (host, guest):
        message = await communicator.receive_json_from()
        assert message == {"action": "server_message", "message_type": "room_deleted"}
    assert await _is_alive(room_id) is False
    # ルームの終わり方は通常と同じで、リアクションは集計へ畳み込まれる。
    count = await database_sync_to_async(
        lambda: ANIME_STORE.reaction_stats.get(reaction_type="S").count
    )()
    assert count == 1
    assert _closed(caplog) == [(room_id, "presence_lost")]

    # 残りの接続が続けて操作しても、閉じるのも知らせるのも 1 回だけ。
    await host.send_json_to(
        {
            "action": "video_operation",
            "operation": "play",
            "option": OPTION,
            "request_id": 3,
        }
    )
    assert await _drain(host) == []
    assert await _drain(guest) == []
    assert _closed(caplog) == [(room_id, "presence_lost")]
    await host.disconnect()
    await guest.disconnect()


async def test_a_message_for_the_host_in_a_lost_room_ends_it(caplog):
    caplog.set_level(logging.INFO)
    host, guest, room_id = await _room_with_guest()
    presence.close_room(room_id)

    # ホスト宛ての配信（sync_request など）を受けた接続が、消えていることに気付く。
    message = HostSend(
        response=ServerMessage(message_type="room_deleted"), sender_channel_name=""
    )
    await get_channel_layer().group_send(room_id, message.model_dump(mode="json"))

    for communicator in (host, guest):
        received = await communicator.receive_json_from()
        assert received["message_type"] == "room_deleted"
    assert await _drain(host) == []
    assert await _is_alive(room_id) is False
    assert _closed(caplog) == [(room_id, "presence_lost")]
    await host.disconnect()
    await guest.disconnect()


async def test_leaving_a_lost_room_ends_it():
    host, guest, room_id = await _room_with_guest()
    presence.close_room(room_id)

    await guest.disconnect()

    message = await host.receive_json_from()
    assert message == {"action": "server_message", "message_type": "room_deleted"}
    assert await _is_alive(room_id) is False
    await host.disconnect()


@pytest.mark.parametrize(
    ("action", "failure"),
    [("join", "failed_join"), ("spectate", "failed_spectate")],
)
async def test_a_lost_room_cannot_be_entered_and_is_closed(caplog, action, failure):
    caplog.set_level(logging.INFO)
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
    room_id = (await _recv_until(host, "create"))["room_id"]
    await host.disconnect()  # 猶予の間、ルームは無人のまま残る。
    presence.close_room(room_id)

    visitor = await _connect()
    await visitor.send_json_to(
        {"action": action, "room_id": room_id, "user_name": "a", "request_id": 1}
    )

    assert (await visitor.receive_json_from())["message_type"] == failure
    assert await _is_alive(room_id) is False
    assert _closed(caplog) == [(room_id, "presence_lost")]
    await visitor.disconnect()


async def test_a_second_spectate_is_ignored():
    host, guest, room_id = await _room_with_guest()
    viewer = await _connect()
    spectate = {"action": "spectate", "room_id": room_id, "request_id": 1}
    await viewer.send_json_to(spectate)
    await _recv_until(viewer, "spectate")
    await _drain(viewer)

    await viewer.send_json_to(spectate)

    assert await viewer.receive_nothing()
    for communicator in (viewer, guest, host):
        await communicator.disconnect()


async def test_a_superseded_delete_does_not_drop_the_newer_one():
    """予約し直された猶予つき削除を、古いタスクの後始末が消さない。"""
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
    room_id = (await _recv_until(host, "create"))["room_id"]
    consumers._schedule_room_delete(await stored_room(room_id), delay=0)
    old = consumers._pending_room_deletes[room_id]
    newer = asyncio.get_running_loop().create_future()
    consumers._pending_room_deletes[room_id] = newer

    await old

    assert consumers._pending_room_deletes[room_id] is newer
    newer.cancel()
    await host.disconnect()


@pytest.mark.parametrize("action", ["join", "spectate"])
async def test_entering_a_lost_room_tells_those_still_connected(action):
    """入室しようとした接続が閉じたときも、まだつながっている接続へ知らせる。"""
    host, guest, room_id = await _room_with_guest()
    presence.close_room(room_id)

    visitor = await _connect()
    await visitor.send_json_to(
        {"action": action, "room_id": room_id, "user_name": "a", "request_id": 1}
    )

    assert (await visitor.receive_json_from())["message_type"].startswith("failed_")
    for communicator in (host, guest):
        message = await communicator.receive_json_from()
        assert message == {"action": "server_message", "message_type": "room_deleted"}
    assert await _is_alive(room_id) is False
    for communicator in (visitor, host, guest):
        await communicator.disconnect()


async def test_closing_a_room_twice_reports_the_second_as_not_closed():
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
    room_id = (await _recv_until(host, "create"))["room_id"]
    close = database_sync_to_async(repository.close_room_now)

    assert await close(room_id) is True
    assert await close(room_id) is False
    await host.disconnect()
