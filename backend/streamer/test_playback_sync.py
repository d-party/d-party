"""再生状態（タイムライン）を基準にした同期のテスト。

操作は ``op_id`` / ``base_rev`` / ``at`` を付けて送り、サーバーが再生状態へ当てて、状態が変わった
ものだけを配る。規則そのものは ``test_playback.py``、ここは consumer を通した流れを確かめる。
"""

import asyncio
from dataclasses import replace

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator

from . import consumers, presence, repository
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .format import OP_ID_MAX_LENGTH
from .models import Room
from .playback import Playback

pytestmark = pytest.mark.django_db(transaction=True)

PLAYING = {"time": 12.5, "src": None, "paused": False, "rate": 1, "part_id": "1"}
PAUSED = {**PLAYING, "paused": True}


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


async def _create(communicator, **fields) -> dict:
    """新しい版の ``create``。プレイヤーの状態を付けて、タイムラインを始める。"""
    await communicator.send_json_to(
        {
            "action": "create",
            "user_name": "host",
            "part_id": "1",
            "title": "第1話",
            "option": PLAYING,
            "request_id": 1,
            **fields,
        }
    )
    created = await _recv_until(communicator, "create")
    await _drain(communicator)
    return created


async def _join(communicator, room_id: str, **fields) -> dict:
    await communicator.send_json_to(
        {
            "action": "join",
            "room_id": room_id,
            "user_name": "guest",
            "request_id": 1,
            **fields,
        }
    )
    joined = await _recv_until(communicator, "join")
    await _drain(communicator)
    return joined


async def _room(guests: int = 1):
    host = await _connect()
    created = await _create(host)
    joined = []
    for _ in range(guests):
        guest = await _connect()
        await _join(guest, created["room_id"])
        joined.append(guest)
    for communicator in (host, *joined):
        await _drain(communicator)
    return host, created, joined


async def _operate(communicator, operation: str, option: dict, **fields) -> None:
    await communicator.send_json_to(
        {
            "action": "video_operation",
            "operation": operation,
            "option": option,
            "request_id": 2,
            **fields,
        }
    )


async def _close(*communicators) -> None:
    for communicator in communicators:
        await communicator.disconnect()


@database_sync_to_async
def _stored_part_id(room_id: str) -> str:
    return Room.objects.get(room_id=room_id).part_id


# --- 入室 -----------------------------------------------------------------------


async def test_create_with_the_player_state_starts_the_timeline():
    host = await _connect()

    created = await _create(host)

    state = created["state"]
    assert state == {
        "rev": 1,
        "part_id": "1",
        "time": 12.5,
        "paused": False,
        "rate": 1.0,
        "at": state["at"],
    }
    # 起点は create が届いた時刻（ルームを作り終えた応答の時刻より前）。
    assert created["server_time"] - 5000 < state["at"] <= created["server_time"]
    await _close(host)


async def test_create_trusts_the_room_part_over_the_option():
    """``create`` の話は ``part_id``。``option`` の方が食い違っていても、そちらでは始めない。"""
    host = await _connect()

    created = await _create(host, option={**PLAYING, "part_id": "999"})

    assert created["state"]["part_id"] == "1"
    await _close(host)


async def test_create_without_the_player_state_has_no_timeline_yet():
    """旧版の ``create``。最初の操作かハートビートが届くまで、再生状態は無い。"""
    host = await _connect()

    created = await _create(host, option=None)
    guest = await _connect()
    joined = await _join(guest, created["room_id"])

    assert "state" not in created
    assert "state" not in joined
    assert isinstance(joined["server_time"], int)
    await _close(host, guest)


async def test_join_tells_the_current_state_without_asking_the_host():
    host, created, [guest] = await _room()
    await _operate(host, "pause", PAUSED, op_id="h1", base_rev=1)
    await _recv_until(host, "op_result")
    await _drain(guest)

    late = await _connect()
    joined = await _join(late, created["room_id"])

    assert joined["state"]["rev"] == 2
    assert joined["state"]["paused"] is True
    assert joined["server_time"] >= joined["state"]["at"]
    # ホストへの問い合わせ（sync_request）は飛んでいない。
    assert [m["action"] for m in await _drain(host)] == ["user_add", "user_list"]
    await _close(host, guest, late)


