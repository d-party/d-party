"""受け付けなかったメッセージのログと、検証エラー · 想定外の例外の後始末。

受け付けなかったメッセージは ``event`` 付きで記録する（壊れたフレーム ``malformed_frame`` · 検証エラー
``invalid_message`` · 想定外の例外 ``action_failed`` · 未知の action ``action_rejected``）。載せるのは
``service`` と ``action``（64 文字まで）と、それぞれの項目だけで、入力そのものは載せない。

検証エラー（1008）は即退室、こちらの不具合（1011）は離席にしてから接続を閉じる。壊れたフレームの種類ごとの
後始末と 405 の応答は ``test_malformed_frames.py``、入退室などの節目のログは ``test_lifecycle_logs.py``。
"""

import json
import logging

import pytest

from . import consumers, repository
from .consumers import (
    CLOSE_INTERNAL_ERROR,
    CLOSE_POLICY_VIOLATION,
    MAX_LOGGED_ACTION_LENGTH,
    AnimePartyConsumer,
)
from .factories import CREATE_OPTION, is_in_any_room
from .testing import (
    EACH_SERVICE,
    connect,
    events,
    log_fields,
    log_line,
    recv_all,
    recv_until,
    room_with_guests,
    send_action,
)

pytestmark = pytest.mark.django_db(transaction=True)


def _closed(code: int) -> dict:
    """サーバーが ``code`` で閉じたときに、接続が受け取る出力。"""
    return {"type": "websocket.close", "code": code}


def _sides(party, sender: str):
    """``(送る接続, 送る人の user_id, 残る接続, 残る人の名前)``。"""
    if sender == "host":
        return party.host, party.created["user"]["user_id"], party.guests[0], "guest"
    return party.guests[0], party.joined[0]["user"]["user_id"], party.host, "host"


# 入力の中で、ログに出てはいけない部分は ``secret`` を含む。
REJECTED_FRAMES = {
    "unknown_action": (
        {"text": '{"action": "teleport", "note": "secret", "request_id": 1}'},
        "action_rejected",
        {"action": "teleport", "status_code": 405},
    ),
    "missing_action": (
        {"text": '{"note": "secret", "request_id": 1}'},
        "action_rejected",
        {"action": None, "status_code": 405},
    ),
    "malformed_text": (
        {"text": "secret, not json"},
        "malformed_frame",
        {"kind": "text", "length": len("secret, not json")},
    ),
    "malformed_binary": (
        {"bytes": b"secret bytes"},
        "malformed_frame",
        {"kind": "binary", "length": len(b"secret bytes")},
    ),
    # 検証で落ちる値そのもの（``time``）が入力。検証エラーの中身から入力を外していないと、ここで出る。
    "invalid_message": (
        {
            "text": json.dumps(
                {
                    "action": "create",
                    "user_name": "secret",
                    "part_id": "1",
                    "option": {**CREATE_OPTION, "time": "secret"},
                }
            )
        },
        "invalid_message",
        {"action": "create"},
    ),
}


