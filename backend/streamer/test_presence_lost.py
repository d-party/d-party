"""在室情報（Redis）が消えたルームの扱い。

Redis は永続化していないので、再起動するとルームの在室情報は消える。そのルームではもう同期できないので、
気付いた接続 · 入室しようとした接続が通常どおり閉じ（論理削除）、残っている接続へ ``room_deleted`` を送る。
``room_closed`` の ``reason`` は ``presence_lost``（WARNING）。作り直しはしない。

管理コマンド（``close_expired_rooms``）が閉じる分は ``test_close_expired_rooms.py``、入室の途中で消えた
場合は ``test_reconnect.py`` が受け持つ。
"""

import logging

import pytest
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer

from . import consumers, presence, repository
from .factories import anyone_in_any_room, stored_room
from .format import HostSend, ServerMessage
from .models import ANIME_STORE
from .testing import (
    EACH_SERVICE,
    connect,
    create,
    disconnect,
    events,
    is_alive,
    received_before_a_rejection,
    recv_until,
    room_with_guests,
    send_action,
)

pytestmark = pytest.mark.django_db(transaction=True)

ROOM_DELETED = {"action": "server_message", "message_type": "room_deleted"}
PLAYING = {"time": 12.5, "src": "blob:x", "paused": False, "rate": 1, "part_id": "1"}


@pytest.fixture(autouse=True)
def capture_info(caplog):
    """閉じたことの記録（WARNING）と、入室の節目（INFO）を捕まえる。"""
    caplog.set_level(logging.INFO, logger="streamer.consumers")


def _closed(caplog) -> list[tuple[str, str, str, str]]:
    """記録された ``room_closed`` の ``(service, room_id, reason, level)``。"""
    return [
        (r.service, r.room_id, r.reason, r.levelname)
        for r in events(caplog, "room_closed")
    ]


def _lost(room_id: str, service: str = "anime_store") -> tuple[str, str, str, str]:
    """在室情報が消えたので閉じた、という ``_closed`` の 1 件。"""
    return (service, room_id, "presence_lost", "WARNING")


class TestNoticedByAConnection:
    """入室している接続が在室情報の消えたことに気付いたら、ルームを閉じて全員へ知らせる。

    気付いた接続のうち、実際に閉じた 1 つだけが知らせ、記録する。
    """

    async def test_an_action_in_a_lost_room_ends_it_for_everyone(self, caplog):
        """再生操作で気付いたら、通常どおり閉じて（リアクションも集計へ足す）全員へ 1 回だけ知らせる。"""
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]
        await send_action(guest, "reaction", reaction_type="smile")
        await recv_until(host, "reaction")
        # 在室情報だけが消える（数えていたリアクションは残る）ことは実際には無いが、残っていれば足す。
        presence._client().delete(*presence._keys(party.room_id))

        await send_action(guest, "video_operation", operation="play", option=PLAYING)

        for communicator in (host, guest):
            assert await communicator.receive_json_from() == ROOM_DELETED
        assert not await is_alive(party.room_id)
        count = await database_sync_to_async(
            lambda: ANIME_STORE.reaction_stats.get(reaction_type="S").count
        )()
        assert count == 1
        assert _closed(caplog) == [_lost(party.room_id)]

        # 知らせを受けた接続はルームから外れる。続けて操作してもルームへは届かず、閉じるのも知らせるのも
        # 1 回だけ。
        await send_action(host, "video_operation", operation="play", option=PLAYING)
        assert await received_before_a_rejection(host) == []
        assert await received_before_a_rejection(guest) == []
        assert _closed(caplog) == [_lost(party.room_id)]
        # 作り直さない。
        assert not presence.room_exists(party.room_id)
        await party.close()

    async def test_a_message_for_the_host_in_a_lost_room_ends_it_once(self, caplog):
        """ホスト宛ての配信を受けた接続も気付く。全員が同時に気付いても、閉じて知らせるのは 1 回。"""
        party = await room_with_guests()
        presence.close_room(party.room_id)

        # ホスト宛ての配信（委譲の知らせなど）。受けた接続は、ホストかどうかを Redis で確かめて気付く。
        message = HostSend(
            response=ServerMessage(message_type="host_change"), sender_channel_name=""
        )
        await get_channel_layer().group_send(
            party.room_id, message.model_dump(mode="json")
        )

        for communicator in party.members:
            assert await communicator.receive_json_from() == ROOM_DELETED
        for communicator in party.members:
            assert await received_before_a_rejection(communicator) == []
        assert not await is_alive(party.room_id)
        assert _closed(caplog) == [_lost(party.room_id)]
        await party.close()

    @EACH_SERVICE
    async def test_leaving_a_lost_room_ends_it(self, consumer, caplog):
        """抜けた接続が気付いたら、閉じて残った人へ知らせる（最初に届くのは退室ではなく ``room_deleted``）。"""
        party = await room_with_guests(consumer=consumer)
        presence.close_room(party.room_id)

        await party.guests[0].disconnect()

        assert await party.host.receive_json_from() == ROOM_DELETED
        assert not await is_alive(party.room_id)
        assert _closed(caplog) == [_lost(party.room_id, consumer.service.key)]
        await party.host.disconnect()

    async def test_the_last_one_leaving_a_lost_room_ends_it_at_once(self, caplog):
        """最後の 1 人が抜けて気付いたら、空になったルームの猶予を待たずに閉じる。"""
        host = await connect()
        created = await create(host)
        presence.close_room(created["room_id"])

        await host.disconnect()

        assert not await is_alive(created["room_id"])
        assert _closed(caplog) == [_lost(created["room_id"])]


