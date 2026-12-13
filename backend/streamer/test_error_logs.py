"""consumer が受け付けなかったメッセージのログ（``event`` 付き）。入力そのものは載せない。"""

import logging

import pytest
from channels.testing import WebsocketCommunicator

from . import consumers, repository
from .consumers import (
    CLOSE_INTERNAL_ERROR,
    CLOSE_POLICY_VIOLATION,
    AnimePartyConsumer,
    DmmPartyConsumer,
)
from .factories import CREATE_OPTION

pytestmark = pytest.mark.django_db(transaction=True)

LOGGER = "streamer.consumers"


@pytest.fixture(autouse=True)
def forget_pending_room_deletes():
    yield
    consumers._pending_room_deletes.clear()


async def _connect(
    consumer=AnimePartyConsumer, path: str = "/anime-store/party/"
) -> WebsocketCommunicator:
    communicator = WebsocketCommunicator(consumer.as_asgi(), path)
    connected, _ = await communicator.connect()
    assert connected
    return communicator


def _events(caplog, event: str) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == LOGGER and getattr(r, "event", None) == event
    ]


async def test_an_unknown_action_is_logged_and_the_connection_kept(caplog):
    client = await _connect()

    await client.send_json_to({"action": "teleport", "request_id": 1})

    reply = await client.receive_json_from()
    assert reply["errors"]
    assert reply["response_status"] == 405
    (rejected,) = _events(caplog, "action_rejected")
    assert rejected.levelno == logging.WARNING
    assert (rejected.service, rejected.action, rejected.status_code) == (
        "anime_store",
        "teleport",
        405,
    )
    # 切らない（続けて正しいメッセージを送れる）。
    await client.send_json_to({"action": "user_list", "request_id": 2})
    assert await client.receive_nothing()
    await client.disconnect()


async def test_a_message_without_action_is_logged_with_no_action(caplog):
    client = await _connect(DmmPartyConsumer, "/dmm-tv/party/")

    await client.send_json_to({"request_id": 1})

    assert (await client.receive_json_from())["errors"]
    (rejected,) = _events(caplog, "action_rejected")
    assert (rejected.service, rejected.action) == ("dmm_tv", None)
    await client.disconnect()


async def test_a_long_action_name_is_truncated_in_the_log(caplog):
    client = await _connect()
    action = "x" * 1000

    await client.send_json_to({"action": action, "request_id": 1})

    await client.receive_json_from()
    (rejected,) = _events(caplog, "action_rejected")
    assert rejected.action == action[: consumers.MAX_LOGGED_ACTION_LENGTH]
    assert action not in rejected.getMessage()
    await client.disconnect()


async def test_a_malformed_frame_is_logged_without_its_content(caplog):
    client = await _connect()

    await client.send_to(text_data="secret-but-not-json")

    assert await client.receive_output() == {
        "type": "websocket.close",
        "code": CLOSE_POLICY_VIOLATION,
    }
    (malformed,) = _events(caplog, "malformed_frame")
    assert (malformed.service, malformed.kind, malformed.length) == (
        "anime_store",
        "text",
        len("secret-but-not-json"),
    )
    assert "secret" not in caplog.text


async def test_an_invalid_message_is_logged_without_the_input(caplog):
    client = await _connect()

    await client.send_json_to(
        {"action": "create", "user_name": {"secret": "name"}, "request_id": 1}
    )

    assert await client.receive_output() == {
        "type": "websocket.close",
        "code": CLOSE_POLICY_VIOLATION,
    }
    (invalid,) = _events(caplog, "invalid_message")
    assert invalid.levelno == logging.WARNING
    assert (invalid.service, invalid.action) == ("anime_store", "create")
    assert "secret" not in caplog.text


async def test_an_unhandled_error_is_logged_with_its_traceback(monkeypatch, caplog):
    async def boom(*args, **kwargs):
        raise RuntimeError("database is gone")

    monkeypatch.setattr(repository, "create_room", boom)
    client = await _connect()

    await client.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )

    assert await client.receive_output() == {
        "type": "websocket.close",
        "code": CLOSE_INTERNAL_ERROR,
    }
    (failed,) = _events(caplog, "action_failed")
    assert failed.levelno == logging.ERROR
    assert (failed.service, failed.action) == ("anime_store", "create")
    assert "database is gone" in failed.exc_text
