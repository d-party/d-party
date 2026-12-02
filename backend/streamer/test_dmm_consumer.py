"""DMM TV consumer の最小スモークテスト。

同時視聴の同期本体は ``BasePartyConsumer`` で dアニメと共有しており、その網羅的な
テストは ``tests.py``（``AnimePartyConsumer``）にある。ここでは DMM 用のサブクラスが
**正しく DMM 専用モデル（``DmmRoom`` / ``DmmUser`` / ``DmmReaction`` /
``DmmReactionStat``）を対象に動く**ことだけを確認する（サービス分離の回帰防止）。
"""

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.db.models import Sum
from django.test import TransactionTestCase

from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .models import (
    DMM_PART_ID_MAX_LENGTH,
    DmmReaction,
    DmmReactionStat,
    DmmRoom,
    DmmSetting,
    DmmUser,
    Setting,
)


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
class TestDmmPartyConsumer(TransactionTestCase):
    async def _recv_until(self, communicator, action):
        msg = await communicator.receive_json_from()
        while msg["action"] != action:
            msg = await communicator.receive_json_from()
        return msg

    async def _drain(self, communicator):
        while await communicator.receive_nothing() is False:
            await communicator.receive_json_from()

    @pytest.mark.django_db(transaction=True)
    @pytest.mark.asyncio
    async def test_dmm_create_persists_dmm_models(self):
        """create が DmmRoom/DmmUser を生成し、長い DMM content id が切り詰められないこと。"""
        communicator = WebsocketCommunicator(
            DmmPartyConsumer.as_asgi(), "/dmm-tv/party/"
        )
        connected, _ = await communicator.connect()
        assert connected
        # DMM の content id は 25 文字前後（dアニメの数値 partId より長い）。
        content_id = "c7tzzizzvhuj53zhmpf9aa2c0"
        await communicator.send_json_to(
            {
                "action": "create",
                "user_name": "host",
                "user_icon": "FaCat",
                "part_id": content_id,
                "title": "大賢者リドルの時間逆行 - 第1話",
                "request_id": 1,
            }
        )
        create = await self._recv_until(communicator, "create")
        assert create["user"]["user_name"] == "host"
        assert await self.dmm_user_exist(create["user"]["user_id"])
        assert await self.dmm_room_exist(create["room_id"])
        room = await self.get_dmm_room(create["room_id"])
        # part_id(max_length=128) なので長い content id がそのまま保存される。
        assert room.part_id == content_id
        await communicator.disconnect()

    @pytest.mark.django_db(transaction=True)
    @pytest.mark.asyncio
    async def test_dmm_reaction_persisted_and_folded_on_delete(self):
        """既定リアクションが DmmReaction に保存され、ルーム削除時に DmmReactionStat へ
        畳み込まれて生データが消えること（fold のサービス別モデル差し替えの確認）。"""
        communicator = WebsocketCommunicator(
            DmmPartyConsumer.as_asgi(), "/dmm-tv/party/"
        )
        await communicator.connect()
        await communicator.send_json_to(
            {
                "action": "create",
                "user_name": "host",
                "part_id": "c7tzzizzvhuj53zhmpf9aa2c0",
                "request_id": 1,
            }
        )
        create = await self._recv_until(communicator, "create")
        room_id = create["room_id"]
        # create が push する user_list / room_setting を読み捨て、以降の順序を確定させる。
        await self._drain(communicator)

        # MIRROR な test DB は他テスト/前回実行の DmmReactionStat 行が残りうる
        # （transaction=True はコミットしロールバックされない）ため差分で検証する。
        baseline = await self.dmm_stat_total()

        # 既定リアクション（ReactionType のメンバ）は永続化される。
        await communicator.send_json_to(
            {"action": "reaction", "reaction_type": "fav", "request_id": 2}
        )
        # user_list を要求し、その応答を待つことで先行の reaction 処理完了を保証する
        # （consumer はアクションを受信順に逐次処理する）。
        await communicator.send_json_to({"action": "user_list", "request_id": 3})
        await self._recv_until(communicator, "user_list")
        assert await self.dmm_reaction_count(room_id) == 1

        # ホストによる削除でリアクションが集計へ畳まれ、生データはハードデリートされる。
        await communicator.send_json_to({"action": "delete_room", "request_id": 4})
        await self._recv_until(communicator, "server_message")
        assert await self.dmm_reaction_count(room_id) == 0
        assert await self.dmm_stat_total() - baseline == 1
        await communicator.disconnect()

    # ── DB ヘルパ ─────────────────────────────────────────────────────────
    @database_sync_to_async
    def dmm_user_exist(self, user_id):
        return DmmUser.objects.filter(user_id=user_id).exists()

    @database_sync_to_async
    def dmm_room_exist(self, room_id):
        return DmmRoom.objects.filter(room_id=room_id).exists()

    @database_sync_to_async
    def get_dmm_room(self, room_id):
        return DmmRoom.objects.get(room_id=room_id)

    @database_sync_to_async
    def dmm_reaction_count(self, room_id):
        return DmmReaction.objects.filter(room_id=room_id).count()

    @database_sync_to_async
    def dmm_stat_total(self):
        return DmmReactionStat.objects.aggregate(total=Sum("count"))["total"] or 0


async def _receive_action(communicator: WebsocketCommunicator, action: str) -> dict:
    message = await communicator.receive_json_from()
    while message["action"] != action:
        message = await communicator.receive_json_from()
    return message


@database_sync_to_async
def _dmm_part_id(room_id: str) -> str:
    return DmmRoom.objects.get(room_id=room_id).part_id


