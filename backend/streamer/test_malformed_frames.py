"""action のメッセージとして読めないフレームと、受け付けない action の扱い。

壊れたフレーム（JSON として読めない · オブジェクトでない · バイナリ · 大きすぎる）は振り分け
（``receive_json``）より前で落ちるので、``BasePartyConsumer.receive`` が退室の後始末をしてから 1008 で
閉じる。受け止めないと ``disconnect`` が呼ばれず、在室者が Redis に残る（幽霊の参加者）。未知の action と
action の無いメッセージは、エラーを返すだけで切らない。

受け付けなかったメッセージのログ · 検証エラーと想定外の例外の後始末は ``test_error_logs.py``、文字列の
長さの上限は ``test_input_limits.py`` が受け持つ。
"""

import logging
import uuid
from types import SimpleNamespace
from unittest.mock import ANY

import pytest
from channels.layers import get_channel_layer

from . import consumers, presence
from .consumers import (
    CLOSE_POLICY_VIOLATION,
    MAX_FRAME_LENGTH,
    AnimePartyConsumer,
)
from .factories import is_in_any_room
from .format import RoomSend, ServerMessage
from .testing import (
    EACH_SERVICE,
    connect,
    create,
    drain,
    events,
    is_alive,
    received_before_a_reaction,
    recv_all,
    room_with_guests,
    round_trip,
    send_action,
    spectate,
)

pytestmark = pytest.mark.django_db(transaction=True)

CLOSED_BY_POLICY = {"type": "websocket.close", "code": CLOSE_POLICY_VIOLATION}


def _padded(length: int) -> str:
    """``length`` 文字ちょうどの、正しい ``user_list`` のフレーム。"""
    head, tail = '{"action": "user_list", "pad": "', '"}'
    return head + "a" * (length - len(head) - len(tail)) + tail


# ASGI の ``websocket.receive`` の中身。空のテキストは ``send_to`` で送れないので、どれも生の ASGI で送る。
MALFORMED_FRAMES = {
    "empty": {"text": ""},
    "not_json": {"text": "not json"},
    "array": {"text": "[1, 2]"},
    "string": {"text": '"join"'},
    "number": {"text": "1"},
    # Python の json は 4300 桁を超える整数を ValueError にする。
    "huge_integer": {"text": "1" * 5000},
    "unterminated_nesting": {"text": "[" * 50_000},
    # 上限いっぱいの閉じない入れ子。スタックの大きさによって、json は ValueError か RecursionError を出す。
    "too_deep_nesting": {"text": "[" * MAX_FRAME_LENGTH},
    "one_over_the_limit": {"text": _padded(MAX_FRAME_LENGTH + 1)},
    # ハンドラへ ``**content`` で展開すると、引数の束縛で TypeError になる。
    "self_key": {"text": '{"action": "user_list", "self": 1}'},
    # ``available_actions`` の検索で TypeError（unhashable）になる。
    "object_action": {"text": '{"action": {"a": 1}}'},
    # action の無いメッセージ（405 を返して切らない）とは別に、文字列でない action は壊れたものとして扱う。
    "null_action": {"text": '{"action": null}'},
    "binary": {"bytes": b"\x00\x01"},
}


class TestFrameContent:
    """フレームを action のメッセージとして読む（``consumers._frame_content``）。"""

    def test_a_recursion_error_from_json_is_an_unreadable_frame(self, monkeypatch):
        """json の ``RecursionError`` も読めないフレームにする。

        スタックの小さい環境では、上限の内の閉じない深い入れ子で起きる（起きるかは環境による）ので、
        ここでは json に出させて確かめる。
        """

        def overflow(text):
            raise RecursionError("Stack overflow while decoding a JSON array")

        monkeypatch.setattr(consumers, "json", SimpleNamespace(loads=overflow))

        assert consumers._frame_content('{"action": "user_list"}') is None