class TestRejectedMessageLogs:
    """受け付けなかったメッセージは WARNING で記録し、サービス · action と種類ごとの項目だけを載せる。"""

    @EACH_SERVICE
    @pytest.mark.parametrize(
        ("frame", "event", "fields"),
        REJECTED_FRAMES.values(),
        ids=REJECTED_FRAMES.keys(),
    )
    async def test_carries_only_the_listed_fields(
        self, consumer, frame, event, fields, caplog
    ):
        """1 件だけ記録し、項目はサービスと種類ごとのもの。入力はメッセージにも項目にも出さない。"""
        communicator = await connect(consumer)

        await communicator.send_input({"type": "websocket.receive", **frame})

        # 応答（405）か切断が届いたら、記録は済んでいる。
        await communicator.receive_output()
        (record,) = events(caplog, event)
        assert record.levelno == logging.WARNING
        assert log_fields(record) == {"service": consumer.service.key, **fields}
        assert not [log_line(r) for r in caplog.records if "secret" in log_line(r)]
        await communicator.disconnect()

    @pytest.mark.parametrize(
        ("length", "logged"),
        [
            (MAX_LOGGED_ACTION_LENGTH, MAX_LOGGED_ACTION_LENGTH),
            (MAX_LOGGED_ACTION_LENGTH + 1, MAX_LOGGED_ACTION_LENGTH),
        ],
        ids=["at_the_limit", "one_over"],
    )
    async def test_an_action_name_is_clipped_in_the_log(self, length, logged, caplog):
        """action の名前（クライアントが決める）はログでは上限まで。応答では送られた名前を返す。"""
        communicator = await connect()
        action = "x" * length

        await send_action(communicator, action)

        assert (await communicator.receive_json_from())["action"] == action
        (record,) = events(caplog, "action_rejected")
        assert log_fields(record)["action"] == "x" * logged
        assert "x" * (MAX_LOGGED_ACTION_LENGTH + 1) not in log_line(record)
        await communicator.disconnect()


class TestInvalidMessage:
    """検証エラーのメッセージを送った接続は、退室の後始末をしてから 1008 で閉じる。"""

    @pytest.mark.parametrize("sender", ["host", "guest"])
    async def test_the_sender_leaves_at_once(self, sender, caplog):
        """離席にせず即退室する。ホストなら残った人へホストを渡す。"""
        caplog.set_level(logging.INFO, logger="streamer.consumers")
        party = await room_with_guests()
        leaver, leaver_id, stayer, stayer_name = _sides(party, sender)

        # option の無い再生操作（検証エラー）。
        await send_action(leaver, "video_operation", operation="playing")

        assert await leaver.receive_output() == _closed(CLOSE_POLICY_VIOLATION)
        received = await recv_all(stayer, "leave", "user_list")
        assert [m["action"] for m in received] == (
            ["server_message", "leave", "user_list"]
            if sender == "host"
            else ["leave", "user_list"]
        )
        assert received[-2]["user"]["user_id"] == leaver_id
        assert [(u["user_name"], u["is_host"]) for u in received[-1]["user_list"]] == [
            (stayer_name, True)
        ]
        assert not is_in_any_room(leaver_id)
        assert events(caplog, "user_away") == []
        (invalid,) = events(caplog, "invalid_message")
        assert invalid.action == "video_operation"
        await stayer.disconnect()


