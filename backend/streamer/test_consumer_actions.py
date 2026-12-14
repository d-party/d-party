"""consumer（``BasePartyConsumer``）の action と、入退室に伴うルームの扱いのテスト。

create · join · leave · ホストの委譲 · 空ルームの猶予つき削除 · video_operation の中継の形 ·
sync_request · operation_notification · user_list · リアクションとエフェクト · delete_room ·
ルーム設定（ホストだけが変えられ、それぞれ受け持ちの action に効く）· spectate を、dアニメストアの
接続で確かめる。

ほかのファイルとの分担: 再生状態（タイムライン）の規則と同期の流れは ``test_playback_sync.py``、
切断と再接続（離席 · ``resume_token``）は ``test_reconnect.py``、サービスで違う所は
``test_dmm_consumer.py``、入力の上限は ``test_input_limits.py``、壊れたフレームは
``test_malformed_frames.py``、流量の上限は ``test_throttle.py``、節目のログは
``test_lifecycle_logs.py``、在室情報が消えたルームは ``test_presence_lost.py``、入室数の集計は
``test_entries.py``。
"""

import asyncio
import uuid

import pytest
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from django.db import DatabaseError
from django.utils import timezone
lazy from channels.testing import WebsocketCommunicator

from . import consumers, presence, repository
from .consumers import AnimePartyConsumer
from .factories import (
    CREATE_OPTION,
    AnimeRoomFactory,
    anyone_in_any_room,
    enter,
    is_in_any_room,
    leave_room,
    pending_effects,
    pending_reactions,
    react,
    reaction_stats,
    stored_room,
)
from .format import (
    EFFECT_TYPE_MAX_LENGTH,
    OPERATION_MAX_LENGTH,
    REACTION_TYPE_MAX_LENGTH,
    Reaction,
    RoomSend,
    ServerMessage,
)
from .models import (
    ANIME_STORE,
    DEFAULT_USER_ICON,
    EffectType,
    ReactionType,
    Room,
)
from .testing import (
    Party,
    connect,
    create,
    disconnect,
    drain,
    events,
    is_alive,
    join,
    received_before_a_rejection,
    recv_all,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
    settled,
    spectate,
)

pytestmark = pytest.mark.django_db(transaction=True)

ROOM_DELETED = {"action": "server_message", "message_type": "room_deleted"}

# ルーム設定の 3 つ（``Room`` の列 · ``room_setting`` の項目）。
SETTING_FIELDS = ("one_way", "owner_leave_delete", "disable_reaction")
ALL_OFF = dict.fromkeys(SETTING_FIELDS, False)
ALL_ON = dict.fromkeys(SETTING_FIELDS, True)

# 在室者だけが送れる action と、在室者が送れば受け付けられる中身（どれもルームか本人に何かを起こす）。
MEMBER_ACTIONS = {
    "video_operation": {
        "operation": "seek",
        "option": {**CREATE_OPTION, "time": 100.0},
    },
    "sync_request": {},
    "ping": {"client_time": 1},
    "operation_notification": {"operation": "seeked"},
    "reaction": {"reaction_type": "smile"},
    "effect": {"effect_type": "fireworks"},
    "user_list": {},
    "delete_room": {},
    "update_setting": ALL_ON,
}

# ルームへ配る action（ルーム設定の効き目を確かめる）。
BROADCAST_ACTIONS = ("video_operation", "operation_notification", "reaction", "effect")


def _setting_message(**setting: bool) -> dict:
    """``room_setting`` のメッセージ。省いた項目は ``False``。"""
    return {"action": "room_setting", **ALL_OFF, **setting}


@database_sync_to_async
def _stored_setting(room_id: object) -> dict:
    """ルームの行にある設定。"""
    return Room.objects.filter(room_id=room_id).values(*SETTING_FIELDS).get()


@database_sync_to_async
def _stored_rooms() -> list[dict]:
    """ルームの行の全部（論理削除したものも）。"""
    return list(Room.objects.order_by("pk").values())


def _presence_snapshot() -> dict:
    """在室情報（Redis）の全部のキーと値。"""
    client = presence._client()
    readers = {
        "hash": client.hgetall,
        "zset": lambda key: client.zrange(key, 0, -1, withscores=True),
        "string": client.get,
    }
    return {
        key: readers[client.type(key)](key) for key in sorted(client.keys("dparty:*"))
    }


def _counts(room_id: object) -> dict:
    """ルームで数えている、まだ統計に入っていないリアクションとエフェクト。"""
    return {
        "reaction": presence.reaction_counts(room_id),
        "effect": presence.effect_counts(room_id),
    }


def _hosts(room_id: object) -> list[str]:
    """在室情報でホストになっている人の名前。"""
    return [
        member["user_name"]
        for member in presence.list_members(room_id)
        if member["is_host"]
    ]


async def _update_setting(party: Party, **setting: bool) -> None:
    """ホストが設定を変え、在室者の全員へ ``room_setting`` が届くのを待つ。"""
    await send_action(party.host, "update_setting", **setting)
    for member in party.members:
        await recv_until(member, "room_setting")


async def _rejected_as_unknown(communicator: WebsocketCommunicator) -> None:
    """未知の action を送り、次に届くのがその 405 であることを確かめる。

    在室者でない接続にも答えるので、それより前に送ったものの処理が終わったことが分かる。
    """
    await send_action(communicator, "no_such_action", request_id=98)
    rejected = await communicator.receive_json_from()
    assert (rejected["action"], rejected["response_status"]) == ("no_such_action", 405)


def _hand_over_quietly(party: Party) -> None:
    """ホストを在室情報から外して最も早く入ったゲストへ委譲し、どの接続にも知らせない。

    別の接続（別のワーカー）の委譲に選ばれ、``host_change`` がまだ届いていない接続を作る。
    選ばれたゲストの接続の手元の ``is_host`` は ``False`` のまま。
    """
    leave_room(party.room_id, party.created["user"]["user_id"])
    promoted = presence.promote_next_host(party.room_id)
    assert str(promoted) == party.joined[0]["user"]["user_id"]


async def _unknown_room_id() -> str | None:
    """どこにも無いルーム。"""
    return str(uuid.uuid4())


