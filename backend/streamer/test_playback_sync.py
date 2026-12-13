"""再生状態（タイムライン）を基準にした同期を、consumer を通して確かめるテスト。

拡張機能は操作に ``op_id`` · ``base_rev`` · ``at`` を付けて送り、サーバーが再生状態へ当てて、送り主へ結果
（``op_result``）を返し、状態が変わった操作と配る操作だけをほかの人へ配る。規則そのもの（どの操作がどう
当たるか）は ``test_playback.py``、メッセージの値の読み方は ``test_format.py``、Redis への保存は
``test_presence.py``。ここは配信 · 応答 · 保存のつながりを見る。
"""

import asyncio
from typing import NamedTuple

import pytest
from channels.db import database_sync_to_async
lazy from channels.testing import WebsocketCommunicator

from . import presence, repository
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .factories import AnimeRoomFactory
from .format import PlaybackState
from .models import Room
from .testing import (
    Party,
    connect,
    create,
    disconnect,
    drain,
    is_alive,
    join,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
    settled,
)

pytestmark = pytest.mark.django_db(transaction=True)

# 作った人のプレイヤー（12.5 秒で再生中）。拡張機能は ``paused`` / ``rate`` を真偽値 · 数で送る。
PLAYING = {"time": 12.5, "src": None, "paused": False, "rate": 1, "part_id": "1"}
PAUSED = {**PLAYING, "paused": True}
TITLE = "第1話"


async def _playing_room(*names: str, **create_fields) -> Party:
    """再生中のプレイヤー（``PLAYING`` · ``TITLE``）で作ったルームと、``names`` のゲスト（省略すると 1 人）。

    タイムラインは ``rev`` 1 で始まっている。``create_fields`` は ``room_with_guests`` へ渡す。
    """
    return await room_with_guests(
        *names, **{"option": PLAYING, "title": TITLE, **create_fields}
    )


async def _room_without_a_timeline() -> Party:
    """再生状態の無いルーム（``option`` の無い ``create`` で作った。ここでは ``null`` で送る）と、ゲスト 1 人。"""
    return await room_with_guests(option=None, title=TITLE)


def _sender_and_other(
    party: Party, role: str
) -> tuple[WebsocketCommunicator, WebsocketCommunicator]:
    """``role``（``host`` / ``guest``）の接続と、もう 1 人の接続。"""
    guest = party.guests[0]
    return (party.host, guest) if role == "host" else (guest, party.host)


async def _operate(
    communicator: WebsocketCommunicator, operation: str, option: dict, **fields
) -> None:
    """``video_operation`` を送る。``op_id`` · ``base_rev`` · ``at`` などは ``fields``。"""
    await send_action(
        communicator, "video_operation", operation=operation, option=option, **fields
    )


def _stored_state(room_id: object) -> dict | None:
    """サーバーが持つ今の再生状態（配る形）。状態の無いルームでは ``None``。"""
    state, _ = presence.read_playback(room_id)
    return None if state is None else PlaybackState.of(state).model_dump(mode="json")


@database_sync_to_async
def _stored_part_id(room_id: object) -> str:
    """ルームの行の話（新しく入る人が飛ぶ先）。"""
    return Room.objects.get(room_id=room_id).part_id