async def test_coming_back_after_a_drop_tells_the_current_state():
    """Pod の入れ替えで全員が入り直しても、応答だけで合わせ直せる。"""
    host, created, [guest] = await _room()
    token = (await _join(await _connect(), created["room_id"]))["resume_token"]

    back = await _connect()
    joined = await _join(back, created["room_id"], resume_token=token)

    assert joined["state"]["rev"] == 1
    assert isinstance(joined["server_time"], int)
    await _close(host, guest, back)


# --- 操作 -----------------------------------------------------------------------


async def test_an_operation_is_acknowledged_to_the_sender_and_sent_to_the_others():
    host, created, [guest] = await _room()

    await _operate(
        host, "pause", PAUSED, op_id="h1", base_rev=1, at=created["server_time"]
    )

    result = await host.receive_json_from()
    relayed = await guest.receive_json_from()
    assert result["action"] == "op_result"
    assert result["op_id"] == "h1"
    assert result["status"] == "applied"
    assert result["reason"] == ""
    assert result["state"]["rev"] == 2
    assert result["state"]["paused"] is True
    assert relayed["action"] == "video_operation"
    assert relayed["operation"] == "pause"
    assert relayed["op_id"] == "h1"
    assert relayed["state"] == result["state"]
    # これまでの形（旧版の拡張機能 · タイマー画面が読む）も同じ状態を表す。
    assert relayed["option"]["paused"] == "True"
    assert relayed["option"]["part_id"] == "1"
    assert await host.receive_nothing()
    await _close(host, guest)


async def test_an_echo_of_the_current_state_is_not_sent_to_anyone():
    """当てた操作を送り返してきても、状態が同じなら配らない（ループはここで止まる）。"""
    host, _, [guest, other] = await _room(guests=2)
    await _operate(host, "pause", PAUSED, op_id="h1", base_rev=1)
    await _recv_until(host, "op_result")
    await _recv_until(guest, "video_operation")
    await _recv_until(other, "video_operation")

    await _operate(guest, "pause", PAUSED, op_id="g1", base_rev=2)

    result = await guest.receive_json_from()
    assert (result["action"], result["status"]) == ("op_result", "noop")
    assert result["state"]["rev"] == 2
    assert await host.receive_nothing()
    assert await other.receive_nothing()
    await _close(host, guest, other)


async def test_an_echo_from_an_old_extension_is_not_sent_either():
    """旧版は ``op_id`` を付けない。結果は返さず、反響も配らない。"""
    host, _, [guest] = await _room()
    await _operate(host, "pause", PAUSED)
    relayed = await _recv_until(guest, "video_operation")
    assert "op_id" not in relayed

    await _operate(guest, "pause", PAUSED)
    await _operate(guest, "seek", PAUSED)

    # 同じ接続のメッセージは順に処理されるので、応答が返れば上の処理は終わっている。
    await guest.send_json_to({"action": "user_list", "request_id": 3})
    await _recv_until(guest, "user_list")
    assert await host.receive_nothing()
    assert await guest.receive_nothing()
    await _close(host, guest)


async def test_one_way_rejects_a_guest_and_tells_why():
    host, _, [guest] = await _room()
    await host.send_json_to(
        {"action": "update_setting", "one_way": True, "request_id": 2}
    )
    await _recv_until(guest, "room_setting")
    await _drain(host)

    await _operate(guest, "pause", PAUSED, op_id="g1", base_rev=1)

    result = await guest.receive_json_from()
    assert (result["status"], result["reason"]) == ("rejected", "one_way")
    assert result["state"]["paused"] is False
    assert await host.receive_nothing()
    await _close(host, guest)


async def test_the_heartbeat_is_relayed_without_changing_the_state():
    host, _, [guest] = await _room()

    await _operate(host, "sync", {**PLAYING, "time": 500}, op_id="h1", base_rev=1)

    relayed = await guest.receive_json_from()
    assert relayed["operation"] == "sync"
    assert relayed["state"]["rev"] == 1
    # 配る位置はホストの値ではなく、タイムラインの今の位置。
    assert 12.5 <= relayed["option"]["time"] < 60
    assert (await host.receive_json_from())["status"] == "applied"
    await _close(host, guest)


