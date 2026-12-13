"""入退室などの節目のログ（``event`` 付きの INFO）。

節目ごとに、出ること · 載せる項目（``service`` · ``room_id`` · ``user_id`` と件数だけ）· 出してはいけないもの
（ユーザー名 · アイコン · 題名 · フレームの中身 · IP · ``resume_token`` · ルームのコード）が出ないことを、本番で
書かれる 1 行（JSON）で確かめる。1 ルーム N 人で増幅する操作は記録しない。

受け付けなかったメッセージのログは ``test_error_logs.py``、在室情報が消えたルームの ``room_closed``
（``presence_lost``）は ``test_presence_lost.py``、常設ルームの ``fixed_room_*`` は ``test_fixed_rooms.py``、
離席者の掃除の失敗は ``test_reconnect.py``、流量の上限は ``test_throttle.py`` が受け持つ。
"""

import asyncio
import json
import logging
import uuid

import pytest
from channels.testing import WebsocketCommunicator

from . import consumers, repository
from .consumers import AnimePartyConsumer
from .factories import CREATE_OPTION, stored_room
from .testing import (
    CONSUMER_LOGGER,
    EACH_SERVICE,
    PATHS,
    SERVER_RESTART,
    Party,
    connect,
    create,
    disconnect,
    events,
    is_alive,
    join,
    log_fields,
    log_line,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
    spectate,
)

pytestmark = pytest.mark.django_db(transaction=True)

# タブを閉じた。自分から去ったので即退室。
GOING_AWAY = 1001
PLAYING = {**CREATE_OPTION, "paused": False}
# どのルームでもない UUID。
MISSING_ROOM_ID = str(uuid.uuid4())


@pytest.fixture(autouse=True)
def capture_info(caplog):
    """節目のログ（INFO）を捕まえる。"""
    caplog.set_level(logging.INFO, logger=CONSUMER_LOGGER)


def _logged(caplog, event: str, level: int = logging.INFO) -> dict:
    """``event`` がちょうど 1 回、``level`` で記録されたことを確かめ、その項目を返す。"""
    (record,) = events(caplog, event)
    assert record.levelno == level
    return log_fields(record)


def _room(room_id: str, consumer=AnimePartyConsumer) -> dict:
    """ルームの節目のログに必ず載る項目。"""
    return {"service": consumer.service.key, "room_id": room_id}


async def _close_others(party, *closed: WebsocketCommunicator) -> None:
    """``closed`` を除いた ``party`` の接続を閉じる（テストの最後の片付け）。"""
    for communicator in party.members:
        if communicator not in closed:
            await communicator.disconnect()


async def _sends_leave(communicator: WebsocketCommunicator) -> int:
    """``leave`` を送って閉じてもらう。閉じた code を返す。"""
    await send_action(communicator, "leave")
    return (await communicator.receive_output())["code"]


async def _closes_the_tab(communicator: WebsocketCommunicator) -> int:
    """クライアントが閉じる（タブを閉じた）。閉じた code を返す。"""
    await communicator.disconnect(code=GOING_AWAY)
    return GOING_AWAY


class TestEntering:
    """入室の節目（``room_created`` · ``user_joined`` · ``spectator_*``）と、入れなかったこと。"""

    @EACH_SERVICE
    async def test_creating_and_joining_log_who_entered(self, consumer, caplog):
        """作った人 · 入った人の id とサービスだけを載せる。"""
        party = await room_with_guests(consumer=consumer)
        room = _room(party.room_id, consumer)

        assert _logged(caplog, "room_created") == {
            **room,
            "user_id": party.created["user"]["user_id"],
            "fixed_room": False,
        }
        assert _logged(caplog, "user_joined") == {
            **room,
            "user_id": party.joined[0]["user"]["user_id"],
        }
        await party.close()

    async def test_a_spectator_is_logged_on_entering_and_leaving(self, caplog):
        """観覧の接続は在室者ではないので ``user_id`` を持たない。抜けたときは閉じた code を載せる。"""
        host = await connect()
        created = await create(host)
        viewer = await connect()
        await spectate(viewer, created["room_id"])

        await viewer.disconnect(code=GOING_AWAY)

        assert _logged(caplog, "spectator_joined") == _room(created["room_id"])
        assert _logged(caplog, "spectator_left") == {
            **_room(created["room_id"]),
            "close_code": GOING_AWAY,
        }
        await host.disconnect()

    @pytest.mark.parametrize(
        ("action", "event"),
        [("join", "join_failed"), ("spectate", "spectate_failed")],
    )
    @pytest.mark.parametrize(
        ("room_id", "logged"),
        [
            (MISSING_ROOM_ID, MISSING_ROOM_ID),
            # 共有 URL のコード（11 文字）の形。知っていれば入れる値なので出さない。
            ("AbCdEfGh123", None),
        ],
        ids=["missing_room", "not_a_uuid"],
    )
    async def test_a_failed_entry_logs_only_a_well_formed_room_id(
        self, action, event, room_id, logged, caplog
    ):
        """入れなかったルームの id は、UUID として読めたものだけを載せる（それ以外は入力なので出さない）。"""
        communicator = await connect()

        await send_action(
            communicator, action, request_id=1, room_id=room_id, user_name="g"
        )

        reply = await communicator.receive_json_from()
        assert reply["message_type"] == f"failed_{action}"
        assert _logged(caplog, event) == {"service": "anime_store", "room_id": logged}
        assert not [log_line(r) for r in caplog.records if "AbCdEfGh123" in log_line(r)]
        await communicator.disconnect()