async def _malformed_room_id() -> str | None:
    """UUID として読めない値。"""
    return "not-a-uuid"


async def _no_room_id() -> str | None:
    """``room_id`` を送らない。"""
    return None


async def _closed_room_id() -> str | None:
    """閉じた（論理削除した）ルーム。"""
    room = await database_sync_to_async(AnimeRoomFactory)()
    await database_sync_to_async(room.delete)()
    return str(room.room_id)


# 入室 · 観覧できないルームの ``room_id``（``None`` なら送らない）を作る関数。
ROOMS_NOT_TO_ENTER = [
    pytest.param(_unknown_room_id, id="unknown"),
    pytest.param(_malformed_room_id, id="malformed"),
    pytest.param(_no_room_id, id="missing"),
    pytest.param(_closed_room_id, id="closed"),
]


class TestCreate:
    """``create`` はルームを作り、作った人をホストとして入れる。"""

    @pytest.mark.parametrize(
        ("fields", "icon"),
        [({"user_icon": "FaCat"}, "FaCat"), ({}, DEFAULT_USER_ICON)],
        ids=["given", "omitted"],
    )
    async def test_create_opens_a_room_with_the_creator_as_its_host(self, fields, icon):
        """応答の ``user`` は送った名前とアイコンのホスト。ルームの行には話と題名を持つ。

        ``user_icon`` を省けば既定のアイコンにする（``user_icon`` を送らない前の版の拡張機能のため）。
        """
        host = await connect()

        created = await create(
            host,
            user_name="作った人",
            part_id="123456",
            title="鬼滅の刃 - 第1話 - 残酷",
            **fields,
        )

        assert created["user"] == {
            "user_id": created["user"]["user_id"],
            "user_name": "作った人",
            "user_icon": icon,
            "is_host": True,
        }
        assert presence.list_members(created["room_id"]) == [created["user"]]
        room = await stored_room(created["room_id"])
        assert (room.service, room.part_id, room.title) == (
            ANIME_STORE.key,
            "123456",
            "鬼滅の刃 - 第1話 - 残酷",
        )
        assert await is_alive(created["room_id"])
        await disconnect(host)


class TestJoin:
    """``join`` は続いているルームにだけ入れ、入ったことをルームの全員へ知らせる。"""

    async def test_join_adds_the_guest_and_tells_everyone_in_the_room(self):
        """入った人はホストではなく、``user_icon`` を省けば既定のアイコン。在室者へは ``user_add`` と一覧。"""
        host = await connect()
        created = await create(host)
        guest = await connect()

        joined = await join(guest, created["room_id"], user_name="guest")

        assert joined["room_id"] == created["room_id"]
        assert joined["user"] == {
            "user_id": joined["user"]["user_id"],
            "user_name": "guest",
            "user_icon": DEFAULT_USER_ICON,
            "is_host": False,
        }
        told = {
            message["action"]: message
            for message in await recv_all(host, "user_add", "user_list")
        }
        assert told["user_add"]["user"] == joined["user"]
        assert told["user_list"]["user_list"] == [created["user"], joined["user"]]
        await disconnect(host, guest)

    @pytest.mark.parametrize("room_id_of", ROOMS_NOT_TO_ENTER)
    async def test_join_to_a_room_that_cannot_be_entered_fails(self, room_id_of):
        """``failed_join`` を返して接続を閉じ、誰も入室させない。"""
        room_id = await room_id_of()
        communicator = await connect()

        await send_action(
            communicator,
            "join",
            user_name="guest",
            **({} if room_id is None else {"room_id": room_id}),
        )

        assert await communicator.receive_json_from() == {
            "action": "server_message",
            "message_type": "failed_join",
        }
        assert (await communicator.receive_output())["type"] == "websocket.close"
        assert not anyone_in_any_room()
        await disconnect(communicator)


class TestActionsFromOutsideTheRoom:
    """在室者でない接続（入室前 · 観覧）からの在室者の action は、何も起こさない。

    本人へ答えず、ルームへ配らず、何も保存しない。接続は切らない。
    """

    def test_every_member_action_is_tried(self):
        """在室者の action を足したら ``MEMBER_ACTIONS`` にも足す（ここでの確かめから漏れないように）。"""
        entering = {"create", "join", "spectate", "leave"}

        assert set(MEMBER_ACTIONS) == AnimePartyConsumer.available_actions - entering

    @pytest.mark.parametrize(
        ("action", "fields"), list(MEMBER_ACTIONS.items()), ids=list(MEMBER_ACTIONS)
    )
    async def test_actions_before_entering_a_room_are_ignored(self, action, fields):
        """入室前の接続の action では、ルームも在室情報もできない。"""
        communicator = await connect()

        await send_action(communicator, action, **fields)

        await _rejected_as_unknown(communicator)
        assert await communicator.receive_nothing()
        assert not await database_sync_to_async(Room.objects.exists)()
        assert presence._client().keys("dparty:*") == []
        await disconnect(communicator)

    @pytest.mark.parametrize(
        ("action", "fields"), list(MEMBER_ACTIONS.items()), ids=list(MEMBER_ACTIONS)
    )
    async def test_actions_from_a_spectator_are_ignored(self, action, fields):
        """観覧の接続（タイマー画面）は読むだけ。ルームの在室情報も行も変えない。"""
        host = await connect()
        created = await create(host)
        spectator = await connect()
        await spectate(spectator, created["room_id"])
        before = (_presence_snapshot(), await _stored_rooms())

        await send_action(spectator, action, **fields)

        await _rejected_as_unknown(spectator)
        assert await spectator.receive_nothing()
        assert await host.receive_nothing()
        assert (_presence_snapshot(), await _stored_rooms()) == before
        await disconnect(host, spectator)


