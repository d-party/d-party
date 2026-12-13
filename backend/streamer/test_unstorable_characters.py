"""保存できない文字（組の無いサロゲート · NUL）を含むフレームと、入室の途中で失敗したときの後始末。

組の無いサロゲート（JSON の ``"\\ud800"``）は UTF-8 にできず、PostgreSQL（psycopg）· 在室情報の Redis · 本番の
channel layer（channels_redis の msgpack）· ログ（stdout）のどこにも書けない。NUL（``"\\u0000"``）は PostgreSQL の
text · jsonb に書けない。フレームを読んだ直後（``consumers._frame_content``）に U+FFFD へ置き換え、接続は切らない。

入室の途中（在室情報への書き込み）で失敗しても、在室者 0 人のルームや、誰も片付けない在室者を残さない。
常設ルームへの読み込みの分は ``test_fixed_rooms.py``。
"""

import asyncio
import json
import threading

import pytest
import redis
from channels.db import database_sync_to_async
from channels.layers import InMemoryChannelLayer
from channels_redis.serializers import registry

from . import consumers, presence, repository
from .consumers import MAX_FRAME_LENGTH
from .factories import CREATE_OPTION
from .format import REPLACEMENT_CHARACTER, replace_unstorable_characters
from .models import Room, RoomEntryStat
from .testing import (
    EACH_SERVICE,
    connect,
    create,
    events,
    is_alive,
    join,
    log_line,
    received_before_a_notification,
    received_before_a_reaction,
    recv_until,
    room_with_guests,
    send_action,
)

pytestmark = pytest.mark.django_db(transaction=True)

LONE = "\ud800"
NUL = "\x00"
R = REPLACEMENT_CHARACTER
# 組の無いサロゲート 2 つ（離れているので json.loads は組にしない）と NUL。どれも置き換わる。
TEXT = f"a{LONE}b\udfffc{NUL}d"
REPLACED = f"a{R}b{R}c{R}d"
SEEK = {**CREATE_OPTION, "time": 50.0}
CLOSE_INTERNAL_ERROR = {"type": "websocket.close", "code": 1011}
# フレームの上限いっぱいに近い入れ子の深さ。
DEEP = (MAX_FRAME_LENGTH - 128) // 2


@pytest.fixture
def msgpack_layer(monkeypatch):
    """channel layer へ渡す前に、本番（channels_redis）と同じ msgpack の直列化を通す。

    テストの ``InMemoryChannelLayer`` は直列化しないので、UTF-8 にできない配信もそのまま届いてしまう。
    """
    serializer = registry.get_serializer("msgpack")
    for name in ("send", "group_send"):
        original = getattr(InMemoryChannelLayer, name)

        async def serialized(self, target, message, _original=original):
            serializer.serialize(message)
            await _original(self, target, message)

        monkeypatch.setattr(InMemoryChannelLayer, name, serialized)


def _fail(*args, **kwargs):
    """在室情報の Redis が応答しなかった（``presence.SOCKET_TIMEOUT_SECONDS``）。"""
    raise redis.TimeoutError


def _written_then_fail(monkeypatch):
    """在室者を書いた後で応答だけが切れる ``add_member``（MULTI/EXEC は実行された）。"""
    original = presence.add_member

    def add_member(member, conn=""):
        original(member, conn)
        raise redis.TimeoutError

    monkeypatch.setattr(presence, "add_member", add_member)


# 入室の書き込みが落ちる所。採番（meta の seq）の前 · 採番の後 · 在室者を書いた後（応答だけが切れた）。
ADD_MEMBER_FAILURES = {
    "before_numbering": lambda mp: mp.setattr(presence, "add_member", _fail),
    "after_numbering": lambda mp: mp.setattr(presence, "_profile", _fail),
    "after_writing": _written_then_fail,
}