class TestUnhandledError:
    """想定外の例外（こちらの不具合）では、ERROR で記録し、離席にしてから 1011 で閉じる。

    こちらの不具合で閉じた参加者は、拡張機能が入り直せば同じ参加者として戻れる。戻らなければ、猶予の後に
    掃除（``sweep_away``）が退室させる。
    """

    @EACH_SERVICE
    async def test_is_logged_with_its_traceback(self, consumer, monkeypatch, caplog):
        """どの action で落ちたかとトレースバックを載せる。"""

        async def boom(*args, **kwargs):
            raise RuntimeError("database is gone")

        monkeypatch.setattr(repository, "create_room", boom)
        communicator = await connect(consumer)

        await send_action(
            communicator,
            "create",
            option=CREATE_OPTION,
            user_name="secret",
            part_id="1",
        )

        assert await communicator.receive_output() == _closed(CLOSE_INTERNAL_ERROR)
        (failed,) = events(caplog, "action_failed")
        assert failed.levelno == logging.ERROR
        assert log_fields(failed) == {
            "service": consumer.service.key,
            "action": "create",
        }
        assert "database is gone" in json.loads(log_line(failed))["exception"]
        assert "secret" not in log_line(failed)

    @pytest.mark.parametrize("sender", ["host", "guest"])
    async def test_the_sender_is_kept_away_until_the_grace_ends(
        self, sender, monkeypatch, caplog
    ):
        """閉じた人は一覧に残り、ホストのまま。猶予が切れたら退室し、ホストなら渡す。"""
        caplog.set_level(logging.INFO, logger="streamer.consumers")
        party = await room_with_guests()
        leaver, leaver_id, stayer, stayer_name = _sides(party, sender)
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        async def broken(*args, **kwargs):
            raise RuntimeError("boom")

        # conftest の差し替え（偽の Redis など）まで戻さないよう、テストの monkeypatch とは別に戻す。
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(repository, "list_users", broken)
            await send_action(leaver, "user_list")
            assert await leaver.receive_output() == _closed(CLOSE_INTERNAL_ERROR)

        (away,) = events(caplog, "user_away")
        assert (away.user_id, away.close_code) == (leaver_id, CLOSE_INTERNAL_ERROR)
        assert events(caplog, "user_left") == []
        await send_action(stayer, "user_list")
        listed = (await recv_until(stayer, "user_list"))["user_list"]
        assert [(u["user_name"], u["is_host"]) for u in listed] == [
            ("host", True),
            ("guest", False),
        ]

        await consumers.sweep_away()

        received = await recv_all(stayer, "leave", "user_list")
        assert [m["action"] for m in received] == (
            ["server_message", "leave", "user_list"]
            if sender == "host"
            else ["leave", "user_list"]
        )
        assert [(u["user_name"], u["is_host"]) for u in received[-1]["user_list"]] == [
            (stayer_name, True)
        ]
        await stayer.disconnect()

    async def test_an_error_outside_any_action_is_handled_the_same(
        self, monkeypatch, caplog
    ):
        """振り分けの外で出た例外も、受け皿が記録して離席にする（action は分からないので載せない）。"""
        caplog.set_level(logging.INFO, logger="streamer.consumers")
        party = await room_with_guests()
        guest_id = party.joined[0]["user"]["user_id"]

        async def broken(self, content, **kwargs):
            raise RuntimeError("boom")

        monkeypatch.setattr(AnimePartyConsumer, "receive_json", broken)
        await send_action(party.guests[0], "user_list")

        assert await party.guests[0].receive_output() == _closed(CLOSE_INTERNAL_ERROR)
        (failed,) = events(caplog, "action_failed")
        assert log_fields(failed) == {"service": "anime_store", "action": None}
        assert is_in_any_room(guest_id)
        assert len(events(caplog, "user_away")) == 1
        await party.host.disconnect()

    async def test_an_error_while_cleaning_up_is_handled_once(
        self, monkeypatch, caplog
    ):
        """後始末の途中（切断済みの相手への close など）で落ちても、二重に記録 · 後始末しない。"""
        caplog.set_level(logging.INFO, logger="streamer.consumers")
        party = await room_with_guests()
        guest = party.guests[0]
        guest_id = party.joined[0]["user"]["user_id"]
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)

        class ClientDisconnectedError(OSError):
            """送る先の接続が、もう切れている（ASGI サーバーが送信で投げる例外の代わり）。"""

        async def gone(self, *args, **kwargs):
            raise ClientDisconnectedError

        # どちらもゲストの接続しか呼ばない（ホストへの配信はグループの送信で、close もしない）。
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(AnimePartyConsumer, "_reply", gone)
            patch.setattr(AnimePartyConsumer, "close", gone)
            await send_action(guest, "user_list")

            # 最後の例外は consumer の外へ出る（ASGI サーバが接続を落とす）。
            with pytest.raises(ClientDisconnectedError):
                await guest.wait()
        # 二重の記録は、別のロガーの行や ``event`` の無い行でも捕まえる（ERROR 以上の行を全部数える）。
        assert [
            getattr(record, "event", None)
            for record in caplog.records
            if record.levelno >= logging.ERROR
        ] == ["action_failed"]
        assert len(events(caplog, "user_away")) == 1

        await consumers.sweep_away()

        left = await recv_until(party.host, "leave")
        assert left["user"]["user_id"] == guest_id
        assert not is_in_any_room(guest_id)
        await party.host.disconnect()