async def test_a_heartbeat_that_crossed_an_operation_is_dropped():
    """ゲストが止めたのと行き違ったハートビートで、再生に戻さない。"""
    host, _, [guest] = await _room()
    await _operate(guest, "pause", PAUSED, op_id="g1", base_rev=1)
    await _recv_until(guest, "op_result")
    await _recv_until(host, "video_operation")

    await _operate(host, "sync", PLAYING, op_id="h1", base_rev=1)

    result = await host.receive_json_from()
    assert (result["status"], result["reason"]) == ("rejected", "stale")
    assert result["state"]["paused"] is True
    assert await guest.receive_nothing()
    await _close(host, guest)


async def test_a_heartbeat_from_a_guest_is_dropped():
    host, _, [guest] = await _room()

    await _operate(guest, "sync", {**PLAYING, "time": 900}, op_id="g1", base_rev=1)

    result = await guest.receive_json_from()
    assert (result["status"], result["reason"]) == ("rejected", "not_host")
    assert await host.receive_nothing()
    await _close(host, guest)


# --- 話の切り替え ---------------------------------------------------------------


async def test_the_first_to_load_the_next_episode_moves_the_room():
    host, created, [first, second] = await _room(guests=2)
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
    # 同じ話へ移り終えた 2 人目は、もう移っているので何も起こさない。
    await _operate(
        second, "loaded", next_episode, op_id="b1", base_rev=1, from_part_id="1"
    )
    followed = await _recv_until(second, "op_result")

    assert moved["status"] == "applied"
    assert moved["state"]["part_id"] == "2"
    assert followed["status"] == "noop"
    relayed = await host.receive_json_from()
    assert relayed["state"] == moved["state"]
    assert relayed["title"] == "第2話"
    assert await host.receive_nothing()
    assert await _stored_part_id(created["room_id"]) == "2"
    await _close(host, first, second)


async def test_a_late_move_from_the_previous_episode_does_not_pull_the_room_back():
    """別々の話へ同時に移った · 前の話から遅れて自動で進んだ、でルームを引き戻さない。"""
    host, created, [first, late] = await _room(guests=2)
    await _operate(
        first,
        "loaded",
        {**PLAYING, "part_id": "2"},
        op_id="a1",
        base_rev=1,
        from_part_id="1",
    )
    await _recv_until(first, "op_result")
    await _drain(host)
    await _drain(late)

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
    assert await host.receive_nothing()
    assert await _stored_part_id(created["room_id"]) == "2"
    await _close(host, first, late)


async def test_an_operation_from_another_episode_does_not_touch_the_room():
    host, created, [guest] = await _room()

    await _operate(guest, "pause", {**PAUSED, "part_id": "7"}, op_id="g1", base_rev=1)

    result = await guest.receive_json_from()
    assert (result["status"], result["reason"]) == ("rejected", "part_mismatch")
    assert await host.receive_nothing()
    assert await _stored_part_id(created["room_id"]) == "1"
    await _close(host, guest)


async def test_the_first_to_finish_the_video_stops_the_timeline_at_its_end():
    """サーバーは動画の長さを知らない。見終えた人の ``ended`` で、タイムラインを終わりで止める。"""
    host, created, [guest, other] = await _room(guests=2)
    # サーバーの時計でいまの位置（作ってから数十 ms しか経っていない）の少し先で、動画が終わった。
    finished = {**PAUSED, "time": 12.9}

    await _operate(guest, "ended", finished, op_id="e1", base_rev=1)
    result = await guest.receive_json_from()
    await _operate(other, "ended", finished, op_id="e2", base_rev=1)
    late = await _recv_until(other, "op_result")

    assert result["status"] == "applied"
    assert result["state"]["paused"] is True
    assert result["state"]["time"] == 12.9
    # サーバーだけが使う値（状態が変わったサーバー時刻）は配らない。
    assert set(result["state"]) == set(created["state"])
    stopped = await _recv_until(host, "video_operation")
    assert stopped["operation"] == "ended"
    assert stopped["option"]["paused"] == "True"
    # 続けて見終えた人の分は、もう止まっているので配らない。
    assert late["status"] == "noop"
    assert await host.receive_nothing()
    await _close(host, guest, other)