class TestMalformedFrames:
    """読めないフレームを送った接続は、退室の後始末をしてから 1008 で閉じる。

    1008 は自分から去ったのと同じく即退室で、離席にはしない（戻ってきても同じフレームを送るだけ）。
    """

    @pytest.mark.parametrize(
        "frame", MALFORMED_FRAMES.values(), ids=MALFORMED_FRAMES.keys()
    )
    async def test_the_sender_leaves_at_once(self, frame):
        """送ったゲストはすぐ退室し、ほかの人へ ``leave`` と一覧が届く。ルームは続く。"""
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]

        await party.guests[0].send_input({"type": "websocket.receive", **frame})

        assert await party.guests[0].receive_output() == CLOSED_BY_POLICY
        left, listed = await recv_all(party.host, "leave", "user_list")
        assert left["user"]["user_id"] == guest_id
        assert [user["user_name"] for user in listed["user_list"]] == ["host"]
        assert not is_in_any_room(guest_id)
        assert await is_alive(party.room_id)
        await party.host.disconnect()

    @EACH_SERVICE
    async def test_the_host_sending_one_hands_over_the_host_role(self, consumer):
        """ホストが送ったら、残った人へホストを渡す（ホスト不在のルームを残さない）。"""
        party = await room_with_guests(consumer=consumer)
        guest = party.guests[0]

        await party.host.send_to(text_data="not json")

        assert await party.host.receive_output() == CLOSED_BY_POLICY
        changed, left, listed = await recv_all(
            guest, "server_message", "leave", "user_list"
        )
        assert changed["message_type"] == "host_change"
        assert left["user"]["user_id"] == party.created["user"]["user_id"]
        assert [(u["user_name"], u["is_host"]) for u in listed["user_list"]] == [
            ("guest", True)
        ]
        await guest.disconnect()

    async def test_a_connection_not_in_a_room_is_just_closed(self):
        """入室前の接続も同じく 1008 で閉じる（後始末するものが無くても落ちない）。"""
        communicator = await connect()

        await communicator.send_to(text_data="not json")

        assert await communicator.receive_output() == CLOSED_BY_POLICY

    async def test_a_spectator_is_closed_without_touching_the_room(self):
        """観覧の接続は在室者ではないので、閉じてもルームの人数 · 一覧は変わらず、何も配らない。

        後始末は観覧の接続として終える（在室者の後始末へ進むと、在室者が無いので例外で落ちる）。
        """
        host = await connect()
        created = await create(host)
        viewer = await connect()
        await spectate(viewer, created["room_id"])

        await viewer.send_to(text_data="not json")

        assert await viewer.receive_output() == CLOSED_BY_POLICY
        # consumer が例外で落ちていれば、ここでその例外が出る。
        await viewer.disconnect()
        assert await drain(host) == []
        assert [m["user_name"] for m in presence.list_members(created["room_id"])] == [
            "host"
        ]
        await host.disconnect()


class TestFrameLength:
    """上限（``MAX_FRAME_LENGTH`` 文字）の内側のフレームは、ふつうのメッセージとして読む。

    1 文字超えたものは ``TestMalformedFrames`` の ``one_over_the_limit``。
    """

    @pytest.mark.parametrize(
        "text",
        [
            _padded(MAX_FRAME_LENGTH),
            '{"action": "user_list", "pad": ' + "[" * 30_000 + "]" * 30_000 + "}",
        ],
        ids=["at_the_limit", "deep_nesting"],
    )
    async def test_a_frame_within_the_limit_is_handled(self, text):
        """上限ちょうどの長さ · 深い入れ子でも、上限の内側なら答える。"""
        party = await room_with_guests()
        assert len(text) <= MAX_FRAME_LENGTH

        await party.guests[0].send_to(text_data=text)

        assert (await party.guests[0].receive_json_from())["action"] == "user_list"
        await party.close()