class TestReplaceUnstorableCharacters:
    """``format.replace_unstorable_characters`` は、読んだ JSON のどこにある保存できない文字も U+FFFD に置き換える。"""

    @staticmethod
    def _replace(text: str) -> dict:
        content = json.loads(text)
        replaced = replace_unstorable_characters(content, text)
        assert replaced is content
        return content

    def test_values_and_keys_at_any_depth(self):
        """入れ子の値 · 配列の要素 · 入れ子のキーも、1 つの文字列にいくつあっても置き換える。"""
        text = json.dumps(
            {
                f"k{LONE}": TEXT,
                "option": {"src": f"x{NUL}y", f"s{LONE}": 1},
                "list": [LONE, [{f"k{NUL}": "\udc00\udc00"}], 1, None, True, 1.5],
            }
        )

        assert self._replace(text) == {
            f"k{R}": REPLACED,
            "option": {"src": f"x{R}y", f"s{R}": 1},
            "list": [R, [{f"k{R}": R + R}], 1, None, True, 1.5],
        }

    def test_pairs_and_other_text_stay(self):
        """組になったサロゲート（json.loads が 1 文字にまとめる）· 日本語 · バックスラッシュのエスケープは変えない。"""
        content = {"name": "\U0001f600 金曜", "raw": "\\ud800", "nul": "\\u0000"}

        assert self._replace(json.dumps(content)) == content

    @pytest.mark.parametrize(
        "escape",
        ["\\uD800", "\\uDFFF", "\\udc00", "\\ud9ab", "\\uDB00", "\\u0000"],
        ids=[
            "upper_high",
            "upper_low",
            "lower_low",
            "middle_high",
            "upper_last_high",
            "nul",
        ],
    )
    def test_each_escape_alone(self, escape):
        """エスケープが 1 つだけでも置き換える（大文字の 16 進 · 下位のサロゲート · NUL。元の文字列での絞り込みで漏らさない）。"""
        assert self._replace('{"name": "a' + escape + 'b"}') == {"name": f"a{R}b"}

    def test_raw_surrogates_in_the_text(self):
        """エスケープせずに入った生のサロゲートも置き換える。"""
        assert self._replace('{"name": "a' + LONE + 'b"}') == {"name": f"a{R}b"}

    def test_frames_without_the_source_are_not_walked(self):
        """元の文字列にエスケープも生の文字も無ければ、たどらずにそのまま返す（ほとんどのフレーム）。

        読んだ値だけに保存できない文字があるのは、読んだものではありえない形（判断は元の文字列で行う）。
        """
        content = {"name": LONE}

        assert replace_unstorable_characters(content, '{"name": "x"}') == {"name": LONE}

    def test_deep_nesting_does_not_recurse(self):
        """フレームの上限いっぱいの深い入れ子でも ``RecursionError`` にならない（再帰でたどらない）。"""
        text = '{"a": ' + "[" * DEEP + '"\\ud800"' + "]" * DEEP + "}"
        content = json.loads(text)

        recursed = False
        try:
            replace_unstorable_characters(content, text)
        except RecursionError:
            # except の中で落とすと、深い入れ子を持つ 1000 段のフレームを pytest が整形し続けて止まらない。
            recursed = True

        assert not recursed, "replace_unstorable_characters recursed"
        node = content["a"]
        for _ in range(DEEP - 1):
            node = node[0]
        assert node == [R]


class TestEntryWithUnstorable:
    """create / join の文字列に保存できない文字があっても入室でき、置き換えた値で載る（以前は 1011 で切れた）。"""

    @EACH_SERVICE
    @pytest.mark.parametrize("field", ["user_name", "user_icon", "title", "part_id"])
    async def test_create(self, consumer, field, caplog, msgpack_layer):
        """作った人がホストとして在室するルームになり、ルームの行 · 再生状態にも置き換えた値で入る。"""
        host = await connect(consumer)

        created = await create(host, **{field: TEXT})

        room = await database_sync_to_async(Room.objects.get)(
            room_id=created["room_id"]
        )
        state, _ = presence.read_playback(created["room_id"])
        assert state is not None
        stored = {
            "user_name": created["user"]["user_name"],
            "user_icon": created["user"]["user_icon"],
            "title": (room.title, state.title),
            "part_id": (room.part_id, state.part_id),
        }
        expected = REPLACED if field.startswith("user_") else (REPLACED, REPLACED)
        assert stored[field] == expected
        assert created["user"]["is_host"]
        assert presence.count_members(created["room_id"]) == 1
        assert events(caplog, "action_failed") == []
        await host.disconnect()

    @EACH_SERVICE
    @pytest.mark.parametrize("field", ["user_name", "user_icon"])
    async def test_join(self, consumer, field, caplog, msgpack_layer):
        """先にいた人へも、置き換えた値で ``user_add`` が届く。"""
        party = await room_with_guests(consumer=consumer)
        guest = await connect(consumer)

        joined = await join(guest, party.room_id, **{field: TEXT})

        assert joined["user"][field] == REPLACED
        added = await recv_until(party.host, "user_add")
        assert added["user"][field] == REPLACED
        assert events(caplog, "action_failed") == []
        await party.close()
        await guest.disconnect()