async def _old_host_room():
    """旧版のホスト（``base_rev`` を送らない）と、新しい版のゲストのルーム。"""
    host = await _connect()
    created = await _create(host)
    guest = await _connect()
    await _join(guest, created["room_id"])
    await _drain(host)
    return host, created, guest


async def test_an_old_host_still_on_the_previous_episode_does_not_pull_the_room_back():
    """新しい版のゲストが先に見終えて次の話へ移した後、まだ前の話にいる旧版のホストの報告が届く。"""
    host, created, guest = await _old_host_room()
    await _operate(
        guest,
        "loaded",
        {**PLAYING, "part_id": "2", "time": 0.0},
        op_id="g1",
        base_rev=1,
        from_part_id="1",
    )
    moved = await _recv_until(guest, "op_result")
    assert moved["state"]["part_id"] == "2"
    await _drain(host)

    # 前の話の終わり際の、定期報告と停止（状態が変わってから 2 秒より後に届いたものとする）。
    _age_the_last_change(created["room_id"])
    await _operate(host, "sync", {**PLAYING, "time": 1430.0})
    await _operate(host, "pause", {**PAUSED, "time": 1431.0})
    await _drain(guest)

    assert await _stored_part_id(created["room_id"]) == "2"
    state, _ = presence.read_playback(created["room_id"])
    assert (state.part_id, state.rev) == ("2", moved["state"]["rev"])

    # 旧版のホストも次の話を読み込んだ。同じ話なので、ルームは動かない。
    await _operate(host, "loaded", {**PAUSED, "part_id": "2", "time": 0.0})
    await host.send_json_to({"action": "user_list", "request_id": 3})
    await _recv_until(host, "user_list")
    assert presence.read_playback(created["room_id"])[0].rev == moved["state"]["rev"]
    await _close(host, guest)


def _age_the_last_change(room_id: str) -> None:
    """状態が変わった時刻（``changed``）を、旧版のハートビートを捨てる窓より前へずらす。"""
    key = presence._playback(room_id)
    state = Playback.loads(presence._client().get(key))
    assert state is not None
    presence._client().set(key, replace(state, changed=0).dumps())


async def test_an_old_guest_on_another_episode_is_relayed_without_moving_the_room():
    """旧版の DMM TV はゲストが話を変えると、``loaded`` に続けて自分の位置（``seek``）を送る。

    旧版どうしはこれを見て追従するので、これまでどおり送り主の値のまま配る。ルームの状態は
    ホストが移るまで動かさない（新しい版は ``rev`` の進まない配信では動かない）。
    """
    host, created, [guest] = await _room()
    moved = {**PLAYING, "part_id": "2", "time": 720.0}

    await _operate(guest, "loaded", {**moved, "time": 0.0})
    await _operate(guest, "seek", moved)

    loaded = await _recv_until(host, "video_operation")
    seek = await _recv_until(host, "video_operation")
    assert (loaded["operation"], seek["operation"]) == ("loaded", "seek")
    assert seek["option"]["part_id"] == "2"
    assert seek["option"]["time"] == 720.0
    assert seek["state"]["part_id"] == "1"
    assert seek["state"]["rev"] == created["state"]["rev"]
    assert await _stored_part_id(created["room_id"]) == "1"
    await _close(host, guest)


async def test_a_move_hint_reaches_those_on_the_same_episode():
    """dアニメストアの「次の話」。状態は変えずに配り、移った先は ``loaded`` で決まる。"""
    host, _, [guest] = await _room()

    await _operate(host, "next", PLAYING, op_id="h1", base_rev=1)

    relayed = await guest.receive_json_from()
    assert relayed["operation"] == "next"
    assert relayed["option"]["part_id"] == "1"
    assert relayed["state"]["rev"] == 1
    await _close(host, guest)