class TestNonFiniteNumbers:
    """JSON に無い数（NaN · Infinity）は、受け付けずに検証エラーとして閉じる。

    Python の json は読めてしまうが、送り直すと JSON にならず、受け手の ``JSON.parse`` がフレームごと捨てる。
    """

    @pytest.mark.parametrize("time", ["NaN", "Infinity", "-Infinity", "1e999"])
    async def test_is_rejected_instead_of_relayed(self, time):
        """``option.time`` が有限でない操作は配らず、送った人を退室させる。"""
        party = await room_with_guests()
        option = '{"time": %s, "src": null, "paused": false, "rate": 1, "part_id": "1"}'

        await party.guests[0].send_to(
            text_data='{"action": "video_operation", "operation": "seeked", '
            f'"option": {option % time}, "request_id": 2}}'
        )

        assert await party.guests[0].receive_output() == CLOSED_BY_POLICY
        # ゲストからホストへ届くものは送った順に並ぶ。最初が退室の知らせなら、操作は配られていない。
        assert (await party.host.receive_json_from())["action"] == "leave"
        assert not is_in_any_room(party.joined[0]["user"]["user_id"])
        await party.host.disconnect()


class TestFramesAfterTheClose:
    """閉じた後も、同じ読み込みで届いていたフレームは処理されうる。それで二重に閉じたり記録したりしない。"""

    async def test_are_ignored(self, caplog):
        """閉じた後のフレームは、壊れていても正しくても捨てる。"""
        party = await room_with_guests()
        guest = party.guests[0]

        await guest.send_to(text_data="not json")
        await guest.send_to(text_data="still not json")
        await send_action(guest, "user_list")

        assert await guest.receive_output() == CLOSED_BY_POLICY
        # フレームは届いた順に処理されるので、切断が処理し終えたら、その前のフレームも処理し終えている。
        await guest.disconnect()
        assert await guest.receive_nothing()
        assert len(events(caplog, "malformed_frame")) == 1
        await party.host.disconnect()


class TestUnknownActions:
    """``@action()`` の付いていない名前と action の無いメッセージには 405 を返し、切らない。

    応答の形 ``{"errors", "data", "action", "response_status", "request_id"}`` は、以前使っていた
    djangochannelsrestframework のものを引き継いでいる。
    """

    @pytest.mark.parametrize(
        "fields",
        [{"action": "teleport"}, {}],
        ids=["unknown_action", "missing_action"],
    )
    async def test_get_an_error_reply_and_keep_the_connection(self, fields):
        """エラーを本人へ返すだけで、退室させず、ほかの人へは何も配らない。"""
        party = await room_with_guests()
        guest = party.guests[0]

        await guest.send_json_to({**fields, "request_id": 7})

        assert await guest.receive_json_from() == {
            "errors": [ANY],
            "data": None,
            "action": fields.get("action"),
            "response_status": 405,
            "request_id": 7,
        }
        # 続けて送ったメッセージにも答える（接続は生きている）。
        await round_trip(guest)
        assert is_in_any_room(party.joined[0]["user"]["user_id"])
        assert await received_before_a_reaction(guest, party.host) == []
        await party.close()

    async def test_methods_that_are_not_actions_cannot_be_called(self):
        """consumer のほかのメソッド（配信の受け口 · 切断の処理など）は、名前を送っても呼べない。"""
        party = await room_with_guests()
        guest = party.guests[0]

        for name in ("room_send", "host_send", "superseded", "disconnect", "_leave"):
            await send_action(guest, name, response={"action": "room_deleted"})

            reply = await guest.receive_json_from()
            assert (reply["action"], reply["response_status"]) == (name, 405), name
        await round_trip(guest)
        assert is_in_any_room(party.joined[0]["user"]["user_id"])
        assert await received_before_a_reaction(guest, party.host) == []
        await party.close()


