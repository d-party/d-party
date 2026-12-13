"""接続 · ルームの数の上限（WebSocket を張り続ける · 埋める · 作り続けるだけで、全員のルームを止めさせない）。

- worker ごとの接続の数（``MAX_CONNECTIONS_PER_WORKER``）。超えた接続は受け付けない。
- ルームにいない接続（入室しない · ルームが閉じた後も開いたまま）は ``IDLE_TIMEOUT_SECONDS`` で閉じる。
- 1 つのルームの人数（``MAX_ROOM_MEMBERS``。離席中の人も数える）。満員なら ``failed_join``。
- 接続元（``CF-Connecting-IP``。IPv6 は /56）ごとのルームを作る回数（``ROOM_CREATION_LIMIT``）。

action ごとの流量の上限は ``test_throttle.py``、閉じたルームから外れる接続は ``test_consumer_actions.py`` の
``TestDeleteRoom``。
"""

import asyncio
import contextlib
import gc
import logging

import pytest
from channels.db import database_sync_to_async

from . import consumers, presence
from .consumers import CLOSE_NORMAL, CLOSE_POLICY_VIOLATION
from .models import Room
from .testing import (
    CONSUMER_LOGGER,
    SERVER_RESTART,
    communicator_for,
    connect,
    create,
    disconnect,
    events,
    join,
    log_fields,
    received_before_a_reaction,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
)

pytestmark = pytest.mark.django_db(transaction=True)

FAILED_JOIN = {"action": "server_message", "message_type": "failed_join"}


@pytest.fixture(autouse=True)
def capture_info(caplog):
    caplog.set_level(logging.INFO, logger=CONSUMER_LOGGER)


@database_sync_to_async
def _room_count() -> int:
    return Room.objects.count()


async def _closed_with(communicator) -> int:
    """サーバーが接続を閉じるまで待ち、その close code を返す。"""
    output = await communicator.receive_output(timeout=2)
    assert output["type"] == "websocket.close"
    return output.get("code", CLOSE_NORMAL)


class TestConnectionsPerWorker:
    """1 つの worker が受け付ける接続の数に上限があり、閉じた接続の分は空く。"""

    @pytest.fixture(autouse=True)
    def two_connections(self, monkeypatch):
        monkeypatch.setattr(consumers, "MAX_CONNECTIONS_PER_WORKER", 2)

    async def test_a_connection_over_the_limit_is_refused_until_one_closes(
        self, caplog
    ):
        """上限を超えた接続は受け付けず（ハンドシェイクで断る）、1 つ閉じればまた受け付ける。"""
        first, second = await connect(), await connect()
        refused = communicator_for()

        connected, _ = await refused.connect()

        assert not connected
        await disconnect(refused, first)
        third = await connect()
        (record,) = events(caplog, "connection_refused")
        assert record.levelname == "WARNING"
        assert log_fields(record) == {"service": "anime_store", "limit": 2}
        await disconnect(second, third)

    async def test_a_connection_that_ended_without_disconnect_frees_its_place(self):
        """``disconnect`` を通らずに終わった接続（相手が切れた直後の送信で例外になった、など）も、
        片付けば数えない（数え続けると漏れが溜まり、いずれ全員を断る）。"""
        kept = await connect()
        crashed = await connect()
        await create(crashed)

        # 切断の後始末をさせずに、接続のアプリだけを止める。
        crashed.future.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await crashed.future
        gc.collect()

        third = await connect()
        await disconnect(kept, third)

    async def test_refusals_are_logged_once_in_a_while(self, caplog):
        """断るたびには記録しない（張り続けられても、ログをあふれさせない）。"""
        kept = [await connect(), await connect()]
        for _ in range(3):
            refused = communicator_for()
            assert not (await refused.connect())[0]
            await disconnect(refused)

        assert len(events(caplog, "connection_refused")) == 1
        await disconnect(*kept)


class TestIdleConnections:
    """ルームにいない接続は、しばらくしたら閉じる。ルームにいる接続は閉じない。"""

    @pytest.fixture(autouse=True)
    def short_timeout(self, monkeypatch):
        monkeypatch.setattr(consumers, "IDLE_TIMEOUT_SECONDS", 0.05)

    async def test_a_connection_that_never_enters_a_room_is_closed(self, caplog):
        """create · join · spectate を送らない接続は閉じる（入室しないまま接続の枠を埋めさせない）。"""
        communicator = await connect()

        assert await _closed_with(communicator) == CLOSE_NORMAL
        (record,) = events(caplog, "idle_connection_closed")
        assert log_fields(record) == {"service": "anime_store"}
        await disconnect(communicator)

    async def test_a_connection_already_closing_is_left_alone(self, caplog):
        """自分で閉じ始めた接続（壊れたフレームで 1008）には、時間がたっても閉じ直さない · 記録しない。"""
        communicator = await connect()
        await communicator.send_to(text_data="not json")
        assert await _closed_with(communicator) == CLOSE_POLICY_VIOLATION

        await asyncio.sleep(consumers.IDLE_TIMEOUT_SECONDS * 4)

        assert await communicator.receive_nothing()
        assert events(caplog, "idle_connection_closed") == []
        await disconnect(communicator)

    async def test_a_connection_in_a_room_stays_open(self):
        """入室した接続（観覧も）は、時間がたっても閉じない。"""
        party = await room_with_guests()
        await asyncio.sleep(consumers.IDLE_TIMEOUT_SECONDS * 4)

        await round_trip(party.host)
        await round_trip(party.guests[0])
        await party.close()

    async def test_a_connection_left_in_a_closed_room_is_closed(self):
        """ルームが閉じた後も開いたままの接続は、しばらくして閉じる。"""
        party = await room_with_guests()
        guest = party.guests[0]
        await send_action(party.host, "delete_room")
        assert (await recv_until(guest, "server_message"))[
            "message_type"
        ] == "room_deleted"

        assert await _closed_with(guest) == CLOSE_NORMAL
        await party.close()


