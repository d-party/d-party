"""切断された参加者の離席と再接続（Pod の入れ替え · 回線の瞬断）。WebSocket から見た約束。

自分から去ったのではない切断では、参加者をすぐには退室させず、``AWAY_GRACE_SECONDS`` の間は
戻りを待つ。戻ってきたら同じ参加者として続け、戻らなければ掃除（``sweep_away``）が退室させる。
入室のときのホストの決め方（``ensure_host``）もここで確かめる。

在室情報の Redis 上の操作（WATCH / MULTI の競合 · 期限）は ``test_presence.py``、壊れたフレームの
受け止め方は ``test_malformed_frames.py``、想定外の例外（1011）のログと猶予の後の退室は ``test_error_logs.py``
が受け持つ。ここ（``TestDisconnect``）は、切れ方ごとに即退室か離席かを分けるところだけを持つ。
"""

import asyncio
import datetime
import json
import logging

import pytest
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer

from . import consumers, presence, repository
from .consumers import (
    CLOSE_INTERNAL_ERROR,
    CLOSE_NORMAL,
    CLOSE_POLICY_VIOLATION,
    CLOSE_SUPERSEDED,
    AnimePartyConsumer,
    sweep_away,
)
from .entries import entries_total
from .factories import CREATE_OPTION, stored_room
from .models import Room
from .testing import (
    EACH_SERVICE,
    SERVER_RESTART,
    connect,
    create,
    disconnect,
    drain,
    events,
    is_alive,
    join,
    recv_all,
    recv_until,
    room_with_guests,
    send_action,
    spectate,
)

pytestmark = pytest.mark.django_db(transaction=True)

ABNORMAL = 1006
HOST_CHANGE = {"action": "server_message", "message_type": "host_change"}


def _names(room_id: str) -> list[str]:
    """在室者の名前（入室順）。離席している人も含む。"""
    return [user["user_name"] for user in presence.list_members(room_id)]


def _server_messages(messages: list[dict]) -> list[dict]:
    """``messages`` のうち ``server_message``（``host_change`` · ``room_deleted`` など）。"""
    return [message for message in messages if message["action"] == "server_message"]


def _logged(caplog) -> str:
    """記録されたログを、``extra`` の値まで含めて 1 つの文字列にする。"""
    return "\n".join(str(vars(record)) for record in caplog.records)


def _away_entries() -> list[tuple[str, str]]:
    """期限を問わず、戻りを待っている離席者。``(room_id, user_id)``。"""
    return presence.expired_away(float("inf"))


# --- 接続の終わり方（``(接続, close code)`` を受け取る） -----------------------


async def _closed_by_client(member, code: int) -> None:
    """クライアント（拡張機能 · ブラウザ · 回線）が ``code`` で閉じる。"""
    await member.disconnect(code=code)


async def _sends_leave(member, code: int) -> None:
    """``leave`` を送り、サーバーに閉じられる。"""
    await send_action(member, "leave")
    assert await member.receive_output() == {"type": "websocket.close", "code": code}


async def _sends_an_invalid_message(member, code: int) -> None:
    """検証できないメッセージ（``option`` の無い ``video_operation``）を送り、サーバーに閉じられる。"""
    await send_action(member, "video_operation", operation="pause")
    assert await member.receive_output() == {"type": "websocket.close", "code": code}


async def _hits_a_server_error(member, code: int) -> None:
    """サーバーの不具合（想定外の例外）に当たり、サーバーに閉じられる。"""

    async def broken(self, **payload):
        raise RuntimeError("boom")

    # conftest の差し替えまで戻さないよう、テストの monkeypatch とは別に戻す。
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(AnimePartyConsumer, "ping", broken)
        await send_action(member, "ping")
        assert await member.receive_output() == {
            "type": "websocket.close",
            "code": code,
        }