class TestTimelineLifetime:
    """タイムラインは作った人のプレイヤーの状態から始まり、ルームを閉じると消える。"""

    @pytest.mark.parametrize(
        ("consumer", "part_id"),
        [(AnimePartyConsumer, "1"), (DmmPartyConsumer, "season1/content1")],
        ids=["anime-store", "dmm-tv"],
    )
    async def test_create_starts_the_timeline_from_the_player_state(
        self, consumer, part_id
    ):
        """``create`` の ``option`` からタイムラインを始める。話は ``option`` ではなくルームの話（``part_id``）。

        起点は ``create`` が届いた時刻（ルームを作り終えた応答の ``server_time`` より前）。
        """
        host = await connect(consumer)
        before = presence.server_time()

        created = await create(
            host, part_id=part_id, option={**PLAYING, "part_id": "999"}, title=TITLE
        )

        state = created["state"]
        assert state == {
            "rev": 1,
            "part_id": part_id,
            "time": 12.5,
            "paused": False,
            "rate": 1.0,
            "at": state["at"],
        }
        assert before <= state["at"] <= created["server_time"]
        assert _stored_state(created["room_id"]) == state
        await disconnect(host)

    async def test_create_with_a_sample_time_starts_the_timeline_there(self):
        """``create`` に ``at``（プレイヤーの状態を採った時刻）があれば、届いた時刻ではなくそこを起点にする。"""
        host = await connect()
        # 3 秒前に採った（受け入れる過去の幅 10 秒の内）。
        sampled = presence.server_time() - 3000

        created = await create(host, option=PLAYING, at=sampled)

        assert created["state"]["at"] == sampled
        await disconnect(host)

    async def test_the_timeline_starts_when_the_create_arrived_not_when_the_room_was_ready(
        self, monkeypatch
    ):
        """作った人の状態は送った時点のもの。ルームを作る処理に掛かった時間の分だけ遅らせない。"""
        add_user = repository.add_user

        async def slow_add_user(*args, **kwargs):
            # DB の書き込みが遅い（Raspberry Pi の上の PostgreSQL）。
            await asyncio.sleep(0.4)
            return await add_user(*args, **kwargs)

        monkeypatch.setattr(repository, "add_user", slow_add_user)
        host = await connect()

        created = await create(host, option=PLAYING)

        assert created["server_time"] - created["state"]["at"] >= 400
        await disconnect(host)

    async def test_create_without_the_player_state_starts_without_a_timeline(self):
        """``option`` を送らない版の拡張機能もルームを作れる。状態はまだ無く、応答の時刻は作り終えた時点。"""
        host = await connect()
        before = presence.server_time()

        await send_action(host, "create", request_id=1, user_name="host", part_id="1")
        created = await recv_until(host, "create")

        assert "state" not in created
        assert before <= created["server_time"] <= presence.server_time()
        assert _stored_state(created["room_id"]) is None
        await disconnect(host)

    async def test_closing_the_room_forgets_the_timeline(self):
        """ホストがルームを閉じると、再生状態も消える（閉じたルームの状態を Redis に残さない）。"""
        host = await connect()
        created = await create(host)
        assert _stored_state(created["room_id"]) is not None

        await send_action(host, "delete_room")
        # 閉じた本人へは、閉じ終えてから届く（同じ接続の処理は順に走る）。
        await recv_until(host, "server_message")

        assert _stored_state(created["room_id"]) is None
        await disconnect(host)


class TestEntryState:
    """入室の応答に今の再生状態を載せる。入った人はホストに聞かずに合わせる。"""

    async def test_join_tells_the_current_state_without_asking_the_host(self):
        """途中から入った人へは、最後に当たった操作の後の状態を返す。ホストへは入室の知らせだけが届く。"""
        party = await _playing_room()
        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        result = await recv_until(party.host, "op_result")
        await recv_until(party.guests[0], "video_operation")

        late = await connect()
        joined = await join(late, party.room_id)

        assert joined["state"] == result["state"]
        assert joined["server_time"] >= joined["state"]["at"]
        # ホストへ届くのは入室の知らせだけ（ホストへの問い合わせは飛ばない）。
        assert [m["action"] for m in await drain(party.host)] == [
            "user_add",
            "user_list",
        ]
        await disconnect(late)
        await party.close()

    async def test_coming_back_after_a_drop_tells_the_current_state(self):
        """切断から ``resume_token`` で戻った人へも、離れていた間に進んだ今の状態を返す。

        Pod の入れ替えで全員が入り直しても、応答だけで合わせ直せる。
        """
        party = await _playing_room()
        dropped = party.joined[0]
        # Pod の入れ替え（1012）。離席になり、在室者のまま戻りを待つ。
        await party.guests[0].disconnect(code=1012)
        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        result = await recv_until(party.host, "op_result")

        back = await connect()
        joined = await join(back, party.room_id, resume_token=dropped["resume_token"])

        assert joined["user"]["user_id"] == dropped["user"]["user_id"]
        assert joined["state"] == result["state"]
        assert joined["server_time"] >= result["state"]["at"]
        await disconnect(party.host, back)


class Result(NamedTuple):
    """結果の 1 種類を起こす操作と、それで決まること。どれも最新の ``rev``（1）を見て送る。"""

    # 送り主（``host`` / ``guest``）。
    role: str
    operation: str
    option: dict
    # 送り主へ返る ``op_result`` の ``status`` と ``reason``。
    status: str
    reason: str
    # 当てた後の ``rev``（状態を変えた操作だけが進める）。
    rev: int
    # ほかの人へ届くか。
    relayed: bool


# 結果の 4 種類（配る操作は 2 通り）。
RESULTS = [
    pytest.param(Result("host", "pause", PAUSED, "applied", "", 2, True), id="applied"),
    pytest.param(
        Result("host", "sync", {**PLAYING, "time": 500.0}, "applied", "", 1, True),
        id="relay-heartbeat",
    ),
    pytest.param(
        Result("guest", "next", {**PLAYING, "part_id": "2"}, "applied", "", 1, True),
        id="relay-move-hint",
    ),
    # 再生中のルームへの playing（届いた状態を当てた人の反響と同じ）。
    pytest.param(Result("guest", "playing", PLAYING, "noop", "", 1, False), id="noop"),
    pytest.param(
        Result("guest", "sync", PLAYING, "rejected", "not_host", 1, False),
        id="rejected",
    ),
]