class TestLeaving:
    """退室 · 離席 · 復帰の節目（``user_left`` · ``user_away`` · ``user_resumed`` · ``host_changed``）。"""

    @pytest.mark.parametrize(
        ("leaver", "end", "remaining"),
        [
            ("guest", _sends_leave, 1),
            ("host", _closes_the_tab, 1),
            ("host", _closes_the_tab, 0),
        ],
        ids=["guest_sends_leave", "host_closes_the_tab", "last_one_closes_the_tab"],
    )
    async def test_leaving_logs_who_left_and_how(self, leaver, end, remaining, caplog):
        """ホストか · 何人残ったか · どう閉じたかを載せる。最後の 1 人でも載せる。

        ホストが抜けて誰か残っていれば、委譲も記録する（誰も残っていなければ委譲しない）。
        """
        if remaining:
            party = await room_with_guests()
        else:
            host = await connect()
            party = Party(host, await create(host), [], [])
        communicator, entered = (
            (party.host, party.created)
            if leaver == "host"
            else (party.guests[0], party.joined[0])
        )

        code = await end(communicator)

        assert _logged(caplog, "user_left") == {
            **_room(party.room_id),
            "user_id": entered["user"]["user_id"],
            "is_host": leaver == "host",
            "remaining": remaining,
            "close_code": code,
        }
        if leaver == "host" and remaining:
            assert _logged(caplog, "host_changed") == _room(party.room_id)
        else:
            assert events(caplog, "host_changed") == []
        await _close_others(party, communicator)

    async def test_a_dropped_member_coming_back_logs_away_then_resumed(self, caplog):
        """離席は閉じた code を、復帰は誰が戻ったかだけを載せる。再接続のトークンは出さない。"""
        party = await room_with_guests()
        guest = party.joined[0]

        await party.guests[0].disconnect(code=SERVER_RESTART)
        back = await connect()
        await join(back, party.room_id, resume_token=guest["resume_token"])

        assert _logged(caplog, "user_away") == {
            **_room(party.room_id),
            "user_id": guest["user"]["user_id"],
            "close_code": SERVER_RESTART,
        }
        assert _logged(caplog, "user_resumed") == {
            **_room(party.room_id),
            "user_id": guest["user"]["user_id"],
        }
        assert events(caplog, "user_left") == []
        secret = guest["resume_token"].split(".", 1)[1]
        assert not [log_line(r) for r in caplog.records if secret in log_line(r)]
        await disconnect(party.host, back)

    async def test_not_coming_back_logs_user_left_with_the_reason(
        self, monkeypatch, caplog
    ):
        """猶予が切れて退室させたときは、閉じた code の代わりに ``reason`` を載せる。"""
        monkeypatch.setattr(consumers, "AWAY_GRACE_SECONDS", -1.0)
        party = await room_with_guests()
        await party.guests[0].disconnect(code=SERVER_RESTART)

        await consumers.sweep_away()

        assert _logged(caplog, "user_left") == {
            **_room(party.room_id),
            "user_id": party.joined[0]["user"]["user_id"],
            "is_host": False,
            "remaining": 1,
            "reason": "away_expired",
        }
        await party.host.disconnect()

    async def test_someone_entering_a_room_without_a_host_logs_the_host_change(
        self, caplog
    ):
        """全員が抜けた後の猶予の間に入った人がホストになったことも、委譲として記録する。"""
        host = await connect()
        created = await create(host)
        await host.disconnect()
        newcomer = await connect()

        joined = await join(newcomer, created["room_id"])

        assert joined["user"]["is_host"] is True
        assert _logged(caplog, "host_changed") == _room(created["room_id"])
        await newcomer.disconnect()