class TestDisconnect:
    """切れ方で、即退室か離席かが決まる。

    自分から去った（1000 · 1001 · 1005 · ``leave``）と検証エラー（1008）は即退室。それ以外の切断と
    こちらの不具合（1011）は離席にして、在室者のまま戻りを待つ。
    """

    @pytest.mark.parametrize(
        ("end", "code"),
        [
            pytest.param(_sends_leave, CLOSE_NORMAL, id="leave-action"),
            pytest.param(_closed_by_client, 1000, id="closed-1000"),
            pytest.param(_closed_by_client, 1001, id="going-away-1001"),
            pytest.param(_closed_by_client, 1005, id="no-code-1005"),
            pytest.param(
                _sends_an_invalid_message,
                CLOSE_POLICY_VIOLATION,
                id="invalid-message-1008",
            ),
        ],
    )
    async def test_a_member_who_departs_leaves_at_once(self, end, code, caplog):
        """自分から去った · 検証エラーで閉じられた参加者は、猶予を待たずに退室する。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]

        await end(party.guests[0], code)

        left = await recv_until(party.host, "leave")
        assert left["user"]["user_id"] == guest_id
        assert _names(party.room_id) == ["host"]
        assert _away_entries() == []
        (record,) = events(caplog, "user_left")
        assert (record.user_id, record.close_code) == (guest_id, code)
        assert events(caplog, "user_away") == []
        await party.close()

    @pytest.mark.parametrize(
        ("end", "code"),
        [
            pytest.param(_closed_by_client, SERVER_RESTART, id="server-restart-1012"),
            pytest.param(_closed_by_client, ABNORMAL, id="abnormal-1006"),
            pytest.param(_hits_a_server_error, CLOSE_INTERNAL_ERROR, id="error-1011"),
        ],
    )
    async def test_a_member_dropped_otherwise_is_made_away(self, end, code, caplog):
        """それ以外の切れ方では離席にする。一覧に残り、ほかの人へは何も配らない。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]

        await end(party.guests[0], code)

        # 切断の処理は終わっている（disconnect は consumer の終わりを、close は後始末の後を待つ）。
        assert await drain(party.host) == []
        assert _names(party.room_id) == ["host", "guest"]
        assert _away_entries() == [(party.room_id, guest_id)]
        (record,) = events(caplog, "user_away")
        assert (record.user_id, record.close_code) == (guest_id, code)
        assert events(caplog, "user_left") == []
        await party.close()

    async def test_a_spectator_dropped_by_the_server_is_not_made_away(self, caplog):
        """観覧の接続は在室者ではないので、切れ方によらず離席にしない。"""
        caplog.set_level(logging.INFO)
        host = await connect()
        created = await create(host)
        viewer = await connect()
        await spectate(viewer, created["room_id"])

        await viewer.disconnect(code=SERVER_RESTART)

        assert events(caplog, "user_away") == []
        assert len(events(caplog, "spectator_left")) == 1
        assert _away_entries() == []
        await host.disconnect()