class TestRoomCapacity:
    """ルームに入れる人数に上限がある。離席中の人も数え、戻ってくる人は締め出さない。"""

    @pytest.fixture(autouse=True)
    def two_members(self, monkeypatch):
        monkeypatch.setattr(consumers, "MAX_ROOM_MEMBERS", 2)

    async def test_a_full_room_refuses_a_new_member(self, caplog):
        """満員のルームへの ``join`` には ``failed_join`` を返して接続を閉じる。在室者には何も配らない。"""
        party = await room_with_guests()
        newcomer = await connect()

        await send_action(newcomer, "join", room_id=party.room_id, user_name="late")

        assert await newcomer.receive_json_from() == FAILED_JOIN
        assert (await newcomer.receive_output())["type"] == "websocket.close"
        assert presence.count_members(party.room_id) == 2
        assert await received_before_a_reaction(party.guests[0], party.host) == []
        (record,) = events(caplog, "join_failed")
        assert log_fields(record) == {
            "service": "anime_store",
            "room_id": party.room_id,
            "reason": "full",
        }
        await disconnect(newcomer, *party.members)

    async def test_members_away_still_count_and_can_come_back(self):
        """離席中の人の席は空けない（戻ってくる）。戻る ``join``（``resume_token``）は満員でも通す。"""
        party = await room_with_guests()
        away = party.guests[0]
        await away.disconnect(code=SERVER_RESTART)
        newcomer = await connect()

        await send_action(newcomer, "join", room_id=party.room_id, user_name="late")

        assert await newcomer.receive_json_from() == FAILED_JOIN
        back = await connect()
        resumed = await join(
            back, party.room_id, resume_token=party.joined[0]["resume_token"]
        )
        assert resumed["user"] == party.joined[0]["user"]
        await disconnect(newcomer, party.host, back)

    async def test_a_seat_freed_by_leaving_can_be_taken(self):
        """退室した人の席には、次の人が入れる。"""
        party = await room_with_guests()
        await party.guests[0].disconnect()
        await recv_until(party.host, "user_list")
        newcomer = await connect()

        joined = await join(newcomer, party.room_id, user_name="late")

        assert joined["user"]["user_name"] == "late"
        assert presence.count_members(party.room_id) == 2
        await disconnect(party.host, newcomer)


class TestRoomCreationLimit:
    """接続元ごとに、ルームを作れる回数に上限がある（閉じたルームの行で DB を埋めさせない）。"""

    @pytest.fixture(autouse=True)
    def two_rooms(self, monkeypatch):
        monkeypatch.setattr(consumers, "ROOM_CREATION_LIMIT", 2)

    @pytest.mark.parametrize(
        "addresses",
        [
            pytest.param(["203.0.113.7"] * 3, id="ipv4"),
            # 同じ /56 の中のアドレスは、1 つの接続元として数える（回して上限を逃れさせない）。
            pytest.param(
                ["2001:db8:1:100::1", "2001:db8:1:1ff::2", "2001:db8:1:1a0:5::9"],
                id="ipv6_same_56",
            ),
        ],
    )
    async def test_creating_over_the_limit_closes_the_connection(
        self, addresses, caplog
    ):
        """上限を超えた ``create`` はルームを作らず、1008 で閉じる（拡張機能は入り直さない）。"""
        hosts = []
        for address in addresses[:2]:
            host = await connect(client_ip=address)
            await create(host)
            hosts.append(host)
        refused = await connect(client_ip=addresses[2])

        await send_action(refused, "create", user_name="third", part_id="3")

        assert await _closed_with(refused) == CLOSE_POLICY_VIOLATION
        assert await _room_count() == 2
        (record,) = events(caplog, "create_limited")
        assert record.levelname == "WARNING"
        # 接続元（IP）はログに出さない。
        assert log_fields(record) == {"service": "anime_store"}
        await disconnect(refused, *hosts)

    @pytest.mark.parametrize(
        "other",
        [
            pytest.param("198.51.100.1", id="another_ipv4"),
            pytest.param("2001:db8:1:200::1", id="another_ipv6_56"),
            pytest.param(None, id="no_header"),
        ],
    )
    async def test_other_clients_are_not_counted_together(self, other):
        """ほかの接続元は別に数え、``CF-Connecting-IP`` の無い接続（クラスタ内 · dev）は数えない。"""
        hosts = []
        for _ in range(2):
            host = await connect(client_ip="2001:db8:1:100::1")
            await create(host)
            hosts.append(host)
        for _ in range(3 if other is None else 2):
            host = await connect(client_ip=other)
            await create(host)
            hosts.append(host)

        assert await _room_count() == len(hosts)
        await disconnect(*hosts)