class TestSettings:
    """ルーム設定の変更（``room_setting_updated``）は、変えたホストと設定の全体を載せる。"""

    async def test_only_the_hosts_update_is_logged(self, caplog):
        """ホスト以外の変更は捨てるので記録しない。ホストの変更は設定の全体を載せる。"""
        party = await room_with_guests()

        await send_action(party.guests[0], "update_setting", one_way=True)
        await round_trip(party.guests[0])
        assert events(caplog, "room_setting_updated") == []

        await send_action(party.host, "update_setting", disable_reaction=True)
        await recv_until(party.guests[0], "room_setting")

        assert _logged(caplog, "room_setting_updated") == {
            **_room(party.room_id),
            "user_id": party.created["user"]["user_id"],
            "setting": {
                "one_way": False,
                "owner_leave_delete": False,
                "disable_reaction": True,
            },
        }
        await party.close()


class TestRoomClosed:
    """ルームを閉じたこと（``room_closed``）は、閉じた理由（``reason``）を載せる。"""

    @EACH_SERVICE
    async def test_the_host_deleting_the_room_logs_host_delete(self, consumer, caplog):
        """ホストが削除したら ``host_delete``。サービスはルームの行のものを載せる。"""
        host = await connect(consumer)
        created = await create(host)

        await send_action(host, "delete_room")
        await recv_until(host, "server_message")

        assert _logged(caplog, "room_closed") == {
            **_room(created["room_id"], consumer),
            "reason": "host_delete",
        }
        await host.disconnect()

    async def test_the_owner_leaving_logs_owner_left(self, caplog):
        """``owner_leave_delete`` のルームでホストが抜けたら ``owner_left``。委譲はしないので記録しない。"""
        party = await room_with_guests()
        await send_action(party.host, "update_setting", owner_leave_delete=True)
        await recv_until(party.guests[0], "room_setting")

        await party.host.disconnect()

        assert _logged(caplog, "room_closed") == {
            **_room(party.room_id),
            "reason": "owner_left",
        }
        assert events(caplog, "host_changed") == []
        await party.guests[0].disconnect()


class TestGraceDelete:
    """空になったルームは、猶予（``ROOM_GRACE_SECONDS``）の後に閉じる。その記録と予約の扱い。

    猶予を待たずに、同じ予約を待ち時間 0 で入れ直して確かめる。
    """

    async def test_logs_the_close_as_empty(self, caplog):
        """猶予の間に誰も戻らなければ、``empty`` として閉じたことを記録する。"""
        host = await connect()
        created = await create(host)
        await host.disconnect()
        assert created["room_id"] in consumers._pending_room_deletes

        consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
        await consumers._pending_room_deletes[created["room_id"]]

        assert _logged(caplog, "room_closed") == {
            **_room(created["room_id"]),
            "reason": "empty",
        }
        assert not await is_alive(created["room_id"])

    async def test_a_room_someone_came_back_to_is_kept_without_a_log(self, caplog):
        """削除の直前に在室者を確かめ、戻った人がいれば閉じず、何も記録しない。

        予約はワーカーごとに持つので、別のワーカーで入り直した人は予約を取り消せない。
        """
        host = await connect()
        created = await create(host)
        await host.disconnect()
        guest = await connect()
        await join(guest, created["room_id"])  # このワーカーの予約は取り消す
        caplog.clear()

        consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
        await consumers._pending_room_deletes[created["room_id"]]

        assert events(caplog, "room_closed") == []
        assert events(caplog, "room_close_failed") == []
        assert await is_alive(created["room_id"])
        await guest.disconnect()

    async def test_a_failure_is_logged_instead_of_lost(self, monkeypatch, caplog):
        """閉じられなかったら ERROR で記録する（誰も待たないタスクなので、記録しないと GC まで出ない）。"""
        host = await connect()
        created = await create(host)
        await host.disconnect()

        async def boom(room_id):
            raise RuntimeError("database is gone")

        monkeypatch.setattr(repository, "close_room_if_empty", boom)
        consumers._schedule_room_delete(await stored_room(created["room_id"]), delay=0)
        task = consumers._pending_room_deletes[created["room_id"]]
        await task  # タスク自身は落ちない（例外は記録して飲む）。

        assert task.exception() is None
        assert _logged(caplog, "room_close_failed", logging.ERROR) == _room(
            created["room_id"]
        )
        (record,) = events(caplog, "room_close_failed")
        assert "database is gone" in json.loads(log_line(record))["exception"]

    async def test_a_superseded_delete_does_not_drop_the_newer_one(self):
        """予約し直された削除を、古いタスクの後始末が予約から消さない（消すと入り直しで取り消せない）。"""
        host = await connect()
        created = await create(host)
        room_id = created["room_id"]
        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        old = consumers._pending_room_deletes[room_id]
        newer = asyncio.get_running_loop().create_future()
        consumers._pending_room_deletes[room_id] = newer

        await old

        assert consumers._pending_room_deletes[room_id] is newer
        newer.cancel()
        await host.disconnect()