async def test_a_move_hint_from_another_episode_is_relayed_too():
    """「次の話」を続けて押した人の 2 回目は、ルームがまだ移り終えていない話から届く。

    当てるかどうかは受け手が自分のいる話で決めるので、サーバーは捨てずに配る。状態は変えない。
    """
    host, created, [guest] = await _room()

    await _operate(guest, "next", {**PLAYING, "part_id": "2"}, op_id="h2", base_rev=1)

    result = await guest.receive_json_from()
    assert result["status"] == "applied"
    relayed = await host.receive_json_from()
    assert relayed["operation"] == "next"
    assert relayed["option"]["part_id"] == "2"
    assert relayed["state"]["part_id"] == "1"
    assert await _stored_part_id(created["room_id"]) == "1"
    await _close(host, guest)


async def test_the_stored_episode_follows_the_timeline_whatever_the_write_order():
    """話を移す操作は別々の接続から届く。行へ書くのが遅れた接続が、前の話で上書きしない。"""
    host, created, [first, second] = await _room(guests=2)
    await _operate(
        first,
        "loaded",
        {**PLAYING, "part_id": "2"},
        op_id="a1",
        base_rev=1,
        from_part_id="1",
    )
    await _recv_until(first, "op_result")
    await _operate(
        second,
        "loaded",
        {**PLAYING, "part_id": "3"},
        op_id="b1",
        base_rev=2,
        from_part_id="2",
    )
    await _recv_until(second, "op_result")
    await second.send_json_to({"action": "user_list", "request_id": 3})
    await _recv_until(second, "user_list")
    assert await _stored_part_id(created["room_id"]) == "3"

    # 1 つ目の操作を受けた接続の書き込みが、ここで遅れて走った。
    room = await database_sync_to_async(Room.objects.get)(room_id=created["room_id"])
    await repository.follow_part(room)

    assert await _stored_part_id(created["room_id"]) == "3"
    assert presence.state(room.room_id, "nobody")[1] == "3"
    await _close(host, first, second)


async def test_the_stored_episode_is_left_alone_while_there_is_no_timeline():
    """旧版のホストが作ったばかりのルーム（再生状態がまだ無い）では、行の話を書き換えない。"""
    host = await _connect()
    created = await _create(host, option=None)
    assert "state" not in created
    room = await database_sync_to_async(Room.objects.get)(room_id=created["room_id"])

    await repository.follow_part(room)

    assert await _stored_part_id(created["room_id"]) == "1"
    await _close(host)


async def test_the_timeline_starts_when_the_create_arrived_not_when_the_room_was_ready(
    monkeypatch,
):
    """作った人の状態は送った時点のもの。ルームを作る処理に掛かった時間の分だけ遅らせない。"""
    add_user = repository.add_user

    async def slow_add_user(*args, **kwargs):
        # DB の書き込みが遅い（Raspberry Pi の上の PostgreSQL）。
        await asyncio.sleep(0.4)
        return await add_user(*args, **kwargs)

    monkeypatch.setattr(repository, "add_user", slow_add_user)
    host = await _connect()

    created = await _create(host)

    assert created["server_time"] - created["state"]["at"] >= 400
    await _close(host)


async def test_dmm_tv_moves_the_room_the_same_way():
    host = await _connect(DmmPartyConsumer, "/dmm-tv/party/")
    created = await _create(
        host, part_id="season1/content1", option={**PLAYING, "part_id": "x"}
    )
    assert created["state"]["part_id"] == "season1/content1"

    await _operate(
        host,
        "loaded",
        {**PLAYING, "part_id": "season1/content2"},
        op_id="h1",
        base_rev=1,
        from_part_id="season1/content1",
    )
    await _recv_until(host, "op_result")
    await host.send_json_to({"action": "user_list", "request_id": 3})
    await _recv_until(host, "user_list")

    assert await _stored_part_id(created["room_id"]) == "season1/content2"
    await _close(host)


# --- 問い合わせ -----------------------------------------------------------------