class TestOperationResult:
    """送り主へは結果を返し、ほかの人へは状態を変えた操作と配る操作だけが届く。"""

    @pytest.mark.parametrize("case", RESULTS)
    async def test_the_sender_is_told_and_only_relayed_operations_reach_the_others(
        self, case: Result
    ):
        """結果の 4 種類それぞれで、送り主への ``op_result`` と、ほかの人へ届くかが決まる。

        配っただけの操作（ハートビート · 「次の話」）も、送り主から見れば受け付けられたので ``applied``
        （状態は変えないので ``rev`` は進まない）。``op_result`` の ``state`` はサーバーが持つ今の状態。
        """
        party = await _playing_room()
        sender, other = _sender_and_other(party, case.role)

        await _operate(sender, case.operation, case.option, op_id="o1", base_rev=1)

        result = await sender.receive_json_from()
        assert result == {
            "action": "op_result",
            "op_id": "o1",
            "status": case.status,
            "reason": case.reason,
            "state": _stored_state(party.room_id),
        }
        assert result["state"]["rev"] == case.rev
        if case.relayed:
            message = await other.receive_json_from()
            assert (message["action"], message["operation"], message["op_id"]) == (
                "video_operation",
                case.operation,
                "o1",
            )
            assert message["state"] == result["state"]
        else:
            await round_trip(sender)
            assert await other.receive_nothing()
        # 送り主へ自分の操作は配られない。
        assert await sender.receive_nothing()
        await party.close()

    @pytest.mark.parametrize("case", RESULTS)
    async def test_without_an_op_id_the_sender_gets_no_result(self, case: Result):
        """``op_id`` の無い操作には ``op_result`` を返さない。配るかどうかは同じで、配る操作に ``op_id`` は載らない。"""
        party = await _playing_room()
        sender, other = _sender_and_other(party, case.role)

        await _operate(sender, case.operation, case.option, base_rev=1)

        await settled(sender)
        if case.relayed:
            message = await other.receive_json_from()
            assert message["operation"] == case.operation
            assert "op_id" not in message
        else:
            assert await other.receive_nothing()
        await party.close()

    async def test_an_applied_operation_reaches_the_others_in_both_shapes(self):
        """状態を変えた操作は、新しい ``state`` と、これまでの形の ``option``（タイマー画面が読む）の両方で届く。

        ``option`` は当てた後のタイムラインの位置と、送り主の ``src``。操作に題名が無ければルームの題名を
        載せる（タイマー画面が話数名を出し続ける）。
        """
        party = await _playing_room()

        await _operate(
            party.host,
            "pause",
            {**PAUSED, "src": "blob:x"},
            op_id="h1",
            base_rev=1,
            at=party.created["server_time"],
        )

        result = await recv_until(party.host, "op_result")
        relayed = await party.guests[0].receive_json_from()
        assert (result["state"]["rev"], result["state"]["paused"]) == (2, True)
        assert relayed == {
            "action": "video_operation",
            "room_id": party.room_id,
            "operation": "pause",
            "user": party.created["user"],
            "option": {
                "time": result["state"]["time"],
                "src": "blob:x",
                "paused": "True",
                "rate": "1",
                "part_id": "1",
            },
            "title": TITLE,
            "op_id": "h1",
            "state": result["state"],
        }
        await party.close()

    async def test_an_echo_of_the_current_state_is_not_sent_to_anyone(self):
        """届いた操作を当てた全員が、その結果を送り返してきても誰にも配らない（ループはここで止まる）。

        ``noop`` を配ると、1 人の操作が在室者の数だけ増幅する。
        """
        party = await _playing_room("a", "b")
        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        await recv_until(party.host, "op_result")
        for guest in party.guests:
            await recv_until(guest, "video_operation")

        for n, guest in enumerate(party.guests):
            await _operate(guest, "pause", PAUSED, op_id=f"g{n}", base_rev=2)

        for guest in party.guests:
            result = await guest.receive_json_from()
            assert (result["action"], result["status"], result["state"]["rev"]) == (
                "op_result",
                "noop",
                2,
            )
            await settled(guest)
        for communicator in party.members:
            assert await communicator.receive_nothing()
        await party.close()

    async def test_operations_sent_at_once_are_applied_one_after_another(self):
        """同時に届いた操作は 1 つずつ順に当たり、後の方は前の結果を見て決まる（``rev`` が重ならない）。

        どちらが先に当たっても、最後の状態は停止 · 100 秒付近になる。
        """
        party = await _playing_room()
        guest = party.guests[0]

        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        await _operate(
            guest, "seek", {**PLAYING, "time": 100.0}, op_id="g1", base_rev=1
        )

        results = [await recv_until(c, "op_result") for c in (party.host, guest)]
        assert [result["status"] for result in results] == ["applied", "applied"]
        assert sorted(result["state"]["rev"] for result in results) == [2, 3]
        last = max(results, key=lambda result: result["state"]["rev"])["state"]
        assert last == _stored_state(party.room_id)
        assert last["paused"] is True
        assert 100.0 <= last["time"] < 101.0
        await party.close()