class TestResume:
    """戻った参加者は、``resume_token`` で同じ参加者として続ける。

    トークンが合わない · 猶予が切れて退室した後は、弾かずに新しい参加者として入れる。
    """

    async def test_the_resume_token_goes_only_to_its_owner(self, caplog):
        """``resume_token`` は本人への応答にだけ載り、ほかの人へ配るもの · ログには載らない。"""
        caplog.set_level(logging.INFO)
        host = await connect()
        await send_action(
            host,
            "create",
            request_id=1,
            option=CREATE_OPTION,
            user_name="host",
            part_id="1",
        )
        to_host = await recv_all(host, "create", "user_list", "room_setting")
        (created,) = [message for message in to_host if message["action"] == "create"]
        guest = await connect()
        joined = await join(guest, created["room_id"], keep_rest=True)
        to_guest = await recv_all(guest, "user_list", "room_setting")
        to_host += await recv_all(host, "user_add", "user_list")

        for reply in (created, joined):
            assert reply["resume_token"].startswith(reply["user"]["user_id"] + ".")
        assert created["resume_token"] != joined["resume_token"]
        others = [message for message in to_host if message is not created]
        others += to_guest
        # トークンは乱数なので、どこかの値に載れば文字列に現れる。
        for token in (created["resume_token"], joined["resume_token"]):
            assert token not in str(others)
            assert token not in _logged(caplog)
        await disconnect(host, guest)

    @EACH_SERVICE
    async def test_a_dropped_host_comes_back_as_the_same_host(self, consumer, caplog):
        """切れたホストは、猶予の間に戻れば同じ参加者（user_id · 名前 · ホスト · 入室順）として続ける。

        ほかの人から見るとずっと在室していたので、離席の間も戻ったときも何も配らず、入室数にも
        数えない。
        """
        caplog.set_level(logging.INFO)
        party = await room_with_guests(consumer=consumer)
        host_user, guest = party.created["user"], party.guests[0]
        # 入室数は全期間で数える。
        entries = await database_sync_to_async(entries_total)(datetime.date.min)

        await party.host.disconnect(code=SERVER_RESTART)

        assert await drain(guest) == []
        assert presence.state(party.room_id, host_user["user_id"])[0] is True

        back = await connect(consumer)
        resumed = await join(
            back,
            party.room_id,
            keep_rest=True,
            user_name="ignored",
            resume_token=party.created["resume_token"],
        )
        rest = [await back.receive_json_from() for _ in range(2)]

        assert resumed["user"] == host_user
        assert resumed["resume_token"] == party.created["resume_token"]
        assert [message["action"] for message in rest] == ["user_list", "room_setting"]
        assert [user["user_name"] for user in rest[0]["user_list"]] == ["host", "guest"]
        # room_setting は戻る処理の最後の応答なので、ここまでに配るものがあれば届いている。
        assert await drain(guest) == []
        assert await database_sync_to_async(entries_total)(datetime.date.min) == entries
        assert [r.user_id for r in events(caplog, "user_resumed")] == [
            host_user["user_id"]
        ]
        assert _away_entries() == []
        # 戻った後は、ホストとして動ける（ルーム設定はホストだけが変えられる）。
        await send_action(back, "update_setting", one_way=True)
        assert (await recv_until(guest, "room_setting"))["one_way"] is True
        await disconnect(back, guest)

    @pytest.mark.parametrize(
        "token",
        [
            # 文字列でない値は無いものとして読む（読み方は test_input_limits.py）。
            pytest.param(None, id="unreadable"),
            pytest.param("{guest}.wrong", id="right-user-wrong-secret"),
        ],
    )
    async def test_a_wrong_resume_token_enters_as_a_new_member(self, token):
        """合わない · 読めないトークンの ``join`` は、弾かずに新しい参加者として入れる。

        トークンの持ち主と同じ ``user_id`` を名乗っても、持ち主の接続は取って代わられない。
        """
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]
        if isinstance(token, str):
            token = token.format(guest=guest_id)
        newcomer = await connect()

        joined = await join(
            newcomer, party.room_id, user_name="new", resume_token=token
        )

        assert joined["user"]["user_id"] not in {
            party.created["user"]["user_id"],
            guest_id,
        }
        assert joined["user"]["is_host"] is False
        assert (await recv_until(party.host, "user_add"))["user"] == joined["user"]
        # 本来の持ち主は閉じられず（4001 で閉じられていたら receive_json_from が落ちる）、在室のまま。
        await recv_all(party.guests[0], "user_add", "user_list")
        assert _names(party.room_id) == ["host", "guest", "new"]
        await disconnect(*party.members, newcomer)

    async def test_a_member_who_comes_back_after_the_sweep_enters_as_a_new_member(
        self, monkeypatch
    ):
        """掃除で退室した後のトークンでは戻れず、新しい参加者として入る（ほかの人へ入室を配る）。"""
        party = await room_with_guests()
        guest_user = party.joined[0]["user"]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        await party.guests[0].disconnect(code=SERVER_RESTART)
        await sweep_away()
        await recv_until(party.host, "leave")

        back = await connect()
        again = await join(
            back,
            party.room_id,
            user_name="guest",
            resume_token=party.joined[0]["resume_token"],
        )

        assert again["user"]["user_id"] != guest_user["user_id"]
        assert again["resume_token"] != party.joined[0]["resume_token"]
        assert (await recv_until(party.host, "user_add"))["user"] == again["user"]
        await disconnect(party.host, back)