# 在室者が送る値（配るだけのもの · 再生状態に入るもの）と、ゲストへ届くときの形。
MEMBER_INPUTS = {
    "reaction.reaction_type": (
        "reaction",
        {"reaction_type": TEXT},
        lambda message: message["reaction_type"],
    ),
    "effect.effect_type": (
        "effect",
        {"effect_type": TEXT},
        lambda message: message["effect_type"],
    ),
    "operation_notification.operation": (
        "operation_notification",
        {"operation": TEXT},
        lambda message: message["operation"],
    ),
    "video_operation.title": (
        "video_operation",
        {"operation": "seek", "option": SEEK, "base_rev": 1, "title": TEXT},
        lambda message: message["title"],
    ),
    "video_operation.option.src": (
        "video_operation",
        {"operation": "seek", "option": {**SEEK, "src": TEXT}, "base_rev": 1},
        lambda message: message["option"]["src"],
    ),
    "video_operation.next.option": (
        "video_operation",
        {"operation": "next", "option": {**CREATE_OPTION, "part_id": TEXT}},
        lambda message: message["option"]["part_id"],
    ),
}


class TestMemberInputsWithUnstorable:
    """在室者が送る文字列に保存できない文字があっても、置き換えた値で配る（本番の msgpack の直列化を通す）。"""

    @pytest.mark.parametrize("case", list(MEMBER_INPUTS), ids=list(MEMBER_INPUTS))
    async def test_relayed_replaced(self, case, caplog, msgpack_layer):
        """送った人は切られず（後から送った番兵も届く）、ゲストには置き換えた値が届く。"""
        party = await room_with_guests()
        action, fields, read = MEMBER_INPUTS[case]
        # 番兵は操作の通知。通知そのものを確かめるときだけリアクション。
        sentinel = (
            received_before_a_reaction
            if action == "operation_notification"
            else received_before_a_notification
        )

        await send_action(party.host, action, **fields)
        received = await sentinel(party.host, party.guests[0])

        assert [read(m) for m in received if m["action"] == action] == [REPLACED]
        assert events(caplog, "action_failed") == []
        await party.close()

    async def test_op_id(self, caplog, msgpack_layer):
        """操作の id は、送り主への ``op_result`` にも、ゲストへの配信にも置き換えた値で載る。"""
        party = await room_with_guests()

        await send_action(
            party.host,
            "video_operation",
            operation="seek",
            option=SEEK,
            base_rev=1,
            op_id=TEXT,
        )
        answered = await recv_until(party.host, "op_result")
        received = await received_before_a_notification(party.host, party.guests[0])

        assert answered["op_id"] == REPLACED
        relayed = [m["op_id"] for m in received if m["action"] == "video_operation"]
        assert relayed == [REPLACED]
        assert events(caplog, "action_failed") == []
        await party.close()

    async def test_moving_to_an_episode(self, caplog, msgpack_layer):
        """話を移す ``loaded`` は、置き換えた話の id で再生状態とルームの行を移す（NUL は以前、行の書き込みで落ちた）。"""
        party = await room_with_guests()

        await send_action(
            party.host,
            "video_operation",
            operation="loaded",
            option={**CREATE_OPTION, "part_id": TEXT},
            from_part_id="1",
            base_rev=1,
        )
        await received_before_a_notification(party.host, party.guests[0])

        state, _ = presence.read_playback(party.room_id)
        assert state is not None
        assert state.part_id == REPLACED
        room = await database_sync_to_async(Room.objects.get)(room_id=party.room_id)
        assert room.meta == {"part_id": REPLACED}
        assert events(caplog, "action_failed") == []
        await party.close()


