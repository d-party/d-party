"""DMM TV の consumer（``DmmPartyConsumer``）と、サービスごとの consumer で違う所のテスト。

同期コア（``BasePartyConsumer``）はサービス非依存で、その振る舞いは dアニメストアの接続で
``test_consumer_actions.py`` · ``test_playback_sync.py`` ほかが確かめる。ここではサービスで違う所（WebSocket の
パス · ``part_id`` の長さの上限と ``Room.meta`` の形 · ルームと集計とログの ``service``）と、接続が
自分のサービスのルームにしか入れないことだけを、両サービスの consumer で確かめる。
``part_id`` ⇔ ``meta`` の変換そのものは ``test_rooms.py`` が持つ。
"""

import logging

import pytest
from channels.db import database_sync_to_async

from . import routing
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .factories import CREATE_OPTION, effect_stats, reaction_stats, stored_room
from .models import (
    ANIME_STORE,
    DMM_PART_ID_MAX_LENGTH,
    DMM_TV,
    PART_ID_MAX_LENGTH,
)
from .testing import (
    EACH_SERVICE,
    PATHS,
    connect,
    create,
    disconnect,
    events,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
)

pytestmark = pytest.mark.django_db(transaction=True)

# consumer → そのサービス。
SERVICE_OF = {AnimePartyConsumer: ANIME_STORE, DmmPartyConsumer: DMM_TV}
# DMM TV の ``season/content``（どちらも 25 文字前後の英数字の id。dアニメストアの上限 16 より長い）。
DMM_PART_ID = "4adfc6g0nrvbcmj8ii2iopxua/c7tzzizzvhuj53zhmpf9aa2c0"


class TestRouting:
    """WebSocket のエンドポイントだけをサービスで分け、パスごとにそのサービスの consumer へ振り分ける。"""

    def test_each_path_reaches_the_consumer_of_its_service(self):
        """``routing.py`` のパスとサービスの組（テストが接続に使う ``testing.PATHS`` とも同じ）。

        拡張機能はサービスのパスへ接続するので、組が入れ替わると別のサービスのルームとして作られる。
        """
        routed = {
            f"/{pattern.pattern}": pattern.callback.consumer_class
            for pattern in routing.websocket_urlpatterns
        }

        assert {path: consumer.service.key for path, consumer in routed.items()} == {
            "/anime-store/party/": "anime_store",
            "/dmm-tv/party/": "dmm_tv",
        }
        assert routed == {path: consumer for consumer, path in PATHS.items()}


class TestCreate:
    """``create`` は接続したサービスのルームを作り、``part_id`` をそのサービスの上限へ切る。"""

    @pytest.mark.parametrize(
        ("consumer", "part_id", "meta"),
        [
            (AnimePartyConsumer, "123456", {"part_id": "123456"}),
            (
                DmmPartyConsumer,
                DMM_PART_ID,
                {
                    "season": "4adfc6g0nrvbcmj8ii2iopxua",
                    "content": "c7tzzizzvhuj53zhmpf9aa2c0",
                },
            ),
            (
                AnimePartyConsumer,
                "9" * (PART_ID_MAX_LENGTH + 1),
                {"part_id": "9" * PART_ID_MAX_LENGTH},
            ),
            (
                DmmPartyConsumer,
                "x" * (DMM_PART_ID_MAX_LENGTH + 50),
                {"season": "", "content": "x" * DMM_PART_ID_MAX_LENGTH},
            ),
        ],
        ids=["anime_store", "dmm_tv", "anime_store_too_long", "dmm_tv_too_long"],
    )
    async def test_stores_the_room_under_its_service(
        self, consumer, part_id, meta, caplog
    ):
        """行の ``service`` · ``meta`` と節目のログの ``service`` は接続したサービスのもの。

        長すぎる ``part_id`` はそのサービスの上限で切り、タイムラインの話も切った値にする
        （DMM TV の id は dアニメストアの上限 16 では切らない）。
        """
        caplog.set_level(logging.INFO)
        host = await connect(consumer)

        created = await create(host, part_id=part_id)

        room = await stored_room(created["room_id"])
        service = SERVICE_OF[consumer]
        assert room.service == service.key
        assert room.meta == meta
        assert created["state"]["part_id"] == service.to_part_id(meta)
        (log,) = events(caplog, "room_created")
        assert log.service == service.key
        await disconnect(host)