class TestHeartbeat:
    """ホストの定期報告は状態を変えずに配る。行き違ったものは配らない。"""

    async def test_the_heartbeat_is_relayed_without_changing_the_state(self):
        """配る位置はホストの報告した値ではなく、タイムラインの今の位置。状態は変えない。"""
        party = await _playing_room()

        await _operate(
            party.host, "sync", {**PLAYING, "time": 500.0}, op_id="h1", base_rev=1
        )

        relayed = await party.guests[0].receive_json_from()
        assert relayed["operation"] == "sync"
        assert relayed["state"] == party.created["state"]
        # 作ってから数十 ms しか経っていない。ホストの値（500 秒）ではない。
        assert 12.5 <= relayed["option"]["time"] < 60
        assert _stored_state(party.room_id) == party.created["state"]
        await party.close()

    async def test_a_heartbeat_that_crossed_an_operation_is_dropped(self):
        """ゲストが止めたのと行き違ったハートビート（止める前の ``rev`` を見ていた）で、再生に戻さない。"""
        party = await _playing_room()
        guest = party.guests[0]
        await _operate(guest, "pause", PAUSED, op_id="g1", base_rev=1)
        await recv_until(guest, "op_result")
        await recv_until(party.host, "video_operation")

        await _operate(party.host, "sync", PLAYING, op_id="h1", base_rev=1)

        result = await party.host.receive_json_from()
        assert (result["status"], result["reason"]) == ("rejected", "stale")
        assert (result["state"]["rev"], result["state"]["paused"]) == (2, True)
        await round_trip(party.host)
        assert await guest.receive_nothing()
        await party.close()


class TestRefusedOperation:
    """受け付けない操作は誰にも配らず、状態にも行の話にも触らない。送り主にだけ理由と今の状態を返す。"""

    @pytest.mark.parametrize(
        ("role", "operation", "option", "fields", "reason"),
        [
            pytest.param(
                "guest",
                "pause",
                {**PAUSED, "part_id": "7"},
                {"base_rev": 1},
                "part_mismatch",
                id="another-episode",
            ),
            pytest.param(
                "host",
                "sync",
                {**PLAYING, "part_id": "2"},
                {"base_rev": 1, "title": "第2話"},
                "part_mismatch",
                id="heartbeat-from-another-episode",
            ),
            # 以下は base_rev を送らない操作（0 として当たる）。
            pytest.param(
                "host",
                "sync",
                {**PLAYING, "time": 500.0},
                {},
                "stale",
                id="no-base-rev-heartbeat",
            ),
            pytest.param(
                "host",
                "loaded",
                {**PAUSED, "part_id": "2", "time": 0.0},
                {},
                "part_mismatch",
                id="no-base-rev-loaded-without-the-previous-episode",
            ),
            pytest.param(
                "host",
                "seek",
                {**PLAYING, "part_id": "2", "time": 720.0},
                {},
                "part_mismatch",
                id="no-base-rev-another-episode",
            ),
            pytest.param(
                "host",
                "seeked",
                PLAYING,
                {},
                "unknown_operation",
                id="no-base-rev-unknown-operation",
            ),
        ],
    )
    async def test_a_refused_operation_touches_nothing(
        self, role, operation, option, fields, reason
    ):
        """断った操作の送り主には ``rejected`` と理由、今の状態を返し、ほかの人へは何も届かない。

        ``base_rev`` を送らない操作は 0（どの状態よりも古い）として当て、前の版の拡張機能のための分岐は
        持たない（定期報告は行き違ったものとして断る）。``from_part_id`` の無い ``loaded`` · 別の話からの
        操作は、ホストのものでもルームの話を移さない。別の話からの定期報告は、題名も変えない。
        """
        party = await _playing_room()
        sender, other = _sender_and_other(party, role)
        before = presence.read_playback(party.room_id)[0]

        await _operate(sender, operation, option, op_id="o1", **fields)

        result = await sender.receive_json_from()
        assert (result["action"], result["status"], result["reason"]) == (
            "op_result",
            "rejected",
            reason,
        )
        assert result["state"] == party.created["state"]
        await round_trip(sender)
        assert await other.receive_nothing()
        assert presence.read_playback(party.room_id)[0] == before
        assert await _stored_part_id(party.room_id) == "1"
        await party.close()

    async def test_one_way_refuses_a_guest_and_tells_why(self):
        """一方通行のルームでは、ゲストの操作を ``one_way`` で断り、誰にも配らない（拡張機能はこれで止められたと出す）。"""
        party = await _playing_room()
        guest = party.guests[0]
        await send_action(party.host, "update_setting", one_way=True)
        await recv_until(guest, "room_setting")
        await recv_until(party.host, "room_setting")

        await _operate(guest, "pause", PAUSED, op_id="g1", base_rev=1)

        result = await guest.receive_json_from()
        assert (result["status"], result["reason"]) == ("rejected", "one_way")
        assert result["state"] == party.created["state"]
        await round_trip(guest)
        assert await party.host.receive_nothing()
        await party.close()