async def test_sync_request_is_answered_from_the_stored_state():
    """ホストには聞かない。全員が同時に聞いても、ホストの送信は増えない。"""
    host, _, [guest] = await _room()

    await guest.send_json_to({"action": "sync_request", "request_id": 2})

    response = await guest.receive_json_from()
    assert response["action"] == "sync_response"
    assert response["state"]["rev"] == 1
    assert response["option"]["paused"] == "False"
    assert response["option"]["rate"] == "1"
    assert response["option"]["part_id"] == "1"
    assert response["option"]["time"] >= 12.5
    assert await host.receive_nothing()
    await _close(host, guest)


async def test_ping_returns_the_server_time_and_the_current_rev():
    host, created, [guest] = await _room()
    await _operate(host, "pause", PAUSED, op_id="h1", base_rev=1)
    await _recv_until(guest, "video_operation")

    await guest.send_json_to({"action": "ping", "client_time": 1234.5, "request_id": 2})

    pong = await guest.receive_json_from()
    assert pong["action"] == "pong"
    assert pong["client_time"] == 1234.5
    assert pong["server_time"] >= created["server_time"]
    assert pong["rev"] == 2
    await _drain(host)
    assert await host.receive_nothing()
    await _close(host, guest)


@pytest.mark.parametrize("client_time", ["soon", None, True, [1], 1e400, 10**400])
async def test_ping_with_an_unreadable_time_is_still_answered(client_time):
    host = await _connect()
    await _create(host, option=None)

    await host.send_json_to(
        {"action": "ping", "client_time": client_time, "request_id": 2}
    )

    pong = await host.receive_json_from()
    assert pong["client_time"] == 0
    assert pong["rev"] == 0
    await _close(host)


async def test_a_spectator_is_told_the_current_playback():
    """タイマー画面は、最初の操作を待たずに今の位置から数え始める。"""
    host = await _connect()
    created = await _create(host)
    spectator = await _connect()

    await spectator.send_json_to(
        {"action": "spectate", "room_id": created["room_id"], "request_id": 1}
    )

    ack = await _recv_until(spectator, "spectate")
    assert ack["part_id"] == "1"
    assert ack["title"] == "第1話"
    assert ack["option"]["paused"] == "False"
    assert ack["option"]["time"] >= 12.5
    await _close(host, spectator)


async def test_a_spectator_of_a_room_without_a_timeline_gets_no_playback():
    host = await _connect()
    created = await _create(host, option=None)
    spectator = await _connect()

    await spectator.send_json_to(
        {"action": "spectate", "room_id": created["room_id"], "request_id": 1}
    )

    ack = await _recv_until(spectator, "spectate")
    assert "option" not in ack
    assert ack["title"] == "第1話"
    await _close(host, spectator)


# --- 入力 -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "fields",
    [
        {"base_rev": "one"},
        {"base_rev": -1},
        {"base_rev": True},
        {"base_rev": 1.5},
        {"at": "now"},
        {"at": 1e400},
        {"op_id": 12},
        {"op_id": ""},
        {"from_part_id": 3},
    ],
    ids=str,
)
async def test_unreadable_sync_fields_are_treated_as_absent(fields):
    """壊れた値で接続を切らない（操作そのものは読めている）。"""
    host, _, [guest] = await _room()

    await _operate(host, "pause", PAUSED, **fields)

    relayed = await guest.receive_json_from()
    assert relayed["state"]["paused"] is True
    await _close(host, guest)


async def test_a_long_op_id_is_clipped():
    host, _, [guest] = await _room()

    await _operate(host, "pause", PAUSED, op_id="x" * 1000, base_rev=1)

    result = await host.receive_json_from()
    assert result["op_id"] == "x" * OP_ID_MAX_LENGTH
    assert (await guest.receive_json_from())["op_id"] == "x" * OP_ID_MAX_LENGTH
    await _close(host, guest)


async def test_closing_the_room_forgets_the_timeline():
    host = await _connect()
    created = await _create(host)
    assert presence.read_playback(created["room_id"])[0] is not None

    await host.send_json_to({"action": "delete_room", "request_id": 2})
    await _recv_until(host, "server_message")

    assert presence.read_playback(created["room_id"])[0] is None
    await _close(host)