class TestRejectedActionWithUnstorable:
    """未知の action の名前に保存できない文字があっても、置き換えた名前で 405 を返し、ログの 1 行を UTF-8 で書ける。"""

    async def test_answer_and_log_line(self, caplog):
        """本番の stdout（UTF-8）へ書けないと、その行は ``--- Logging error ---`` になって消える。"""
        communicator = await connect()

        await send_action(communicator, TEXT)
        answer = await communicator.receive_json_from()

        assert (answer["action"], answer["response_status"]) == (REPLACED, 405)
        [record] = events(caplog, "action_rejected")
        log_line(record).encode("utf-8")
        await communicator.disconnect()

    async def test_deep_frame(self):
        """フレームの上限に近い深い入れ子（読まない項目）に保存できない文字があっても、落ちずに答えが返る。"""
        communicator = await connect()
        nested = "[" * DEEP + '"\\ud800"' + "]" * DEEP

        await communicator.send_to(
            text_data=f'{{"action": "{LONE}x", "request_id": 7, "extra": {nested}}}'
        )
        recursed = False
        try:
            answer = await communicator.receive_json_from()
        except RecursionError:
            # 理由は TestReplaceUnstorableCharacters.test_deep_nesting_does_not_recurse と同じ。
            recursed = True

        assert not recursed, "the frame was walked recursively"
        assert (answer["action"], answer["request_id"]) == (f"{R}x", 7)
        await communicator.disconnect()


class TestResumeTokenNotAscii:
    """ASCII でない再接続トークン（置き換えたサロゲートも）は合わないトークンとして扱い、新しい参加者として入れる。"""

    @pytest.mark.parametrize("tail", [LONE, "é"], ids=["lone_surrogate", "non_ascii"])
    async def test_joins_as_a_new_member(self, tail, caplog):
        """``secrets.compare_digest`` の TypeError で 1011 にしない。"""
        party = await room_with_guests()
        host_id = party.created["user"]["user_id"]
        other = await connect()

        joined = await join(other, party.room_id, resume_token=f"{host_id}.{tail}")

        assert joined["user"]["user_id"] != host_id
        assert events(caplog, "action_failed") == []
        await party.close()
        await other.disconnect()


class TestFailedCreate:
    """create で作った人が在室者になれなかったら（在室情報の書き込みの失敗）、作ったルームを閉じる。"""

    @pytest.mark.parametrize(
        "failure", list(ADD_MEMBER_FAILURES), ids=list(ADD_MEMBER_FAILURES)
    )
    async def test_closes_the_new_room(self, monkeypatch, caplog, failure):
        """ルームを閉じて ``room_closed``（``create_failed``）を残してから、1011 で切る。

        誰も入っていないので、延べ人数（``RoomEntryStat``）も残さない。
        """
        ADD_MEMBER_FAILURES[failure](monkeypatch)
        host = await connect()

        await send_action(
            host, "create", option=CREATE_OPTION, user_name="h", part_id="1"
        )

        assert await host.receive_output() == CLOSE_INTERNAL_ERROR
        assert not await database_sync_to_async(Room.objects.alive().exists)()
        assert not await database_sync_to_async(RoomEntryStat.objects.exists)()
        assert [r.reason for r in events(caplog, "room_closed")] == ["create_failed"]
        assert len(events(caplog, "action_failed")) == 1

    async def test_a_failed_step_still_closes(self, monkeypatch, caplog):
        """採番を消すのに失敗しても、``room_close_failed`` を残してルームは閉じる（後始末の段は互いに止めない）。"""
        monkeypatch.setattr(presence, "add_member", _fail)
        monkeypatch.setattr(presence, "forget_entries", _fail)
        host = await connect()

        await send_action(
            host, "create", option=CREATE_OPTION, user_name="h", part_id="1"
        )

        assert await host.receive_output() == CLOSE_INTERNAL_ERROR
        assert len(events(caplog, "room_close_failed")) == 1
        assert [r.reason for r in events(caplog, "room_closed")] == ["create_failed"]
        assert not await database_sync_to_async(Room.objects.alive().exists)()

    async def test_a_failed_close_keeps_the_first_error(self, monkeypatch, caplog):
        """閉じるのにも失敗したら ``room_close_failed`` を残し、元の失敗（``action_failed``）で 1011 にする。"""

        def close_fails(*args, **kwargs):
            raise RuntimeError("close")

        monkeypatch.setattr(presence, "add_member", _fail)
        monkeypatch.setattr(repository, "close_room_now", close_fails)
        host = await connect()

        await send_action(
            host, "create", option=CREATE_OPTION, user_name="h", part_id="1"
        )

        assert await host.receive_output() == CLOSE_INTERNAL_ERROR
        [close_failed] = events(caplog, "room_close_failed")
        assert isinstance(close_failed.exc_info[1], RuntimeError)
        [failed] = events(caplog, "action_failed")
        assert isinstance(failed.exc_info[1], redis.TimeoutError)
        # 閉じられなかったルームは残る（作成から 24 時間で close_expired_rooms が閉じる）。
        assert await database_sync_to_async(Room.objects.alive().exists)()