class TestChannelEnvelopes:
    """channel layer から届く配信（封筒の ``type`` がハンドラ名）の受け止め方。"""

    async def test_an_envelope_without_a_handler_is_dropped_and_logged_once(
        self, caplog
    ):
        """受け口の無い型は、接続を落とさずに捨て、型ごとに 1 回だけ記録する。

        デプロイの途中は新旧の Pod が同じグループにいて、片方の版にしか無い型（消した型 · 足した型）が届く。
        Channels の既定では、後始末（``disconnect``）なしに接続が落ちる。
        """
        caplog.set_level(logging.WARNING, logger="streamer.consumers")
        host = await connect()
        created = await create(host)
        layer = get_channel_layer()
        dropped = {"response": {"action": "user_add"}, "sender_channel_name": ""}

        for envelope in ("user_send", "user_send", "x" * 65):
            await layer.group_send(created["room_id"], {"type": envelope, **dropped})
        # 受け口のある型。グループの配信は届いた順に処理されるので、これが届けば前の 3 つも処理し終えている。
        sentinel = RoomSend(
            response=ServerMessage(message_type="host_change"), sender_channel_name=""
        )
        await layer.group_send(created["room_id"], sentinel.model_dump(mode="json"))

        assert await host.receive_json_from() == {
            "action": "server_message",
            "message_type": "host_change",
        }
        assert [r.envelope for r in events(caplog, "unknown_envelope")] == [
            "user_send",
            "x" * consumers.MAX_LOGGED_ACTION_LENGTH,
        ]
        await host.disconnect()

    @pytest.mark.parametrize(
        "handler", ["room_send", "setting_send", "group_send", "host_send"]
    )
    async def test_nothing_is_sent_after_the_close(self, handler, monkeypatch):
        """閉じた後に届いた配信は送らない（ASGI サーバは close の後の send を例外にする）。

        閉じた後にだけ届く状況は WebSocket 越しには作れないので、consumer を直に呼ぶ。ほかの条件では
        送る状態（送り主は別 · この接続がホスト）にしておき、止めているのが閉じたことだけだと確かめる。
        """
        consumer, sent = _consumer_in_a_room(monkeypatch)

        await getattr(consumer, handler)(_ROOM_MESSAGE)
        assert len(sent) == 1, "閉じる前は送る（前提の確認）"

        consumer._closing = True
        await getattr(consumer, handler)(_ROOM_MESSAGE)
        assert len(sent) == 1

    @pytest.mark.parametrize("handler", ["room_send", "setting_send", "group_send"])
    async def test_nothing_is_sent_outside_a_room(self, handler, monkeypatch):
        """ルームから外れた接続（``_detach`` · 退室の後始末の後）へ、外れる前に積まれていた配信は送らない。"""
        consumer, sent = _consumer_in_a_room(monkeypatch)

        await getattr(consumer, handler)(_ROOM_MESSAGE)
        assert len(sent) == 1, "ルームにいる間は送る（前提の確認）"

        consumer._room = None
        await getattr(consumer, handler)(_ROOM_MESSAGE)
        assert len(sent) == 1


# ほかの条件では送る配信（送り主は別の接続 · 設定は観覧へも渡さないが、在室者には送る）。
_ROOM_MESSAGE = {
    "response": {"action": "room_setting"},
    "sender_channel_name": "other",
}


def _consumer_in_a_room(monkeypatch) -> tuple[AnimePartyConsumer, list]:
    """WebSocket を張らずに、ルームにいる在室者（ホスト）の状態にした consumer と、送った内容の記録。

    閉じた後 · ルームから外れた後にだけ届く状況は WebSocket 越しには作れないので、consumer を直に呼ぶ。
    """
    consumer = AnimePartyConsumer()
    consumer.channel_name = "self"
    consumer._room = SimpleNamespace(room_id=uuid.uuid4())
    consumer._user = SimpleNamespace(user_id=uuid.uuid4(), is_host=True)
    sent: list = []

    async def record(self, content, close=False):
        sent.append(content)

    async def refresh(*args, **kwargs):
        return None

    monkeypatch.setattr(AnimePartyConsumer, "send_json", record)
    monkeypatch.setattr(consumers.repository, "refresh", refresh)
    return consumer, sent