class TestEpisodeChange:
    """話は、ルームの話から移った人の ``loaded`` だけが移す。ルームの行の話（新しく入る人が飛ぶ先）もそれに合わせる。

    行へ書くのは話だけで、接続の持つ古い行で、ルーム設定や閉じた印を上書きしない。
    """

    async def test_the_first_to_load_the_next_episode_moves_the_room(self):
        """先に移り終えた人の ``loaded`` でルームが移る。同じ話へ移り終えた 2 人目は、もう移っているので何も起こさない。"""
        party = await _playing_room("a", "b")
        first, second = party.guests
        next_episode = {**PLAYING, "time": 0, "part_id": "2"}

        await _operate(
            first,
            "loaded",
            next_episode,
            op_id="a1",
            base_rev=1,
            from_part_id="1",
            title="第2話",
        )
        moved = await first.receive_json_from()
        await _operate(
            second, "loaded", next_episode, op_id="b1", base_rev=1, from_part_id="1"
        )
        followed = await recv_until(second, "op_result")

        assert (moved["status"], moved["state"]["part_id"]) == ("applied", "2")
        assert followed["status"] == "noop"
        relayed = await party.host.receive_json_from()
        assert relayed["state"] == moved["state"]
        assert relayed["title"] == "第2話"
        await round_trip(second)
        assert await party.host.receive_nothing()
        assert await _stored_part_id(party.room_id) == "2"
        await party.close()

    @pytest.mark.parametrize(
        ("consumer", "before", "after"),
        [
            (AnimePartyConsumer, "1", "2"),
            (DmmPartyConsumer, "season1/content1", "season1/content2"),
        ],
        ids=["anime-store", "dmm-tv"],
    )
    async def test_the_stored_episode_follows_a_move(self, consumer, before, after):
        """移った話を、ルームの行（``Room.meta``）と在室情報の話に書く。DMM TV の ``season/content`` も同じ。"""
        party = await _playing_room(consumer=consumer, part_id=before)

        await _operate(
            party.host,
            "loaded",
            {**PAUSED, "part_id": after, "time": 0.0},
            op_id="h1",
            base_rev=1,
            from_part_id=before,
        )
        result = await party.host.receive_json_from()
        # 行へ書くのは配った後。
        await round_trip(party.host)

        assert result["state"]["part_id"] == after
        assert await _stored_part_id(party.room_id) == after
        assert presence.state(party.room_id, "nobody")[1] == after
        await party.close()

    async def test_a_late_move_from_the_previous_episode_does_not_pull_the_room_back(
        self,
    ):
        """別々の話へ同時に移った · 前の話から遅れて自動で進んだ、でルームを引き戻さない。"""
        party = await _playing_room("first", "late")
        first, late = party.guests
        await _operate(
            first,
            "loaded",
            {**PLAYING, "part_id": "2"},
            op_id="a1",
            base_rev=1,
            from_part_id="1",
        )
        await recv_until(first, "op_result")
        await recv_until(party.host, "video_operation")
        await recv_until(late, "video_operation")
        await round_trip(first)

        await _operate(
            late,
            "loaded",
            {**PLAYING, "part_id": "3"},
            op_id="b1",
            base_rev=1,
            from_part_id="1",
        )

        result = await late.receive_json_from()
        assert (result["status"], result["reason"]) == ("rejected", "part_mismatch")
        assert result["state"]["part_id"] == "2"
        await round_trip(late)
        assert await party.host.receive_nothing()
        assert await _stored_part_id(party.room_id) == "2"
        await party.close()

    async def test_the_stored_episode_follows_the_timeline_whatever_the_write_order(
        self,
    ):
        """話を移す操作は別々の接続から届く。行へ書くのが遅れた接続が、前の話で上書きしない。

        書き込みを順に流して確かめる。本当に並んだ場合（ルームの行のロック）は ``test_fixed_rooms.py`` の
        ``TestEpisodeFollowedAtOnce`` が受け持つ。
        """
        party = await _playing_room("a", "b")
        first, second = party.guests
        await _operate(
            first,
            "loaded",
            {**PLAYING, "part_id": "2"},
            op_id="a1",
            base_rev=1,
            from_part_id="1",
        )
        await recv_until(first, "op_result")
        await _operate(
            second,
            "loaded",
            {**PLAYING, "part_id": "3"},
            op_id="b1",
            base_rev=2,
            from_part_id="2",
        )
        await recv_until(second, "op_result")
        await round_trip(second)
        assert await _stored_part_id(party.room_id) == "3"

        # 1 つ目の操作を受けた接続の書き込みが、ここで遅れて走った。
        room = await database_sync_to_async(Room.objects.get)(room_id=party.room_id)
        await repository.follow_part(room)

        assert await _stored_part_id(party.room_id) == "3"
        assert presence.state(room.room_id, "nobody")[1] == "3"
        await party.close()

    async def test_the_stored_episode_is_left_alone_while_there_is_no_timeline(self):
        """状態の無いルームでは、行の話を書き換えない。"""
        room = await database_sync_to_async(AnimeRoomFactory)(part_id="1")

        await repository.follow_part(room)

        assert await _stored_part_id(room.room_id) == "1"

    async def test_moving_the_episode_keeps_the_room_setting(self):
        """話を移しても、ルーム設定は変わらない。

        行へ書くのは話だけ。接続の持つ古い行（設定を変える前に読んだ）で、ルーム設定を上書きしない。
        """
        party = await _playing_room()
        await send_action(party.host, "update_setting", one_way=True)
        await recv_until(party.guests[0], "room_setting")
        await round_trip(party.host)

        await _operate(
            party.host,
            "loaded",
            {**PLAYING, "part_id": "2", "time": 0},
            op_id="h1",
            base_rev=1,
            from_part_id="1",
        )
        result = await recv_until(party.host, "op_result")
        # 行へ書くのは配った後。
        await round_trip(party.host)

        assert (result["status"], result["state"]["part_id"]) == ("applied", "2")
        room = await database_sync_to_async(Room.objects.get)(room_id=party.room_id)
        assert (room.part_id, room.one_way) == ("2", True)
        await party.close()

    async def test_a_late_write_does_not_reopen_a_closed_room(self):
        """閉じたルームを、話を書くのが遅れた接続の古い行で生き返らせない。

        閉じるとき（``close_room_now``）は、論理削除をコミットしてから在室情報 · 再生状態を消す。
        その合間に遅れた書き込みが走っても、閉じた印（``deleted_at``）を上書きしない。
        """
        party = await _playing_room()
        room = await database_sync_to_async(Room.objects.get)(room_id=party.room_id)
        # 論理削除だけが済んだ（在室情報 · 再生状態はまだ残っている）。
        await database_sync_to_async(
            Room.objects.filter(room_id=party.room_id).delete
        )()

        await repository.follow_part(room)

        assert not await is_alive(party.room_id)
        await party.close()