class TestLeave:
    """``leave`` は、すぐに在室者から外し、残った人へ知らせる。

    検証エラーでの切断は ``test_reconnect.py`` の ``TestDisconnect`` と ``test_error_logs.py`` の
    ``TestInvalidMessage``。
    """

    async def test_leave_closes_the_connection_and_removes_the_user(self):
        """退室は close より先に済む（close の後の配信で落ちても、在室のまま残らない）。"""
        party = await room_with_guests()
        guest, guest_user = party.guests[0], party.joined[0]["user"]

        await send_action(guest, "leave")

        assert await guest.receive_output() == {"type": "websocket.close", "code": 1000}
        assert not is_in_any_room(guest_user["user_id"])
        await disconnect(guest)
        assert (await recv_until(party.host, "leave"))["user"] == guest_user
        user_list = await recv_until(party.host, "user_list")
        assert user_list["user_list"] == [party.created["user"]]
        assert await is_alive(party.room_id)
        await disconnect(party.host)


class TestHostDeparture:
    """ホストが抜けたら、最も早く入ったゲストへ委譲する。``owner_leave_delete`` ならルームを消す。"""

    @pytest.mark.parametrize(
        "setting",
        [{}, {"one_way": True}, {"disable_reaction": True}],
        ids=["no_setting", "one_way", "disable_reaction"],
    )
    async def test_the_host_leaving_hands_the_role_to_the_earliest_guest(self, setting):
        """``host_change`` は昇格した本人にだけ届く。``owner_leave_delete`` 以外の設定ではルームを残す。"""
        party = await room_with_guests("first", "second")
        if setting:
            await _update_setting(party, **setting)
        first, second = party.guests

        await disconnect(party.host)

        told_first = [await first.receive_json_from() for _ in range(3)]
        assert [message["action"] for message in told_first] == [
            "server_message",
            "leave",
            "user_list",
        ]
        assert told_first[0]["message_type"] == "host_change"
        assert {
            user["user_name"]: user["is_host"] for user in told_first[2]["user_list"]
        } == {"first": True, "second": False}
        assert [message["action"] for message in await drain(second)] == [
            "leave",
            "user_list",
        ]
        assert await is_alive(party.room_id)
        await disconnect(first, second)

    async def test_the_owner_leaving_deletes_the_room_with_owner_leave_delete(self):
        """残った全員へ ``room_deleted`` だけを送り、ルームを閉じて在室情報を消す（委譲しない）。"""
        party = await room_with_guests("first", "second")
        await _update_setting(party, owner_leave_delete=True)

        await disconnect(party.host)

        for guest in party.guests:
            assert await drain(guest) == [
                {"action": "server_message", "message_type": "room_deleted"}
            ]
        assert not await is_alive(party.room_id)
        assert not presence.room_exists(party.room_id)
        await disconnect(*party.guests)

    async def test_a_guest_leaving_keeps_the_room_even_with_owner_leave_delete(self):
        """消すのはオーナー（ホスト）が抜けたときだけ。"""
        party = await room_with_guests()
        await _update_setting(party, owner_leave_delete=True)

        await disconnect(party.guests[0])

        assert [message["action"] for message in await drain(party.host)] == [
            "leave",
            "user_list",
        ]
        assert await is_alive(party.room_id)
        assert _hosts(party.room_id) == ["host"]
        await disconnect(party.host)

    async def test_host_leave_without_a_successor_still_announces_the_leave(
        self, monkeypatch
    ):
        """人数を数えた直後に残りの全員が抜けた場合。昇格はせず、退室の通知は続ける。"""

        async def nobody(room):
            return False

        monkeypatch.setattr(repository, "promote_next_host", nobody)
        party = await room_with_guests()

        await disconnect(party.host)

        assert [message["action"] for message in await drain(party.guests[0])] == [
            "leave",
            "user_list",
        ]
        await disconnect(*party.guests)


class TestHostRoleIsReadAgain:
    """ホストだけの判断は、接続の手元の ``is_host`` ではなく、在室情報から読み直したホストで決める。

    委譲は別の接続（別のワーカー）が決め、その知らせ（``host_change``）は後から届く。届く前の
    接続でも、選ばれた人はホストとして扱う（``repository.refresh``）。
    """

    async def test_delete_room_from_a_newly_chosen_host_closes_the_room(self):
        """選ばれた人の ``delete_room`` は、``host_change`` が届く前でもルームを閉じる。"""
        party = await room_with_guests()
        _hand_over_quietly(party)

        await send_action(party.guests[0], "delete_room")

        # 自分宛ての ``room_deleted`` は ``delete_room`` を処理し終えてから届く（同じ接続のメッセージは順に
        # 処理される）ので、届いた時点でルームは閉じている。
        deleted = await recv_until(party.guests[0], "server_message")
        assert deleted["message_type"] == "room_deleted"
        assert not await is_alive(party.room_id)
        await party.close()

    async def test_update_setting_from_a_newly_chosen_host_is_applied(self):
        """選ばれた人の ``update_setting`` は、``host_change`` が届く前でも保存して配る。"""
        party = await room_with_guests()
        _hand_over_quietly(party)

        await send_action(party.guests[0], "update_setting", disable_reaction=True)

        assert await recv_until(party.guests[0], "room_setting") == _setting_message(
            disable_reaction=True
        )
        assert await _stored_setting(party.room_id) == {
            **ALL_OFF,
            "disable_reaction": True,
        }
        await party.close()

    async def test_operation_notification_of_a_newly_chosen_host_passes_one_way(self):
        """一方通行でも、選ばれた人の ``operation_notification`` は配る。"""
        party = await room_with_guests("first", "second")
        await _update_setting(party, one_way=True)
        _hand_over_quietly(party)

        await send_action(party.guests[0], "operation_notification", operation="paused")

        notification = await recv_until(party.guests[1], "operation_notification")
        assert notification["user"]["user_id"] == party.joined[0]["user"]["user_id"]
        await party.close()

    async def test_a_newly_chosen_host_leaving_hands_the_role_on(self):
        """選ばれてから何も送らずに抜けても、次の人へ委譲する（ホスト不在のルームを残さない）。"""
        party = await room_with_guests("first", "second")
        _hand_over_quietly(party)
        first, second = party.guests

        await disconnect(first)

        changed = await recv_until(second, "server_message")
        assert changed["message_type"] == "host_change"
        assert _hosts(party.room_id) == ["second"]
        await disconnect(party.host, second)