class TestFailedJoin:
    """join で在室者になれなかったら、取り消した猶予つきの削除を予約し直し、書きかけの在室者も片付ける。"""

    @pytest.fixture
    async def empty_room(self) -> str:
        """全員が抜けて、猶予つきの削除を待っているルーム。"""
        host = await connect()
        created = await create(host)
        await host.disconnect(code=1000)
        assert created["room_id"] in consumers._pending_room_deletes
        return created["room_id"]

    @pytest.mark.parametrize(
        ("target", "fields"),
        [("add_member", {}), ("resume", {"resume_token": "x.y"})],
        ids=["new_member", "resume"],
    )
    async def test_keeps_the_grace_delete(
        self, empty_room, monkeypatch, target, fields
    ):
        """新しい参加者としての入室でも、再接続でも、失敗したら削除の予約が残る（空のルームを外さない）。"""
        monkeypatch.setattr(presence, target, _fail)
        guest = await connect()

        await send_action(guest, "join", room_id=empty_room, user_name="g", **fields)

        assert await guest.receive_output() == CLOSE_INTERNAL_ERROR
        assert empty_room in consumers._pending_room_deletes

    async def test_no_delete_for_a_room_with_members(self, monkeypatch):
        """削除を待っていなかったルーム（在室者がいる）には、予約を作らない。"""
        party = await room_with_guests()
        monkeypatch.setattr(presence, "add_member", _fail)
        other = await connect()

        await send_action(other, "join", room_id=party.room_id, user_name="g")

        assert await other.receive_output() == CLOSE_INTERNAL_ERROR
        assert party.room_id not in consumers._pending_room_deletes
        await party.close()

    async def test_a_member_written_before_the_failure_is_swept(
        self, empty_room, monkeypatch, caplog
    ):
        """書いた後で応答だけが切れた在室者は、猶予の切れた離席になり、掃除が通常の退室として片付ける。

        どの接続にも結び付かないので、そのままでは離席にも退室にもならず、空のルームが閉じなくなる
        （猶予つきの削除は、在室者がいると閉じない）。
        """
        _written_then_fail(monkeypatch)
        guest = await connect()

        await send_action(guest, "join", room_id=empty_room, user_name="g")
        assert await guest.receive_output() == CLOSE_INTERNAL_ERROR
        assert presence.count_members(empty_room) == 1
        await consumers.sweep_away()

        assert presence.count_members(empty_room) == 0
        assert [r.reason for r in events(caplog, "user_left")] == ["away_expired"]
        # 空になったので、猶予つきの削除が閉じる。
        assert await repository.close_room_if_empty(empty_room)


class TestJoinWhileTheDeleteIsClosing:
    """猶予が切れて閉じ始めた削除は、入りかけの join では止まらない。閉じたら、join に ``failed_join`` で答える。"""

    async def test_failed_join(self, monkeypatch, caplog):
        """閉じた側は ``room_closed``（``empty``）を残し、入りかけの接続は応答の無いまま残らない。"""
        host = await connect()
        created = await create(host)
        room_id = created["room_id"]
        await host.disconnect(code=1000)
        consumers._cancel_pending_room_delete(room_id)
        room = await database_sync_to_async(Room.objects.get)(room_id=room_id)
        looking_up = threading.Event()
        closing = threading.Event()
        room_exists = presence.room_exists
        close_room_if_empty = repository.close_room_if_empty

        def held_room_exists(lookup_room_id):
            # 入りかけの join がルームを生きていると読んでいる間に、削除が閉じ始める。
            if not looking_up.is_set():
                looking_up.set()
                assert closing.wait(5)
            return room_exists(lookup_room_id)

        async def marked_close(group):
            closing.set()
            return await close_room_if_empty(group)

        monkeypatch.setattr(presence, "room_exists", held_room_exists)
        monkeypatch.setattr(repository, "close_room_if_empty", marked_close)
        guest = await connect()

        await send_action(guest, "join", room_id=room_id, user_name="g")
        assert await asyncio.to_thread(looking_up.wait, 5)
        consumers._schedule_room_delete(room, delay=0)

        answer = await guest.receive_json_from()
        assert answer == {"action": "server_message", "message_type": "failed_join"}
        assert (await guest.receive_output())["type"] == "websocket.close"
        assert [r.reason for r in events(caplog, "room_closed")] == ["empty"]
        assert not await is_alive(room_id)