class TestMoveHint:
    """「次の話」（dアニメストアの ``next`` / ``prev``）は状態を変えずに、送り主の値のまま配る。"""

    async def test_a_move_hint_from_another_episode_is_relayed_too(self):
        """「次の話」を続けて押した人の 2 回目は、ルームがまだ移り終えていない話から届く。

        当てるかどうかは受け手が自分のいる話で決めるので、サーバーは捨てずに配る。状態は変えない。
        """
        party = await _playing_room()
        guest = party.guests[0]

        await _operate(
            guest, "next", {**PLAYING, "part_id": "2"}, op_id="g1", base_rev=1
        )

        result = await guest.receive_json_from()
        assert result["status"] == "applied"
        relayed = await party.host.receive_json_from()
        assert relayed["operation"] == "next"
        assert relayed["option"]["part_id"] == "2"
        assert relayed["state"] == party.created["state"]
        await round_trip(guest)
        assert await _stored_part_id(party.room_id) == "1"
        await party.close()

    async def test_a_room_without_a_timeline_still_passes_move_hints(self):
        """「次の話」は状態が無くても配る（送り主の値のまま。``state`` は載せない）。"""
        party = await _room_without_a_timeline()

        await _operate(party.host, "next", PLAYING, op_id="h1", base_rev=0, title=TITLE)

        relayed = await party.guests[0].receive_json_from()
        assert relayed["operation"] == "next"
        assert relayed["option"]["time"] == 12.5
        assert relayed["title"] == TITLE
        assert "state" not in relayed
        assert _stored_state(party.room_id) is None
        await party.close()