class TestRoomGracePeriod:
    """最後の 1 人が抜けたルームは、猶予（``ROOM_GRACE_SECONDS``）のあとで空のままなら閉じる。

    猶予の間に誰かが入れば残す。予約はワーカーごとに持つので、閉じる直前にも空かを確かめる。
    """

    async def test_empty_room_is_closed_and_its_reactions_folded(self):
        """閉じるときに、数えていたリアクションを統計へ移す。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        react(room, "S")

        assert await repository.close_room_if_empty(str(room.room_id))

        assert not await is_alive(room.room_id)
        assert pending_reactions(room) == 0
        stat = await database_sync_to_async(reaction_stats(ANIME_STORE).get)()
        assert (stat.reaction_type, stat.count) == ("S", 1)

    async def test_room_someone_came_back_to_is_kept(self):
        """予約を取り消せなかった（別のワーカーへ入り直した）ときも、在室者がいれば閉じない。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        enter(room)

        assert not await repository.close_room_if_empty(str(room.room_id))

        assert await is_alive(room.room_id)

    async def test_room_already_closed_is_left_alone(self):
        """ホストの削除などで閉じた後に予約が走っても、閉じ直さない。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        await database_sync_to_async(room.delete)()
        closed_at = room.deleted_at

        assert not await repository.close_room_if_empty(str(room.room_id))

        stored = await database_sync_to_async(Room.objects.get)(pk=room.pk)
        assert stored.deleted_at == closed_at

    async def test_scheduled_delete_runs_after_the_delay(self):
        """予約は待ち時間の後に空のルームを閉じ、予約の一覧から自分を消す。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        room_id = str(room.room_id)

        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        await consumers._pending_room_deletes[room_id]

        assert not await is_alive(room_id)
        assert room_id not in consumers._pending_room_deletes

    async def test_a_failed_notice_after_closing_is_only_logged(
        self, monkeypatch, caplog
    ):
        """閉じた後の ``room_deleted`` を配れなくても（チャンネルレイヤの失敗）、ルームは閉じたまま記録だけ残す。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        room_id = str(room.room_id)

        async def failing_group_send(*args, **kwargs):
            raise ConnectionError("channel layer is down")

        monkeypatch.setattr(consumers, "_group_send", failing_group_send)
        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        await consumers._pending_room_deletes[room_id]

        assert not await is_alive(room_id)
        (record,) = events(caplog, "room_notify_failed")
        assert record.levelname == "ERROR"

    async def test_cancelled_delete_keeps_the_room(self):
        """取り消した予約はルームを閉じず、予約の一覧からも消える。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        room_id = str(room.room_id)
        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        task = consumers._pending_room_deletes[room_id]

        consumers._cancel_pending_room_delete(room_id)
        await asyncio.wait([task])

        assert task.cancelled()
        assert room_id not in consumers._pending_room_deletes
        assert await is_alive(room_id)

    async def test_rescheduling_replaces_the_previous_task(self):
        """同じルームの予約は 1 つだけ（前の予約は取り消す）。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        room_id = str(room.room_id)
        consumers._schedule_room_delete(await stored_room(room_id))
        first = consumers._pending_room_deletes[room_id]

        consumers._schedule_room_delete(await stored_room(room_id))
        await asyncio.wait([first], timeout=1)

        assert first.cancelled()
        assert consumers._pending_room_deletes[room_id] is not first
        consumers._cancel_pending_room_delete(room_id)

    async def test_the_last_one_out_leaves_the_room_open_for_the_grace(self):
        """猶予の間は入り直せ（瞬断やリロードで共有リンクが ``failed_join`` にならない）、入れば予約を取り消す。"""
        host = await connect()
        room_id = (await create(host))["room_id"]
        await disconnect(host)
        pending = consumers._pending_room_deletes[room_id]

        guest = await connect()
        await join(guest, room_id)

        await asyncio.wait([pending], timeout=1)
        assert pending.cancelled()
        assert await is_alive(room_id)
        await disconnect(guest)
        consumers._cancel_pending_room_delete(room_id)


class TestVideoOperation:
    """``video_operation`` の中継の形（規則そのものは ``test_playback_sync.py``、話の id の長さは ``test_input_limits.py``）。"""

    async def test_player_state_arrives_in_the_shape_the_extension_reads(self):
        """拡張機能は ``paused`` / ``rate`` を bool / number で送り、文字列で受け取る。送り主へは返さない。"""
        party = await room_with_guests()
        host, guest = party.host, party.guests[0]
        option = {
            "time": 754.25,
            "src": "blob:https://example/x",
            "paused": True,
            "rate": 1.5,
            "part_id": "1",
        }
        for operation in ("ratechange", "seek"):
            await send_action(
                host,
                "video_operation",
                operation=operation,
                title="第2話",
                option=option,
            )
        await recv_until(guest, "video_operation")

        relayed = await guest.receive_json_from()
        # 再生状態（タイムライン）の中身は test_playback_sync.py で確かめる。
        state = relayed.pop("state")
        assert relayed == {
            "action": "video_operation",
            "room_id": party.room_id,
            "operation": "seek",
            "user": party.created["user"],
            "title": "第2話",
            "option": {
                "time": 754.25,
                "src": "blob:https://example/x",
                "paused": "True",
                "rate": "1.5",
                "part_id": "1",
            },
        }
        # create · ratechange · seek の 3 回で状態が変わった。
        assert state["rev"] == 3
        await settled(host)
        await party.close()


class TestSyncRequest:
    """``sync_request`` はサーバーが持つ状態から本人へ答える（答えの中身は ``test_playback_sync.py``）。"""

    async def test_sync_request_in_a_room_without_a_timeline_gets_no_answer(self):
        """状態の無いルームでは答えず、ホストにも回さない。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        host, asker = await connect(), await connect()
        # 最初に入った人がホストになる。
        await join(host, room.room_id, user_name="host")
        await join(asker, room.room_id, user_name="asker")
        await recv_all(host, "user_add", "user_list")

        await send_action(asker, "sync_request")

        await settled(asker)
        assert await host.receive_nothing()
        await disconnect(host, asker)

    async def test_sync_response_from_an_old_host_is_an_unknown_action(self):
        """前の版のホストが ``sync_request`` に答える ``sync_response`` は受け付けず（405）、誰にも配らない。"""
        party = await room_with_guests()

        await send_action(
            party.host,
            "sync_response",
            to_user=party.joined[0]["user"],
            option=CREATE_OPTION,
        )

        rejected = await party.host.receive_json_from()
        assert (rejected["action"], rejected["response_status"]) == (
            "sync_response",
            405,
        )
        assert await party.guests[0].receive_nothing()
        await party.close()