class TestNoticedOnEntering:
    """在室情報の消えたルームへは入れない。入ろうとした接続がルームを閉じ、まだつながっている人へ知らせる。"""

    @pytest.mark.parametrize("action", ["join", "spectate"], ids=["join", "spectate"])
    async def test_entering_a_lost_room_fails_and_ends_it(self, action, caplog):
        """入ろうとした人には入れなかったことを返し、残っている人へ ``room_deleted`` を送る。作り直さない。"""
        party = await room_with_guests()
        presence.close_room(party.room_id)
        visitor = await connect()

        await send_action(
            visitor, action, request_id=1, room_id=party.room_id, user_name="a"
        )

        reply = await visitor.receive_json_from()
        assert reply == {"action": "server_message", "message_type": f"failed_{action}"}
        for communicator in party.members:
            assert await communicator.receive_json_from() == ROOM_DELETED
        assert not await is_alive(party.room_id)
        assert _closed(caplog) == [_lost(party.room_id)]
        assert not presence.room_exists(party.room_id)
        assert not anyone_in_any_room()
        await visitor.disconnect()
        await party.close()

    @pytest.mark.parametrize("action", ["join", "spectate"], ids=["join", "spectate"])
    async def test_entering_a_lost_room_waiting_for_deletion_ends_it(
        self, action, caplog
    ):
        """全員が抜けて削除の猶予を待っているルームでも、入ろうとした人には断って閉じ、削除の予約を取り消す。

        全員がリロードで抜けた間に Redis が再起動し、共有リンクで入り直す場面。
        """
        host = await connect()
        room_id = (await create(host))["room_id"]
        await host.disconnect()
        assert room_id in consumers._pending_room_deletes
        presence.close_room(room_id)
        visitor = await connect()

        await send_action(visitor, action, request_id=1, room_id=room_id, user_name="a")

        reply = await visitor.receive_json_from()
        assert reply == {"action": "server_message", "message_type": f"failed_{action}"}
        assert not await is_alive(room_id)
        assert _closed(caplog) == [_lost(room_id)]
        assert room_id not in consumers._pending_room_deletes
        await visitor.disconnect()


class TestMissedNotice:
    """閉じたことの知らせ（``room_deleted``）を取りこぼした接続（入室と閉じるのが行き違った · 配るのに失敗した）は、
    閉じていることに気付いたら、自分にだけ知らせを返してルームから外れる。閉じ直しはしない。
    """

    async def test_a_member_is_told_on_its_next_action(self, caplog):
        """操作でルームが無いと気付いた在室者へ ``room_deleted`` を返し、ルームから外す（以後の操作は届かない）。"""
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]
        # 知らせを配らずに閉じる（知らせを受けなかったのと同じ）。
        await database_sync_to_async(repository.close_room_now)(party.room_id)

        await send_action(guest, "video_operation", operation="play", option=PLAYING)

        assert await guest.receive_json_from() == ROOM_DELETED
        # 外れているので、もう一度操作しても何も起きない（知らせを繰り返さない）。
        await send_action(guest, "video_operation", operation="play", option=PLAYING)
        assert await received_before_a_rejection(guest) == []
        # 気付いた接続にだけ返す（ほかの接続は、それぞれ気付いたときに受け取る）。閉じ直さない。
        assert await received_before_a_rejection(host) == []
        assert _closed(caplog) == []
        await party.close()

    async def test_a_spectator_entering_as_the_room_closes_is_told(self, monkeypatch):
        """探したときは続いていたのに、結び付いたときには閉じていた観覧へ、``room_deleted`` を返して外す
        （観覧の応答は返さない。タイマー画面は「終了」を出す）。"""
        party = await room_with_guests()
        found = await stored_room(party.room_id)
        await database_sync_to_async(repository.close_room_now)(party.room_id)

        async def found_before_it_closed(service, room_id):
            return found

        monkeypatch.setattr(repository, "get_alive_room", found_before_it_closed)
        spectator = await connect()

        await send_action(spectator, "spectate", room_id=party.room_id)

        assert await spectator.receive_json_from() == ROOM_DELETED
        assert await received_before_a_rejection(spectator) == []
        await disconnect(spectator, *party.members)