class TestVideoEnd:
    """動画の終わり。最初に見終えた人の ``ended`` でタイムラインを終わりで止め、続く分は配らない。"""

    async def test_the_first_to_finish_the_video_stops_the_timeline_at_its_end(self):
        """サーバーは動画の長さを知らない。見終えた人の ``ended`` で、タイムラインを終わりで止める。"""
        party = await _playing_room("a", "b")
        guest, other = party.guests
        # サーバーの時計でいまの位置（作ってから数十 ms しか経っていない）の少し先で、動画が終わった。
        finished = {**PAUSED, "time": 12.9}

        await _operate(guest, "ended", finished, op_id="e1", base_rev=1)
        result = await guest.receive_json_from()
        await _operate(other, "ended", finished, op_id="e2", base_rev=1)
        late = await recv_until(other, "op_result")

        assert result["status"] == "applied"
        assert (result["state"]["paused"], result["state"]["time"]) == (True, 12.9)
        stopped = await recv_until(party.host, "video_operation")
        assert stopped["operation"] == "ended"
        assert stopped["option"]["paused"] == "True"
        # 続けて見終えた人の分は、もう止まっているので配らない。
        assert late["status"] == "noop"
        await round_trip(other)
        assert await party.host.receive_nothing()
        await party.close()


class TestStateQuery:
    """``sync_request`` · ``ping`` には、サーバーが持つ状態から本人へ直接答える（ホストには聞かない）。"""

    async def test_sync_request_is_answered_from_the_stored_state(self):
        """答えはサーバーが持つ今の再生状態（``state`` だけ。ホストが答えていた頃の版が読んだ ``option`` は無い）。

        ホストには聞かないので、全員が同時に聞いてもホストの送信は増えない。
        """
        party = await _playing_room()
        guest = party.guests[0]
        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        await recv_until(party.host, "op_result")
        await recv_until(guest, "video_operation")

        await send_action(guest, "sync_request")

        response = await guest.receive_json_from()
        assert response == {
            "action": "sync_response",
            "state": _stored_state(party.room_id),
        }
        assert response["state"]["rev"] == 2
        await round_trip(guest)
        assert await party.host.receive_nothing()
        await party.close()

    async def test_ping_returns_the_server_time_and_the_current_rev(self):
        """``pong`` は ``client_time`` をそのまま返し、サーバー時刻と今の ``rev`` を載せる。ほかの人へは届かない。"""
        party = await _playing_room()
        guest = party.guests[0]
        await _operate(party.host, "pause", PAUSED, op_id="h1", base_rev=1)
        await recv_until(party.host, "op_result")
        await recv_until(guest, "video_operation")
        before = presence.server_time()

        await send_action(guest, "ping", client_time=1234.5)

        pong = await guest.receive_json_from()
        assert pong == {
            "action": "pong",
            "client_time": 1234.5,
            "server_time": pong["server_time"],
            "rev": 2,
        }
        assert before <= pong["server_time"] <= presence.server_time()
        await round_trip(guest)
        assert await party.host.receive_nothing()
        await party.close()

    @pytest.mark.parametrize(
        "client_time",
        ["soon", None, True, [1], 1e400, 10**400],
        ids=["text", "none", "bool", "list", "inf", "huge-int"],
    )
    async def test_ping_with_an_unreadable_time_is_still_answered(self, client_time):
        """読めない ``client_time`` でも接続を切らずに答える（0 を返す。読み方は ``test_format.py``）。"""
        host = await connect()
        await create(host)

        await send_action(host, "ping", client_time=client_time)

        pong = await host.receive_json_from()
        assert (pong["action"], pong["client_time"], pong["rev"]) == ("pong", 0, 1)
        await disconnect(host)


class TestRoomWithoutTimeline:
    """状態の無いルーム（``option`` を送らない版の ``create``）。ホストの操作がタイムラインを始めるまで、状態を返さず、ゲストの操作を断る。"""

    async def test_a_room_without_a_timeline_tells_no_state(self):
        """入室の応答に ``state`` を載せず（時刻だけ）、``pong`` の ``rev`` は 0。"""
        party = await _room_without_a_timeline()
        late = await connect()
        before = presence.server_time()

        joined = await join(late, party.room_id)
        await send_action(late, "ping", client_time=1)

        assert "state" not in joined
        assert before <= joined["server_time"] <= presence.server_time()
        assert (await late.receive_json_from())["rev"] == 0
        await disconnect(late)
        await party.close()

    async def test_a_room_without_a_timeline_refuses_guest_operations(self):
        """別の話にいるかもしれないゲストの操作では、タイムラインを始めない（``no_state``）。"""
        party = await _room_without_a_timeline()
        guest = party.guests[0]

        await _operate(guest, "playing", PLAYING, op_id="g1", base_rev=0)

        result = await guest.receive_json_from()
        assert result == {
            "action": "op_result",
            "op_id": "g1",
            "status": "rejected",
            "reason": "no_state",
            "state": None,
        }
        await round_trip(guest)
        assert await party.host.receive_nothing()
        assert _stored_state(party.room_id) is None
        await party.close()

    @pytest.mark.parametrize("operation", ["sync", "playing"])
    async def test_the_host_starts_the_timeline_of_a_room_without_one(self, operation):
        """ホストの次の操作か定期報告からタイムラインを始め、ルームの行の話もホストのいる話に合わせる。

        ``option`` を送らない版は ``op_id`` も ``base_rev`` も付けない（状態が無いので古さは問わない）。
        """
        party = await _room_without_a_timeline()

        await _operate(party.host, operation, {**PLAYING, "part_id": "2"})

        relayed = await recv_until(party.guests[0], "video_operation")
        assert relayed["operation"] == operation
        assert relayed["state"] == _stored_state(party.room_id)
        assert (relayed["state"]["rev"], relayed["state"]["part_id"]) == (1, "2")
        await round_trip(party.host)
        assert await _stored_part_id(party.room_id) == "2"
        await party.close()