class TestOperationNotification:
    """``operation_notification`` は送り主以外へ配る（一方通行での扱いは ``TestRoomSetting``）。"""

    async def test_operation_notification_is_broadcast_to_the_others(self):
        """配るだけの値なので、長すぎる ``operation`` は切り詰める。"""
        party = await room_with_guests()
        guest = party.guests[0]

        await send_action(
            guest, "operation_notification", operation="x" * (OPERATION_MAX_LENGTH + 1)
        )

        assert await party.host.receive_json_from() == {
            "action": "operation_notification",
            "room_id": party.room_id,
            "operation": "x" * OPERATION_MAX_LENGTH,
            "user": party.joined[0]["user"],
        }
        await settled(guest)
        await party.close()


class TestUserList:
    """``user_list`` は聞いた本人にだけ、在室者を入室順に答える。"""

    async def test_user_list_is_returned_to_the_requester_only(self):
        """聞いた本人にだけ答え、ほかの在室者へは配らない。"""
        party = await room_with_guests()

        await send_action(party.guests[0], "user_list")

        user_list = await party.guests[0].receive_json_from()
        assert user_list == {
            "action": "user_list",
            "user_list": [party.created["user"], party.joined[0]["user"]],
        }
        assert await party.host.receive_nothing()
        await party.close()


KNOWN_KINDS = [
    *(
        pytest.param(
            "reaction",
            "reaction_type",
            reaction.name,
            reaction.value,
            id=f"reaction-{reaction.name}",
        )
        for reaction in ReactionType
    ),
    *(
        pytest.param(
            "effect", "effect_type", effect.value, effect.value, id=f"effect-{effect}"
        )
        for effect in EffectType
    ),
]
UNKNOWN_KINDS = [
    # 拡張機能のエクストラリアクション（Noto の絵文字のコードポイント）。
    pytest.param("reaction", "reaction_type", "1f600", id="reaction-extra"),
    pytest.param(
        "reaction",
        "reaction_type",
        "x" * REACTION_TYPE_MAX_LENGTH,
        id="reaction-at_the_length_limit",
    ),
    # 拡張機能が先に足した種類。
    pytest.param("effect", "effect_type", "meteor", id="effect-not_listed_yet"),
    pytest.param(
        "effect",
        "effect_type",
        "x" * EFFECT_TYPE_MAX_LENGTH,
        id="effect-at_the_length_limit",
    ),
]
INVALID_KINDS = [
    pytest.param(action, field, value, id=f"{action}-{case}")
    for action, field, limit in (
        ("reaction", "reaction_type", REACTION_TYPE_MAX_LENGTH),
        ("effect", "effect_type", EFFECT_TYPE_MAX_LENGTH),
    )
    for case, value in (
        ("too_long", "x" * (limit + 1)),
        ("null", None),
        ("number", 1),
        ("list", ["fireworks"]),
    )
]


class TestReactionsAndEffects:
    """リアクション · エフェクトは送り主以外へ配り、知っている種類だけを数える。

    送り主の画面には拡張機能が自分で出すので、送り返さない。文字列でない · 長すぎる種類は
    配らない。リアクション禁止のルームでの扱いは ``TestRoomSetting``。
    """

    @pytest.mark.parametrize(("action", "field", "sent", "stored"), KNOWN_KINDS)
    async def test_a_known_kind_is_broadcast_and_counted(
        self, action, field, sent, stored
    ):
        """リアクションは名前（``fav`` など）で届き、値（``F`` など）で数える。エフェクトは値のまま。

        リアクションとエフェクトは別々に数える（統計の表が違う）。
        """
        party = await room_with_guests()
        guest = party.guests[0]

        await send_action(guest, action, **{field: sent})

        assert await party.host.receive_json_from() == {
            "action": action,
            field: sent,
            "user": party.joined[0]["user"],
        }
        await settled(guest)
        expected = {"reaction": {}, "effect": {}}
        expected[action] = {(timezone.localdate(), stored): 1}
        assert _counts(party.room_id) == expected
        await party.close()

    @pytest.mark.parametrize(("action", "field", "sent"), UNKNOWN_KINDS)
    async def test_an_unknown_kind_is_broadcast_without_being_counted(
        self, action, field, sent
    ):
        """知らない種類は配るが、統計には入れない（拡張機能が先に種類を足しても、統計に知らない値が入らない）。"""
        party = await room_with_guests()
        guest = party.guests[0]

        await send_action(guest, action, **{field: sent})

        assert await party.host.receive_json_from() == {
            "action": action,
            field: sent,
            "user": party.joined[0]["user"],
        }
        await round_trip(guest)
        assert _counts(party.room_id) == {"reaction": {}, "effect": {}}
        await party.close()

    @pytest.mark.parametrize(("action", "field", "sent"), INVALID_KINDS)
    async def test_an_invalid_kind_is_dropped(self, action, field, sent):
        """配らず、数えもしない。接続は切らない（ルームの全接続へ渡る値なので、壊れたものは捨てるだけ）。"""
        party = await room_with_guests()
        guest = party.guests[0]

        await send_action(guest, action, **{field: sent})

        await round_trip(guest)
        assert await party.host.receive_nothing()
        assert _counts(party.room_id) == {"reaction": {}, "effect": {}}
        await party.close()


@database_sync_to_async
def _reaction_stats() -> list[tuple[str, int]]:
    """dアニメストアのリアクションの統計（種別と件数）。"""
    return list(reaction_stats(ANIME_STORE).values_list("reaction_type", "count"))