@pytest.mark.django_db(transaction=True)
async def test_dmm_host_video_operation_keeps_a_long_part_id():
    """再生状態の ``part_id`` は配信するだけの値（64 文字）ではなく、DMM の列の長さで扱う。

    DMM の ``season/content`` は 64 文字を超えうる。受信時に 64 文字で切ると、切れた値が
    ゲストへ配られ、ホストのものとして保存もされてしまう。
    """
    host = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    guest = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    assert (await host.connect())[0]
    assert (await guest.connect())[0]
    await host.send_json_to(
        {"action": "create", "user_name": "host", "part_id": "s/c", "request_id": 1}
    )
    room_id = (await _receive_action(host, "create"))["room_id"]
    await guest.send_json_to(
        {"action": "join", "user_name": "guest", "room_id": room_id, "request_id": 1}
    )
    await _receive_action(guest, "join")
    while await guest.receive_nothing() is False:
        await guest.receive_json_from()

    part_id = f"{'s' * 40}/{'c' * 59}"
    assert 64 < len(part_id) <= 128
    await host.send_json_to(
        {
            "action": "video_operation",
            "operation": "seeked",
            "option": {
                "time": 1,
                "src": None,
                "paused": "False",
                "rate": "1",
                "part_id": part_id,
            },
            "request_id": 2,
        }
    )
    relayed = await _receive_action(guest, "video_operation")

    assert relayed["option"]["part_id"] == part_id
    assert await _dmm_part_id(room_id) == part_id
    await host.disconnect()
    await guest.disconnect()


async def _create_room(
    communicator: WebsocketCommunicator, part_id: str = "s/c"
) -> str:
    assert (await communicator.connect())[0]
    await communicator.send_json_to(
        {"action": "create", "user_name": "host", "part_id": part_id, "request_id": 1}
    )
    return (await _receive_action(communicator, "create"))["room_id"]


async def _drain(communicator: WebsocketCommunicator) -> None:
    while await communicator.receive_nothing() is False:
        await communicator.receive_json_from()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("creator", "joiner"),
    [
        (DmmPartyConsumer, AnimePartyConsumer),
        (AnimePartyConsumer, DmmPartyConsumer),
    ],
)
async def test_rooms_are_not_shared_across_services(creator, joiner):
    """DMM TV のルームへ dアニメストアの接続からは入れない（逆も同じ）。テーブルが別なので失敗する。"""
    host = WebsocketCommunicator(creator.as_asgi(), "/party/")
    room_id = await _create_room(host)
    guest = WebsocketCommunicator(joiner.as_asgi(), "/party/")
    assert (await guest.connect())[0]
    await guest.send_json_to(
        {"action": "join", "user_name": "guest", "room_id": room_id, "request_id": 1}
    )

    failed = await _receive_action(guest, "server_message")

    assert failed["message_type"] == "failed_join"
    await host.disconnect()
    await guest.disconnect()


@pytest.mark.django_db(transaction=True)
async def test_dmm_create_truncates_part_id_to_the_dmm_column():
    """受信時は最も長い列で切り、保存時に DMM の列の長さ（128）へ切る。dアニメストアの 16 ではない。"""
    host = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    room_id = await _create_room(host, part_id="x" * (DMM_PART_ID_MAX_LENGTH + 50))

    assert await _dmm_part_id(room_id) == "x" * DMM_PART_ID_MAX_LENGTH
    await host.disconnect()


@database_sync_to_async
def _dmm_setting(room_id: str) -> DmmSetting:
    return DmmSetting.objects.get(room_id=room_id)


@database_sync_to_async
def _anime_setting_count() -> int:
    return Setting.objects.count()


@pytest.mark.django_db(transaction=True)
async def test_dmm_update_setting_is_stored_in_the_dmm_setting_table():
    """ホストの update_setting は DmmSetting に保存され、room_setting として配られる。"""
    host = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    room_id = await _create_room(host)
    await _drain(host)
    anime_settings_before = await _anime_setting_count()

    await host.send_json_to(
        {
            "action": "update_setting",
            "one_way": True,
            "owner_leave_delete": False,
            "disable_reaction": True,
            "request_id": 2,
        }
    )
    pushed = await _receive_action(host, "room_setting")

    assert pushed["one_way"] is True
    assert pushed["disable_reaction"] is True
    setting = await _dmm_setting(room_id)
    assert (setting.one_way, setting.owner_leave_delete, setting.disable_reaction) == (
        True,
        False,
        True,
    )
    assert await _anime_setting_count() == anime_settings_before
    await host.disconnect()


@pytest.mark.django_db(transaction=True)
async def test_dmm_guest_video_operation_does_not_update_the_room_part_id():
    """話の切り替えをルームへ反映するのはホストだけ。ゲストが別の話へ移っても room.part_id は変わらない。"""
    host = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    room_id = await _create_room(host, part_id="season1/content1")
    guest = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    assert (await guest.connect())[0]
    await guest.send_json_to(
        {"action": "join", "user_name": "guest", "room_id": room_id, "request_id": 1}
    )
    await _receive_action(guest, "join")
    await _drain(host)

    await guest.send_json_to(
        {
            "action": "video_operation",
            "operation": "loaded",
            "option": {
                "time": 0,
                "src": None,
                "paused": "False",
                "rate": "1",
                "part_id": "season1/content2",
            },
            "request_id": 2,
        }
    )
    relayed = await _receive_action(host, "video_operation")

    # 配信はされる（ホストはこれで追従を始める）が、ルームの話は変わらない。
    assert relayed["option"]["part_id"] == "season1/content2"
    assert await _dmm_part_id(room_id) == "season1/content1"
    await host.disconnect()
    await guest.disconnect()