class TestSpectator:
    """タイマー画面（``spectate``）は、最初の操作を待たずに今の再生状態を受け取る。"""

    async def test_a_spectator_is_told_the_current_playback(self):
        """観覧の応答に、今の話 · 題名と、届いた時点の位置（これまでの形の ``option``）を載せる。"""
        host = await connect()
        created = await create(host, option=PLAYING, title=TITLE)
        spectator = await connect()

        await send_action(
            spectator, "spectate", request_id=1, room_id=created["room_id"]
        )

        ack = await recv_until(spectator, "spectate")
        assert (ack["part_id"], ack["title"]) == ("1", TITLE)
        assert ack["option"]["paused"] == "False"
        # 作ってから数十 ms 進んだ位置。
        assert 12.5 <= ack["option"]["time"] < 60
        await disconnect(host, spectator)

    async def test_a_spectator_of_a_room_without_a_timeline_gets_no_playback(self):
        """状態の無いルームでは ``option`` を載せず、ルームの行の話と題名だけを返す。"""
        party = await _room_without_a_timeline()
        spectator = await connect()

        await send_action(spectator, "spectate", request_id=1, room_id=party.room_id)

        ack = await recv_until(spectator, "spectate")
        assert "option" not in ack
        assert (ack["part_id"], ack["title"]) == ("1", TITLE)
        await disconnect(spectator)
        await party.close()


class TestSyncFieldInput:
    """操作に付く同期の項目は、読めなければ無いものとして当てる。壊れた値で接続を切らない（操作そのものは読めている）。

    値ごとの読み方は ``test_format.py``。ここは、無いものとして読んだ値で consumer がどう振る舞うかを見る。
    """

    async def test_an_unreadable_op_id_gets_no_result(self):
        """``op_id`` が読めなければ ``op_result`` を返さず、配る操作にも ``op_id`` を載せない。"""
        party = await _playing_room()

        await _operate(party.host, "pause", PAUSED, op_id=12, base_rev=1)

        relayed = await party.guests[0].receive_json_from()
        assert relayed["state"]["paused"] is True
        assert "op_id" not in relayed
        await settled(party.host)
        await party.close()

    async def test_an_unreadable_base_rev_is_read_as_zero(self):
        """``base_rev`` が読めなければ 0（どの状態よりも古い）。最新を見ていたことにはならず、定期報告は断る。"""
        party = await _playing_room()

        await _operate(party.host, "sync", PLAYING, op_id="h1", base_rev="one")

        result = await party.host.receive_json_from()
        assert (result["status"], result["reason"]) == ("rejected", "stale")
        await party.close()

    async def test_an_unreadable_sample_time_is_read_as_the_arrival(self):
        """``at`` が読めなければ、操作が届いた時刻に採ったものとして当てる。"""
        party = await _playing_room()
        before = presence.server_time()

        await _operate(
            party.host, "pause", PAUSED, op_id="h1", base_rev=1, at=float("inf")
        )

        result = await party.host.receive_json_from()
        # 無限大を時刻として読んでいたら、受け入れる未来の端（届いた時刻 + 0.5 秒）になる。
        assert before <= result["state"]["at"] <= presence.server_time()
        await party.close()

    async def test_an_unreadable_from_part_id_does_not_move_the_room(self):
        """``from_part_id`` が読めなければ、移る前の話の無い ``loaded`` として断る。

        数の ``1`` を文字列の ``"1"``（ルームの話）と読むと、ルームが移ってしまう。
        """
        party = await _playing_room()

        await _operate(
            party.host,
            "loaded",
            {**PAUSED, "part_id": "2"},
            op_id="h1",
            base_rev=1,
            from_part_id=1,
        )

        result = await party.host.receive_json_from()
        assert (result["status"], result["reason"]) == ("rejected", "part_mismatch")
        await round_trip(party.host)
        assert await _stored_part_id(party.room_id) == "1"
        await party.close()