class TestDeleteRoom:
    """``delete_room`` はホストだけができ、ルームを閉じてから全員へ ``room_deleted`` を送る。"""

    async def test_the_host_closes_the_room_for_everyone(self):
        """観覧の接続にも知らせる。閉じたルームの在室情報は消え、数えていたリアクションは統計へ移す。"""
        party = await room_with_guests()
        spectator = await connect()
        await spectate(spectator, party.room_id)
        for member in party.members:
            await send_action(member, "reaction", reaction_type="smile")
            await round_trip(member)

        await send_action(party.host, "delete_room")

        # 自分宛ての配信は、送った action の処理（ルームを閉じる）が終わってから届く。ホストが
        # 受け取った時点で閉じ終えているので、ホスト（members の先頭）から受け取る。
        for communicator in (*party.members, spectator):
            deleted = await recv_until(communicator, "server_message")
            assert deleted["message_type"] == "room_deleted"
        assert not await is_alive(party.room_id)
        assert not presence.room_exists(party.room_id)
        assert pending_reactions(party.room_id) == 0
        assert await _reaction_stats() == [("S", 2)]
        await disconnect(*party.members, spectator)

    async def test_a_guest_cannot_delete_the_room(self):
        """ゲストの ``delete_room`` は何も起こさない（ルームも在室者もそのまま、誰にも何も届かない）。"""
        party = await room_with_guests()

        await send_action(party.guests[0], "delete_room")

        await settled(party.guests[0])
        assert await party.host.receive_nothing()
        assert await is_alive(party.room_id)
        assert presence.count_members(party.room_id) == 2
        await party.close()

    async def test_connections_leave_the_closed_room(self, monkeypatch):
        """``room_deleted`` を受けた接続はルームから外れ、その後の action はルームへ届かない。

        閉じたルームへのリアクション · エフェクトで Redis の数（72 時間残るキー）を作り直さず、``delete_room`` の
        連打で閉じたルームを閉じ直す DB のトランザクションも繰り返さない。同じ接続で別のルームも作れない
        （ルームを作っては閉じて、行を増やし続けさせない）。
        """
        party = await room_with_guests()
        guest = party.guests[0]
        closed: list[object] = []
        close_room = repository.close_room

        async def counting_close_room(room):
            closed.append(room.room_id)
            return await close_room(room)

        monkeypatch.setattr(repository, "close_room", counting_close_room)
        await send_action(party.host, "delete_room")
        for member in party.members:
            deleted = await recv_until(member, "server_message")
            assert deleted["message_type"] == "room_deleted"

        for _ in range(3):
            await send_action(party.host, "delete_room")
        await send_action(guest, "reaction", reaction_type="smile")
        await send_action(guest, "effect", effect_type="fireworks")
        await send_action(
            guest, "create", option=CREATE_OPTION, user_name="again", part_id="2"
        )

        for member in party.members:
            assert await received_before_a_rejection(member) == []
        assert len(closed) == 1
        assert presence._client().keys(f"dparty:room:{party.room_id}:*") == []
        assert len(await _stored_rooms()) == 1
        await party.close()

    async def test_a_room_that_fails_to_close_keeps_its_members(self, monkeypatch):
        """閉じるのに失敗したら（DB の一時的な失敗など）、``room_deleted`` は配らず、誰もルームから外さない。

        配ってから閉じると、外れた接続は切断しても退室にならず、閉じ損ねたルームに在室者が残る。
        """
        party = await room_with_guests()
        guest = party.guests[0]

        async def failing_close_room(room):
            raise DatabaseError("connection lost")

        monkeypatch.setattr(repository, "close_room", failing_close_room)
        await send_action(party.host, "delete_room")

        # ホストの接続は想定外の例外で閉じる（1011。離席になる）。
        assert (await party.host.receive_output())["type"] == "websocket.close"
        # ゲストには何も届かず、在室者のまま（ルームの action に答える）。
        assert await received_before_a_rejection(guest) == []
        await round_trip(guest)
        assert await is_alive(party.room_id)
        assert presence.count_members(party.room_id) == 2
        await party.close()

    async def test_nothing_is_passed_on_after_leaving_the_room(self):
        """外れた後に届いた配信（同じルームの 2 通目の ``room_deleted`` など。ホストの削除と cron の期限切れが
        重なった）は渡さない。接続は落ちない。"""
        party = await room_with_guests()
        layer = get_channel_layer()
        # 外れた後はグループから引けないので、在室者の接続の channel 名を先に控えておく。
        channels = list(layer.groups[party.room_id])
        await send_action(party.host, "delete_room")
        for member in party.members:
            deleted = await recv_until(member, "server_message")
            assert deleted["message_type"] == "room_deleted"

        for channel in channels:
            for response in (
                ServerMessage(message_type="room_deleted"),
                Reaction(reaction_type="smile", user=party.created["user"]),
            ):
                await layer.send(
                    channel,
                    RoomSend(response=response, sender_channel_name="").model_dump(
                        mode="json"
                    ),
                )
        # チャンネルレイヤから受け取り終えるまで待つ（受け取ったものは、次の WebSocket のフレームより先に処理する）。
        # 待ち行列はチャンネルレイヤの持ち物で、空になったことを知らせる Event が無いので、見に行って待つ。
        while _any_queued(layer, channels):  # noqa: ASYNC110
            await asyncio.sleep(0.01)

        for member in party.members:
            assert await received_before_a_rejection(member) == []
        await party.close()


def _any_queued(layer, channels: list[str]) -> bool:
    """``channels`` のどれかに、まだ受け取られていない配信があるか（``InMemoryChannelLayer``）。"""
    return any(
        not layer.channels.get(channel, asyncio.Queue()).empty() for channel in channels
    )


async def _send_broadcast_actions(
    member: WebsocketCommunicator, seek_to: float
) -> None:
    """``BROADCAST_ACTIONS`` を 1 回ずつ送り、続けて送る ``sync_request`` の答えを待つ。

    答えが返れば、先に送ったものの処理は終わっている。答えが返ることで、どの設定でも
    ``sync_request`` を止めないことも確かめる。``seek_to`` は送り主ごとに変える（同じ位置への
    シークは状態を変えないので配られない）。
    """
    await send_action(
        member,
        "video_operation",
        operation="seek",
        option={**CREATE_OPTION, "time": seek_to},
    )
    await send_action(member, "operation_notification", operation="seeked")
    await send_action(member, "reaction", reaction_type="smile")
    await send_action(member, "effect", effect_type="fireworks")
    await send_action(member, "sync_request")
    await recv_until(member, "sync_response")