class TestConnectionReplaced:
    """在室者ごとの今の接続。古い接続の遅れた後始末は、戻った参加者に触らない。"""

    async def test_a_resume_before_the_server_notices_the_drop_replaces_the_connection(
        self, caplog
    ):
        """古い接続がまだ生きているうちに戻ったら、古い方を 4001 で閉じさせ、後始末はさせない。

        回線が切れても、サーバーが古い接続の切断に気付く前に再接続が来る。
        """
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest = party.guests[0]

        back = await connect()
        resumed = await join(
            back, party.room_id, resume_token=party.joined[0]["resume_token"]
        )

        assert resumed["user"] == party.joined[0]["user"]
        assert await guest.receive_output() == {
            "type": "websocket.close",
            "code": CLOSE_SUPERSEDED,
        }
        await guest.disconnect(code=ABNORMAL)
        assert _names(party.room_id) == ["host", "guest"]
        assert await drain(party.host) == []
        assert events(caplog, "user_away") == []
        assert events(caplog, "user_left") == []
        # 配信は新しい接続に届く。
        await send_action(party.host, "reaction", reaction_type="smile")
        assert (await recv_until(back, "reaction"))["reaction_type"] == "smile"
        await disconnect(party.host, back)

    @pytest.mark.parametrize(
        ("end", "code"),
        [
            pytest.param(_sends_leave, CLOSE_NORMAL, id="leave-action"),
            pytest.param(_closed_by_client, 1000, id="closed-1000"),
            pytest.param(_closed_by_client, ABNORMAL, id="dropped-1006"),
        ],
    )
    async def test_the_old_connection_ending_late_leaves_the_member_alone(
        self, end, code, caplog
    ):
        """取って代わられたと知る前に古い接続が終わっても、戻った参加者を退室にも離席にもしない。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        # 新しい接続が在室を引き継いだ（古い接続への知らせはまだ届いていない）。
        assert presence.resume(
            party.room_id, party.joined[0]["resume_token"], "new-connection"
        )

        await end(party.guests[0], code)

        assert _names(party.room_id) == ["host", "guest"]
        assert await drain(party.host) == []
        assert _away_entries() == []
        assert events(caplog, "user_left") == []
        assert events(caplog, "user_away") == []
        await party.close()

    async def test_a_connection_that_already_left_ignores_being_superseded(self):
        """自分で退室した後に届いた ``superseded`` では、閉じ直さない。

        退室と、同じ参加者の再接続が行き違ったとき。接続の channel 名は在室情報から引く。
        """
        party = await room_with_guests()
        guest = party.guests[0]
        profile = presence._client().hget(
            presence._members(party.room_id), party.joined[0]["user"]["user_id"]
        )
        conn = json.loads(profile)["conn"]
        await send_action(guest, "leave")
        assert (await guest.receive_output())["type"] == "websocket.close"

        await get_channel_layer().send(conn, {"type": "superseded"})

        assert await guest.receive_nothing()
        await party.close()


class TestHostOnEntry:
    """入室のたびに ``ensure_host`` でホストを確かめ、ホストが 2 人にもいなくもならないようにする。

    ホストが離席中なら決めない。ホストがいなければ委譲と同じ規則（最も早く入った、離席していない人）で
    決め、ほかの人が選ばれたらその人へ ``host_change`` を送る。入った本人が選ばれたら、``join`` の応答の
    ``is_host`` だけで伝える。
    """

    async def test_someone_entering_while_the_host_is_away_does_not_become_the_host(
        self, monkeypatch, caplog
    ):
        """ホストが離席している間に入った人はホストにならない。委譲は猶予が切れたとき、先にいた人へ。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest = party.guests[0]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        await party.host.disconnect(code=SERVER_RESTART)

        late = await connect()
        late_joined = await join(late, party.room_id, user_name="late")

        assert late_joined["user"]["is_host"] is False
        assert presence.state(party.room_id, party.created["user"]["user_id"])[0]
        assert events(caplog, "host_changed") == []
        assert _server_messages(await drain(guest)) == []

        await sweep_away()

        assert _server_messages(await drain(guest)) == [HOST_CHANGE]
        assert _server_messages(await drain(late)) == []
        assert presence.state(party.room_id, party.joined[0]["user"]["user_id"])[0]
        await disconnect(guest, late)

    async def test_whoever_enters_a_room_left_without_a_host_becomes_the_host(
        self, caplog
    ):
        """全員が抜けたルームへ猶予の間に入った人がホストになる。本人へは ``is_host`` だけで伝える。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        await party.close()
        # 抜けるときの委譲（ホスト → ゲスト）の記録は数えない。
        caplog.clear()

        first = await connect()
        joined = await join(first, party.room_id, user_name="first", keep_rest=True)
        to_first = await recv_all(first, "user_list", "room_setting")
        to_first += await drain(first)

        assert joined["user"]["is_host"] is True
        assert _server_messages(to_first) == []
        assert len(events(caplog, "host_changed")) == 1
        # 次に入った人はホストにならず、どちらにも host_change は届かない。
        second = await connect()
        second_joined = await join(second, party.room_id, user_name="second")
        assert second_joined["user"]["is_host"] is False
        assert _server_messages(await drain(second)) == []
        assert _server_messages(await drain(first)) == []
        assert len(events(caplog, "host_changed")) == 1
        await disconnect(first, second)

    async def test_someone_entering_before_the_host_is_handed_over_does_not_become_a_host(
        self, caplog
    ):
        """ホストが抜けてから委譲されるまでの間に入った人は、ホストにならない。

        委譲と同じ人（最も早く入った人）が選ばれ、その人にだけ ``host_change`` が届く。
        """
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest = party.guests[0]
        presence.remove_member(party.room_id, party.created["user"]["user_id"])

        late = await connect()
        late_joined = await join(late, party.room_id, user_name="late")

        assert late_joined["user"]["is_host"] is False
        assert presence.state(party.room_id, party.joined[0]["user"]["user_id"])[0]
        assert _server_messages(await drain(guest)) == [HOST_CHANGE]
        assert _server_messages(await drain(late)) == []
        # 抜けた（ことにした）元のホストの接続へも届かない。
        assert _server_messages(await drain(party.host)) == []
        assert len(events(caplog, "host_changed")) == 1
        await disconnect(*party.members, late)

    async def test_someone_chosen_as_the_host_by_another_connection_is_told(
        self, monkeypatch
    ):
        """別の接続にホストに選ばれていた人にも、``join`` の応答の ``is_host`` で伝える。

        同時に入った人や委譲が、先にこの人を選んでいることがある。応答は入室したときの値ではなく、
        ``ensure_host`` の後に Redis から読み直した値で作る。
        """
        party = await room_with_guests()
        await party.close()

        async def chosen_elsewhere(room):
            # 入室してから自分で確かめるまでの間に、別の接続がこの人をホストに決めた。
            assert presence.ensure_host(room.room_id) is not None

        monkeypatch.setattr(repository, "ensure_host", chosen_elsewhere)
        first = await connect()
        joined = await join(first, party.room_id, user_name="first")

        assert joined["user"]["is_host"] is True
        await first.disconnect()

    async def test_two_entering_an_empty_room_at_once_make_only_one_host(self):
        """全員が抜けたルームへ 2 人が同時に入っても、ホストは 1 人で、2 人の応答もそれと合う。"""
        party = await room_with_guests()
        await party.close()
        entering = {"first": await connect(), "second": await connect()}

        # 2 つの join を送ってから応答を待つ（サーバーでは 2 つの接続の入室が並んで進む）。
        for name, communicator in entering.items():
            await send_action(
                communicator,
                "join",
                request_id=1,
                room_id=party.room_id,
                user_name=name,
            )
        joined = [await recv_until(c, "join") for c in entering.values()]

        told = [
            reply["user"]["user_id"] for reply in joined if reply["user"]["is_host"]
        ]
        listed = [
            user["user_id"]
            for user in presence.list_members(party.room_id)
            if user["is_host"]
        ]
        assert len(told) == 1
        assert listed == told
        await disconnect(*entering.values())


class TestFailureWhileEntering:
    """入室した接続は、在室者になったらすぐルームへ結び付ける。その先で失敗しても在室者が宙に浮かない。"""

    async def test_a_room_lost_while_entering_is_closed(self, monkeypatch):
        """入室の途中で在室情報が消えたら、ルームを閉じて ``room_deleted`` を配る。"""
        party = await room_with_guests()

        async def lost(room):
            presence.close_room(room.room_id)

        monkeypatch.setattr(repository, "ensure_host", lost)
        late = await connect()
        await send_action(
            late, "join", request_id=1, room_id=party.room_id, user_name="late"
        )

        deleted = await recv_until(party.host, "server_message")
        assert deleted["message_type"] == "room_deleted"
        assert not await is_alive(party.room_id)
        await disconnect(*party.members, late)

    async def test_a_failure_after_entering_leaves_the_member_away(self, monkeypatch):
        """入室の途中の不具合（1011）で閉じた人は離席として残り、戻らなければ掃除で退室する。"""
        party = await room_with_guests()
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        async def broken(room):
            raise RuntimeError("boom")

        monkeypatch.setattr(repository, "ensure_host", broken)
        late = await connect()
        await send_action(
            late, "join", request_id=1, room_id=party.room_id, user_name="late"
        )

        assert await late.receive_output() == {
            "type": "websocket.close",
            "code": CLOSE_INTERNAL_ERROR,
        }
        ((room_id, late_id),) = _away_entries()
        assert room_id == party.room_id
        await sweep_away()
        assert (await recv_until(party.host, "leave"))["user"]["user_id"] == late_id
        assert _names(party.room_id) == ["host", "guest"]
        await disconnect(*party.members, late)


class TestSweep:
    """戻らなかった離席者は、猶予が切れたら掃除（``sweep_away``）が退室させる。

    後始末は通常の退室と同じ（``leave`` の配信 · ホスト委譲 · ``owner_leave_delete`` · 空のルームの削除）。
    掃除は 1 人ずつで、失敗しうる DB の読みを退室させる前に済ませる。
    """

    async def test_a_sweep_removes_only_the_away_members_whose_grace_is_over(
        self, monkeypatch, caplog
    ):
        """猶予の間の離席者は掃除せず、猶予が切れた離席者だけを通常の退室と同じく片付ける。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        host = party.host
        await party.guests[0].disconnect(code=SERVER_RESTART)
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        late = await connect()
        await join(late, party.room_id, user_name="late")
        await recv_all(host, "user_add", "user_list")
        await late.disconnect(code=ABNORMAL)

        await sweep_away()

        left = await host.receive_json_from()
        assert (left["action"], left["user"]["user_name"]) == ("leave", "late")
        listed = await host.receive_json_from()
        assert [user["user_name"] for user in listed["user_list"]] == ["host", "guest"]
        (record,) = events(caplog, "user_left")
        assert (record.reason, record.remaining, record.is_host) == (
            "away_expired",
            2,
            False,
        )
        assert _away_entries() == [(party.room_id, party.joined[0]["user"]["user_id"])]
        await host.disconnect()

    async def test_the_host_is_handed_over_when_the_away_host_does_not_come_back(
        self, monkeypatch, caplog
    ):
        """戻らなかったホストの退室で、残った人へホストを委譲する。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest, guest_user = party.guests[0], party.joined[0]["user"]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        await party.host.disconnect(code=SERVER_RESTART)
        await sweep_away()

        messages = await recv_all(guest, "server_message", "leave", "user_list")
        assert [message["action"] for message in messages] == [
            "server_message",
            "leave",
            "user_list",
        ]
        # 委譲の知らせ · 退室 · 一覧のほかには何も配らない。
        assert await drain(guest) == []
        assert messages[0] == HOST_CHANGE
        assert messages[2]["user_list"] == [{**guest_user, "is_host": True}]
        (left,) = events(caplog, "user_left")
        assert left.is_host is True
        assert len(events(caplog, "host_changed")) == 1
        await guest.disconnect()

    async def test_the_room_of_an_away_owner_is_deleted_only_after_the_grace(
        self, monkeypatch, caplog
    ):
        """「オーナー退室で削除」のルームは、オーナーが切れただけでは消さず、猶予が切れてから消す。"""
        caplog.set_level(logging.INFO)
        party = await room_with_guests()
        guest = party.guests[0]
        await send_action(party.host, "update_setting", owner_leave_delete=True)
        await recv_until(guest, "room_setting")
        await recv_until(party.host, "room_setting")
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        await party.host.disconnect(code=SERVER_RESTART)

        assert await is_alive(party.room_id) is True
        assert await drain(guest) == []

        await sweep_away()

        deleted = await guest.receive_json_from()
        assert deleted == {"action": "server_message", "message_type": "room_deleted"}
        assert await is_alive(party.room_id) is False
        assert [r.reason for r in events(caplog, "room_closed")] == ["owner_left"]
        await guest.disconnect()

    async def test_a_room_everyone_dropped_from_is_closed_after_both_graces(
        self, monkeypatch
    ):
        """全員が戻らなかったルームは、最後の 1 人が退室したときと同じく、無人の猶予の後で消す。"""
        host = await connect()
        room_id = (await create(host))["room_id"]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        await host.disconnect(code=SERVER_RESTART)
        await sweep_away()

        assert _names(room_id) == []
        assert await is_alive(room_id) is True
        assert room_id in consumers._pending_room_deletes
        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        await consumers._pending_room_deletes[room_id]
        assert await is_alive(room_id) is False

    async def test_an_away_member_of_a_closed_room_is_just_unmarked(self, monkeypatch):
        """ルームごと終わっていた離席者は、印を消すだけで何も配らない。"""
        party = await room_with_guests()
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        await party.guests[0].disconnect(code=SERVER_RESTART)
        await database_sync_to_async(
            Room.objects.filter(room_id=party.room_id).delete
        )()

        await sweep_away()

        assert await drain(party.host) == []
        assert _away_entries() == []
        await party.host.disconnect()

    @pytest.mark.parametrize("read", ["find_alive_room", "load_setting"])
    async def test_a_failing_read_keeps_only_that_member_for_the_next_sweep(
        self, read, monkeypatch, caplog
    ):
        """DB の読みに失敗した離席者は退室させずに残し、ほかの離席者は片付け、次の掃除でやり直す。

        読みを退室より先に済ませるので、退室だけして後始末（``leave`` の配信 · 委譲 · 削除）が抜けない。
        """
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]
        other_host = await connect()
        other_room_id = (await create(other_host))["room_id"]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        await party.guests[0].disconnect(code=SERVER_RESTART)
        await other_host.disconnect(code=SERVER_RESTART)
        original = getattr(repository, read)
        failing = True

        async def flaky(room_or_id):
            # find_alive_room は room_id、load_setting はルームの行を受け取る。
            room_id = str(getattr(room_or_id, "room_id", room_or_id))
            if failing and room_id == party.room_id:
                raise RuntimeError("boom")
            return await original(room_or_id)

        monkeypatch.setattr(repository, read, flaky)
        await sweep_away()

        (failed,) = events(caplog, "away_sweep_failed")
        assert failed.room_id == party.room_id
        assert _names(party.room_id) == ["host", "guest"]
        assert await drain(party.host) == []
        assert _names(other_room_id) == []
        assert other_room_id in consumers._pending_room_deletes
        assert _away_entries() == [(party.room_id, guest_id)]

        failing = False
        await sweep_away()

        assert (await recv_until(party.host, "leave"))["user"]["user_id"] == guest_id
        assert _names(party.room_id) == ["host"]
        assert _away_entries() == []
        await party.host.disconnect()

    async def test_someone_who_came_back_during_the_sweep_is_not_removed(
        self, monkeypatch, caplog
    ):
        """掃除が拾ってから退室させるまでの間に戻ってきた人は、退室させない。"""
        party = await room_with_guests()
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        await party.guests[0].disconnect(code=SERVER_RESTART)
        find_alive_room = repository.find_alive_room
        resumed = []

        async def comes_back(room_id):
            # 中で assert すると、落ちても掃除の try に飲まれる。結果は外で確かめる。
            resumed.append(
                presence.resume(
                    party.room_id, party.joined[0]["resume_token"], "new-conn"
                )
            )
            return await find_alive_room(room_id)

        monkeypatch.setattr(repository, "find_alive_room", comes_back)
        await sweep_away()

        # 前提: 掃除の途中で実際に戻っていて、掃除は失敗せずに最後まで進んだ。
        (back,) = resumed
        assert back is not None
        assert events(caplog, "away_sweep_failed") == []
        assert _names(party.room_id) == ["host", "guest"]
        assert await drain(party.host) == []
        await party.host.disconnect()


class TestSweeper:
    """掃除はワーカーごとに 1 つの常駐タスク（``_sweep_forever``）が回し、1 回の失敗で止まらない。"""

    async def test_each_worker_sweeps_on_its_own_once_someone_connects(
        self, monkeypatch
    ):
        """接続が来たら掃除のタスクを始め（lifespan を呼ばないサーバーのため）、接続が増えても 1 つのまま。"""
        monkeypatch.setattr(consumers, "SWEEPER_ENABLED", True)
        monkeypatch.setattr(consumers, "AWAY_SWEEP_SECONDS", 0.01)
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        monkeypatch.setattr(consumers, "_sweeper", None)
        party = await room_with_guests()
        sweeper = consumers._sweeper
        assert sweeper is not None

        await party.guests[0].disconnect(code=SERVER_RESTART)

        assert (await party.host.receive_json_from())["action"] == "leave"
        other = await connect()
        assert consumers._sweeper is sweeper
        await disconnect(party.host, other)
        sweeper.cancel()

    async def test_a_failed_sweep_is_logged_and_the_next_one_still_runs(
        self, monkeypatch, caplog
    ):
        """1 回の掃除が落ちても ``away_sweep_failed`` を記録して、次の回を回す。"""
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

        assert len(events(caplog, "away_sweep_failed")) == 1

    async def test_a_sweeper_of_a_finished_event_loop_is_replaced(self, monkeypatch):
        """終わったタスク（前のイベントループのものなど）は使い回さず、新しく始める。"""
        monkeypatch.setattr(consumers, "SWEEPER_ENABLED", True)
        finished = asyncio.get_running_loop().create_future()
        finished.cancel()
        monkeypatch.setattr(consumers, "_sweeper", finished)

        consumers.ensure_sweeper()

        assert consumers._sweeper is not finished
        consumers._sweeper.cancel()


class TestLifespan:
    """ワーカーの起動時から掃除を回す（接続が 1 つも来なくても、前の Pod の離席者を片付ける）。"""

    async def test_the_sweeper_runs_from_startup_until_shutdown(self, monkeypatch):
        """``asgi.py`` の lifespan が起動で掃除を始め、停止で止める。"""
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
        """掃除を始めていないワーカーの停止でも落ちない。"""
        monkeypatch.setattr(consumers, "_sweeper", None)

        consumers.stop_sweeper()

        assert consumers._sweeper is None