# 1 ルーム N 人で増幅する · 頻繁に送られる action（``(action, 中身, 受け付けた印に届くもの)``）。
AMPLIFIED = [
    ("video_operation", {"operation": "playing", "option": PLAYING}, "video_operation"),
    ("operation_notification", {"operation": "seeked"}, "operation_notification"),
    ("reaction", {"reaction_type": "smile"}, "reaction"),
    ("effect", {"effect_type": "fireworks"}, "effect"),
    ("sync_request", {}, "sync_response"),
    ("ping", {"client_time": 1}, "pong"),
    ("user_list", {}, "user_list"),
]
# 本人へ答えるだけの action（ほかは送り主以外へ配る）。
REPLIED = {"sync_request", "ping", "user_list"}


class TestNotLogged:
    """節目でないものは記録しない。どの行にも、ユーザーの入力 · 秘密の値 · IP は出さない。"""

    async def test_operations_amplified_by_the_room_are_not_logged(self, caplog):
        """再生操作 · リアクション · 同期 · 操作の通知などは、受け付けて配っても記録しない。"""
        party = await room_with_guests()
        caplog.clear()

        for action, fields, delivered in AMPLIFIED:
            await send_action(party.host, action, **fields)

            receiver = party.host if action in REPLIED else party.guests[0]
            # 送り主への応答なら、届いた時点で送った接続の処理（記録するならその記録）は済んでいる。
            # ほかの人への配信は処理の途中で届きうるが、遅れて出た記録も後の周（最後は送り主への応答）で拾う。
            await recv_until(receiver, delivered)
            assert not [r for r in caplog.records if r.name.startswith("streamer")], (
                action
            )
        await party.close()

    async def test_no_line_carries_what_users_typed_or_where_they_are(self, caplog):
        """ユーザー名 · アイコン · 題名 · 再接続トークン · ルームのコード · IP は、どの行にも出ない。"""
        ip = "203.0.113.7"

        async def connect_from_ip() -> WebsocketCommunicator:
            communicator = WebsocketCommunicator(
                AnimePartyConsumer.as_asgi(),
                PATHS[AnimePartyConsumer],
                headers=[
                    (b"cf-connecting-ip", ip.encode()),
                    (b"x-forwarded-for", ip.encode()),
                ],
            )
            communicator.scope["client"] = (ip, 50000)
            connected, _ = await communicator.connect()
            assert connected
            return communicator

        host = await connect_from_ip()
        created = await create(
            host, user_name="host-secret", user_icon="FaSecret", title="title-secret"
        )
        guest = await connect_from_ip()
        joined = await join(
            guest, created["room_id"], user_name="guest-secret", user_icon="FaSecret"
        )
        viewer = await connect_from_ip()
        await spectate(viewer, created["room_id"])
        await send_action(host, "update_setting", one_way=True)
        await recv_until(guest, "room_setting")
        await guest.disconnect(code=SERVER_RESTART)
        back = await connect_from_ip()
        await join(back, created["room_id"], resume_token=joined["resume_token"])
        stranger = await connect_from_ip()
        await send_action(
            stranger,
            "join",
            request_id=1,
            room_id=created["room_code"],
            user_name="stranger",
        )
        await recv_until(stranger, "server_message")
        await _sends_leave(back)
        await viewer.disconnect(code=GOING_AWAY)
        await send_action(host, "delete_room")
        await recv_until(host, "server_message")
        for communicator in (host, stranger):
            await communicator.disconnect()

        # 確かめる行が実際に出ている（空振りしない）。
        assert [r.event for r in caplog.records if r.name == CONSUMER_LOGGER] == [
            "room_created",
            "user_joined",
            "spectator_joined",
            "room_setting_updated",
            "user_away",
            "user_resumed",
            "join_failed",
            "user_left",
            "spectator_left",
            "room_closed",
        ]
        secrets = [
            "host-secret",
            "guest-secret",
            "FaSecret",
            "title-secret",
            ip,
            created["room_code"],
            # 再接続のトークンの、user_id より後ろ（秘密の部分）。
            *(
                entered["resume_token"].split(".", 1)[1]
                for entered in (created, joined)
            ),
        ]
        leaked = [
            (secret, log_line(r))
            for r in caplog.records
            for secret in secrets
            if secret in log_line(r)
        ]
        assert leaked == []