class TestRoomSetting:
    """ルーム設定は作成時にすべて ``False``。ホストだけが変えられ、変えたら全員へ配る。

    それぞれの設定は、受け持ちの action だけを止める（``owner_leave_delete`` の効き目は
    ``TestHostDeparture``）。
    """

    async def test_create_starts_with_every_setting_off(self):
        """作った人へ既定の設定を送り、ルームの行にも既定の値で持つ。"""
        host = await connect()

        await send_action(
            host, "create", option=CREATE_OPTION, user_name="host", part_id="1"
        )

        told = {
            message["action"]: message
            for message in await recv_all(host, "create", "user_list", "room_setting")
        }
        assert told["room_setting"] == _setting_message()
        assert await _stored_setting(told["create"]["room_id"]) == ALL_OFF
        await disconnect(host)

    async def test_the_hosts_update_is_stored_and_pushed_to_everyone(self):
        """ホストの ``update_setting`` は保存し、本人を含む在室者の全員へ ``room_setting`` を配る。"""
        party = await room_with_guests()

        await send_action(party.host, "update_setting", **ALL_ON)

        for member in party.members:
            assert await member.receive_json_from() == _setting_message(**ALL_ON)
        assert await _stored_setting(party.room_id) == ALL_ON
        await party.close()

    async def test_an_update_turns_off_the_settings_it_leaves_out(self):
        """``update_setting`` は 3 つの全部を表す（部分の更新ではない）。省いた項目は ``False`` にする。"""
        party = await room_with_guests()
        await _update_setting(party, **ALL_ON)

        await send_action(party.host, "update_setting", one_way=True)

        assert await recv_until(party.guests[0], "room_setting") == _setting_message(
            one_way=True
        )
        assert await _stored_setting(party.room_id) == {**ALL_OFF, "one_way": True}
        await party.close()

    async def test_a_guest_cannot_change_the_setting(self):
        """ゲストの ``update_setting`` は保存も配信もしない。"""
        party = await room_with_guests()

        await send_action(party.guests[0], "update_setting", **ALL_ON)

        await settled(party.guests[0])
        assert await party.host.receive_nothing()
        assert await _stored_setting(party.room_id) == ALL_OFF
        await party.close()

    async def test_newcomer_is_told_the_current_setting(self):
        """後から入った人へは、入室の応答に続けて今の設定を送る。"""
        party = await room_with_guests()
        await _update_setting(party, owner_leave_delete=True, disable_reaction=True)
        newcomer = await connect()

        await join(newcomer, party.room_id, keep_rest=True)

        assert await recv_until(newcomer, "room_setting") == _setting_message(
            owner_leave_delete=True, disable_reaction=True
        )
        await disconnect(newcomer, *party.members)

    @pytest.mark.parametrize(
        ("setting", "held_back_from_guests", "held_back_from_the_host"),
        [
            pytest.param({}, set(), set(), id="no_setting"),
            pytest.param(
                {"one_way": True},
                {"video_operation", "operation_notification"},
                set(),
                id="one_way",
            ),
            pytest.param(
                {"owner_leave_delete": True}, set(), set(), id="owner_leave_delete"
            ),
            pytest.param(
                {"disable_reaction": True},
                {"reaction", "effect"},
                {"reaction", "effect"},
                id="disable_reaction",
            ),
        ],
    )
    async def test_each_setting_holds_back_only_its_own_actions(
        self, setting, held_back_from_guests, held_back_from_the_host
    ):
        """配る action のうち、設定の受け持ちだけを止める。止めたリアクション · エフェクトは数えない。

        どの接続も手元に持つ設定で判断するので、ゲストは設定を知る 3 通り（入室中に配られた ·
        後から入った · 離席から戻った）のそれぞれで確かめる。どれかで読み漏らすと止まらない。
        """
        party = await room_with_guests("pushed", "resumed", "watcher")
        pushed, away, watcher = party.guests
        # 回線が切れた（離席。在室者のまま戻りを待つ）。
        await away.disconnect(code=1012)
        if setting:
            await send_action(party.host, "update_setting", **setting)
            for member in (party.host, pushed):
                await recv_until(member, "room_setting")
        late = await connect()
        await join(late, party.room_id, user_name="late")
        back = await connect()
        resumed = await join(
            back, party.room_id, resume_token=party.joined[1]["resume_token"]
        )
        assert resumed["user"] == party.joined[1]["user"]

        for member, seek_to in ((pushed, 100), (late, 200), (back, 300)):
            await _send_broadcast_actions(member, seek_to)
        await _send_broadcast_actions(party.host, 400)

        # 何も送らない在室者（watcher）は、ほかの全員の配信を受け取る（入退室の知らせ · 設定は数えない）。
        delivered = sorted(
            (message["user"]["user_name"], message["action"])
            for message in await drain(watcher)
            if message["action"] in BROADCAST_ACTIONS
        )
        expected = sorted(
            [
                (name, action)
                for name in ("pushed", "late", "resumed")
                for action in BROADCAST_ACTIONS
                if action not in held_back_from_guests
            ]
            + [
                ("host", action)
                for action in BROADCAST_ACTIONS
                if action not in held_back_from_the_host
            ]
        )
        assert delivered == expected
        assert pending_reactions(party.room_id) == sum(
            action == "reaction" for _, action in expected
        )
        assert pending_effects(party.room_id) == sum(
            action == "effect" for _, action in expected
        )
        await disconnect(party.host, pushed, watcher, late, back)