class TestServiceBoundary:
    """接続は自分のサービスのルームにしか入れない（別のサービスのルームの id は、無いルームと同じ）。"""

    @pytest.mark.parametrize(
        ("creator", "visitor", "action", "refusal"),
        [
            (DmmPartyConsumer, AnimePartyConsumer, "join", "failed_join"),
            (AnimePartyConsumer, DmmPartyConsumer, "join", "failed_join"),
            (AnimePartyConsumer, DmmPartyConsumer, "spectate", "failed_spectate"),
        ],
        ids=[
            "join_dmm_tv_from_anime_store",
            "join_anime_store_from_dmm_tv",
            "spectate_anime_store_from_dmm_tv",
        ],
    )
    async def test_a_room_of_another_service_cannot_be_entered(
        self, creator, visitor, action, refusal
    ):
        """別のサービスのルームの id での ``join`` · ``spectate`` は断られる。"""
        host = await connect(creator)
        created = await create(host)
        guest = await connect(visitor)

        await send_action(guest, action, room_id=created["room_id"], user_name="guest")

        refused = await recv_until(guest, "server_message")
        assert refused["message_type"] == refusal
        await disconnect(host, guest)


class TestEpisode:
    """話の切り替えは、そのサービスの ``part_id`` の上限と ``meta`` の形で扱う。"""

    @pytest.mark.parametrize(
        ("consumer", "part_id", "meta"),
        [
            (
                AnimePartyConsumer,
                "9" * PART_ID_MAX_LENGTH,
                {"part_id": "9" * PART_ID_MAX_LENGTH},
            ),
            (
                DmmPartyConsumer,
                f"{'s' * 40}/{'c' * 87}",
                {"season": "s" * 40, "content": "c" * 87},
            ),
        ],
        ids=["anime_store", "dmm_tv"],
    )
    async def test_the_room_moves_to_an_episode_at_the_service_limit(
        self, consumer, part_id, meta
    ):
        """上限ちょうどの長さの話へは移れ、切られずに配られ、``Room.meta`` にもその形で入る。

        DMM TV の ``season/content`` は配信するだけの値の上限（64 文字）を超えうる。受信時にそこで
        切ると、切れた値がゲストへ配られ、ルームの話としても保存されてしまう。
        """
        assert len(part_id) == SERVICE_OF[consumer].part_id_max_length
        party = await room_with_guests(consumer=consumer)

        await send_action(
            party.host,
            "video_operation",
            operation="loaded",
            option={**CREATE_OPTION, "part_id": part_id},
            op_id="h1",
            base_rev=1,
            from_part_id="1",
        )

        relayed = await recv_until(party.guests[0], "video_operation")
        assert relayed["option"]["part_id"] == part_id
        assert relayed["state"]["part_id"] == part_id
        # ルームの行の話は、配った後に書き換える。
        await round_trip(party.host)
        assert (await stored_room(party.room_id)).meta == meta
        await party.close()


class TestStats:
    """ルームで数えたものは、閉じるとそのサービスの集計へ入り、ほかのサービスには入らない。"""

    @EACH_SERVICE
    async def test_counts_of_a_room_go_to_its_service(self, consumer):
        """リアクション · エフェクトの数は、ルームを閉じるとそのサービスの日別の集計へ入る。"""
        party = await room_with_guests(consumer=consumer)
        await send_action(party.host, "reaction", reaction_type="fav")
        await send_action(party.host, "effect", effect_type="fireworks")

        await send_action(party.host, "delete_room")
        # 自分宛ての配信は、送った action の処理（ルームを閉じる）が終わってから届く。
        deleted = await recv_until(party.host, "server_message")

        assert deleted["message_type"] == "room_deleted"
        assert await _counts() == {
            service.key: ((1, 1) if service is SERVICE_OF[consumer] else (0, 0))
            for service in SERVICE_OF.values()
        }
        await party.close()


@database_sync_to_async
def _counts() -> dict[str, tuple[int, int]]:
    """サービスごとの ``(お気に入り（fav）のリアクション数, 花火のエフェクト数)``。"""
    return {
        service.key: (
            sum(
                reaction_stats(service)
                .filter(reaction_type="F")
                .values_list("count", flat=True)
            ),
            sum(
                effect_stats(service)
                .filter(effect_type="fireworks")
                .values_list("count", flat=True)
            ),
        )
        for service in SERVICE_OF.values()
    }