class TestSpectate:
    """観覧（``spectate``）はルームの配信を受け取るだけで、在室者にならない。

    人数 · 一覧 · ホストの委譲 · 空ルームの削除に関わらない。応答に載せる再生状態は
    ``test_playback_sync.py``。
    """

    async def test_a_spectator_receives_broadcasts_without_being_listed(self):
        """観覧を始めても在室者へは知らせず、一覧にも出ない。"""
        party = await room_with_guests()
        spectator = await connect()

        assert (await spectate(spectator, party.room_id))["room_id"] == party.room_id
        # 応答が返った時点で、観覧の処理は終わっている。
        assert await party.host.receive_nothing()
        assert presence.list_members(party.room_id) == [
            party.created["user"],
            party.joined[0]["user"],
        ]
        await send_action(
            party.host,
            "video_operation",
            operation="loaded",
            title="第2話",
            option={**CREATE_OPTION, "part_id": "2"},
            from_part_id="1",
        )
        relayed = await recv_until(spectator, "video_operation")
        assert (relayed["title"], relayed["option"]["part_id"]) == ("第2話", "2")
        await disconnect(*party.members, spectator)

    @pytest.mark.parametrize("room_id_of", ROOMS_NOT_TO_ENTER)
    async def test_spectating_a_room_that_cannot_be_entered_fails(self, room_id_of):
        """``failed_spectate`` を返して接続を閉じる。"""
        room_id = await room_id_of()
        spectator = await connect()

        await send_action(
            spectator, "spectate", **({} if room_id is None else {"room_id": room_id})
        )

        assert await spectator.receive_json_from() == {
            "action": "server_message",
            "message_type": "failed_spectate",
        }
        assert (await spectator.receive_output())["type"] == "websocket.close"
        await disconnect(spectator)

    async def test_a_spectator_survives_messages_meant_for_the_host(self):
        """ホスト宛ての配信（委譲の ``host_change``）が届いても、観覧の接続は落ちない。

        観覧の接続は参加者を持たない。``host_send`` が参加者を前提にすると、ここで接続ごと落ちる。
        """
        party = await room_with_guests()
        spectator = await connect()
        await spectate(spectator, party.room_id)
        guest = party.guests[0]

        await disconnect(party.host)
        # ゲストへ一覧が届いた時点で、観覧の接続へも委譲の配信は出ている（ホストの退室の後始末は
        # ``host_change`` → ``leave`` → ``user_list`` の順に配る）。
        await recv_until(guest, "user_list")
        await send_action(
            guest,
            "video_operation",
            operation="seek",
            option={**CREATE_OPTION, "time": 100.0},
        )

        # 観覧へは、委譲 · 退室の知らせは渡さない。落ちていなければ、次に届くのはこの操作。
        assert (await spectator.receive_json_from())["operation"] == "seek"
        await disconnect(guest, spectator)

    async def test_a_spectator_is_told_only_the_playback_and_the_end(self):
        """観覧へ届くのは再生の操作（操作した人を除く）と、ルームの終わりの知らせだけ。

        入退室 · 一覧 · リアクション · エフェクト · 操作の通知 · 設定は渡さない。観覧は一覧に出ないので、
        渡すと在室者から見えないまま、誰がいて何をしているかをうかがえてしまう。
        """
        party = await room_with_guests()
        guest = party.guests[0]
        spectator = await connect()
        await spectate(spectator, party.room_id)
        newcomer = await connect()
        await join(newcomer, party.room_id, user_name="newcomer")
        await send_action(guest, "reaction", reaction_type="smile")
        await send_action(guest, "effect", effect_type="fireworks")
        await send_action(guest, "operation_notification", operation="seeked")
        await round_trip(guest)
        await send_action(party.host, "update_setting", disable_reaction=False)
        await recv_until(party.host, "room_setting")
        # 切断を待つと、退室の後始末（``leave`` · ``user_list`` の配信）も終わっている。
        await disconnect(newcomer)

        # 番兵の操作が、観覧へ最初に届くもの（それより前の配信は 1 つも渡っていない）。
        await send_action(
            party.host,
            "video_operation",
            operation="seek",
            title="第1話",
            option={**CREATE_OPTION, "time": 30.0},
        )
        relayed = await spectator.receive_json_from()
        assert relayed["action"] == "video_operation"
        assert (relayed["operation"], relayed["title"]) == ("seek", "第1話")
        assert relayed["option"]["time"] == 30.0
        assert "user" not in relayed
        await send_action(party.host, "delete_room")
        assert await spectator.receive_json_from() == {
            "action": "server_message",
            "message_type": "room_deleted",
        }
        await disconnect(*party.members, spectator)

    async def test_a_spectator_is_told_when_the_empty_room_closes(self, monkeypatch):
        """全員が抜けて猶予つきの削除で閉じたルームでも、観覧へ ``room_deleted`` を配る（タイマー画面が「終了」を
        出す）。観覧はルームから外れ、しばらくして接続も閉じる。"""
        host = await connect()
        room_id = (await create(host))["room_id"]
        spectator = await connect()
        await spectate(spectator, room_id)
        # ルームから外れたときに、この待ち時間でタイマーが始まる。
        monkeypatch.setattr(consumers, "IDLE_TIMEOUT_SECONDS", 0.05)
        await disconnect(host)

        # 猶予（60 秒）を待たずに、予約した削除を今すぐ走らせる。
        consumers._schedule_room_delete(await stored_room(room_id), delay=0)
        await consumers._pending_room_deletes[room_id]

        assert not await is_alive(room_id)
        assert await spectator.receive_json_from() == ROOM_DELETED
        assert (await spectator.receive_output())["type"] == "websocket.close"
        await disconnect(spectator)

    async def test_spectator_disconnect_leaves_the_room_untouched(self):
        """観覧の切断では、退室の通知も人数の変化も無く、削除も予約しない。"""
        party = await room_with_guests()
        spectator = await connect()
        await spectate(spectator, party.room_id)

        await disconnect(spectator)

        assert await party.host.receive_nothing()
        assert presence.count_members(party.room_id) == 2
        assert await is_alive(party.room_id)
        assert party.room_id not in consumers._pending_room_deletes
        await party.close()

    async def test_spectator_neither_keeps_the_room_open_nor_becomes_host(self):
        """観覧だけが残ったルームは無人として扱い、猶予のあとで閉じる。"""
        host = await connect()
        room_id = (await create(host))["room_id"]
        spectator = await connect()
        await spectate(spectator, room_id)

        # 切断の後始末（退室 · 削除の予約）が終わるまで待つ。
        await disconnect(host)

        assert presence.list_members(room_id) == []
        assert room_id in consumers._pending_room_deletes
        assert await repository.close_room_if_empty(room_id)
        await disconnect(spectator)
