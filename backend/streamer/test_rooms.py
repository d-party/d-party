"""全サービス共通のルーム（``Room``）と、サービスごとの話の表し方（``Service``）のテスト。

ルームの行 · コード · 設定の列 · サービスでの絞り込みを、repository の関数で確かめる。
consumer がサービスごとに違う所（WebSocket のパス · ``part_id`` の切り詰め · 別のサービスのルームへの
入室）は ``test_dmm_consumer.py``、入室数の集計は ``test_entries.py`` が持つ。
"""

import pytest
from django.db import IntegrityError

from . import models, presence, repository
from .codes import is_room_code
from .factories import AnimeRoomFactory, DmmRoomFactory, enter, stored_room
from .format import RoomSetting
from .models import (
    ANIME_STORE,
    DMM_TV,
    SERVICES,
    Room,
    ServiceKey,
    service_by_key,
    service_of,
)
from .testing import connect, create, disconnect, join

# repository の関数は consumer から await で呼ぶ形（``database_sync_to_async``）なので、
# 同期のテストでは包まれている中身（``func``）を直接呼ぶ。
create_room = repository.create_room.func
get_alive_room = repository.get_alive_room.func
load_setting = repository.load_setting.func
save_setting = repository.save_setting.func


class TestServiceMeta:
    """``part_id``（拡張機能とやり取りする文字列）と ``Room.meta``（DB の JSON）を行き来できる。"""

    @pytest.mark.parametrize(
        ("service", "part_id", "meta"),
        [
            (ANIME_STORE, "123456", {"part_id": "123456"}),
            (ANIME_STORE, "", {"part_id": ""}),
            (DMM_TV, "season/content", {"season": "season", "content": "content"}),
            # スラッシュが無ければ content だけ（拡張機能も season が無ければ content だけを送る）。
            (DMM_TV, "content", {"season": "", "content": "content"}),
            # 分けるのは最初のスラッシュ（拡張機能と同じ）。
            (DMM_TV, "a/b/c", {"season": "a", "content": "b/c"}),
            (DMM_TV, "season/", {"season": "season", "content": ""}),
            (DMM_TV, "", {"season": "", "content": ""}),
        ],
        ids=[
            "anime_store",
            "anime_store_empty",
            "dmm_tv_season_and_content",
            "dmm_tv_content_only",
            "dmm_tv_slash_in_content",
            "dmm_tv_empty_content",
            "dmm_tv_empty",
        ],
    )
    def test_part_id_round_trips_through_meta(self, service, part_id, meta):
        """``to_meta`` で JSON にし、``to_part_id`` で同じ文字列に戻る。"""
        assert service.to_meta(part_id) == meta
        assert service.to_part_id(meta) == part_id

    @pytest.mark.parametrize(
        ("service", "meta"),
        [
            (ANIME_STORE, {}),
            (DMM_TV, {}),
            (ANIME_STORE, {"season": "s", "content": "c"}),
            (DMM_TV, {"part_id": "1"}),
        ],
        ids=[
            "anime_store_empty",
            "dmm_tv_empty",
            "anime_store_reads_dmm_tv_meta",
            "dmm_tv_reads_anime_store_meta",
        ],
    )
    def test_meta_of_another_shape_reads_as_an_empty_part_id(self, service, meta):
        """形の違う ``meta`` は、落ちずに空の ``part_id`` として読む。"""
        assert service.to_part_id(meta) == ""


class TestServiceOfRoom:
    """ルームの行は ``service`` 列で自分のサービスを知っている。"""

    def test_every_service_key_has_a_service(self):
        """``ServiceKey`` の値ごとに ``Service`` がある。

        無いと、その値の行の ``service_of`` · ``Room.part_id`` が落ちる。
        """
        assert sorted(service.key for service in SERVICES) == sorted(ServiceKey.values)
        for key in ServiceKey.values:
            assert service_by_key(key).key == key

    @pytest.mark.django_db
    def test_room_knows_its_service_and_part_id(self):
        """``service_of`` · ``Room.part_id`` · ``Service.rooms`` は ``service`` 列で決まる。"""
        anime = AnimeRoomFactory(part_id="654321")
        dmm = DmmRoomFactory(part_id="season/content")

        assert service_of(anime) is ANIME_STORE
        assert anime.part_id == "654321"
        assert service_of(dmm) is DMM_TV
        assert dmm.part_id == "season/content"
        assert list(ANIME_STORE.rooms) == [anime]
        assert list(DMM_TV.rooms) == [dmm]


@pytest.mark.django_db
class TestCreateRoom:
    """``create_room`` はサービスの行を既定の設定で作り、在室情報も開く。"""

    @pytest.mark.parametrize(
        ("service", "part_id", "meta"),
        [
            (ANIME_STORE, "123456", {"part_id": "123456"}),
            (DMM_TV, "season/content", {"season": "season", "content": "content"}),
        ],
        ids=["anime_store", "dmm_tv"],
    )
    def test_stores_the_service_meta_and_a_code(self, service, part_id, meta):
        """行には ``service`` 列 · ``meta`` · 題名 · コードが入り、設定はすべて ``False``。"""
        room = create_room(service, part_id=part_id, title="作品")

        stored = Room.objects.get(pk=room.pk)
        assert stored.service == service.key
        assert stored.meta == meta
        assert stored.title == "作品"
        assert is_room_code(stored.code)
        assert load_setting(stored) == RoomSetting()
        # 在室情報（Redis）にもルームが在り、再生中の話はその話。
        assert presence.room_exists(room.room_id)
        assert presence.state(room.room_id, user_id="")[1] == part_id


class TestRoomCode:
    """コードは一意で、重なったら引き直し、入室の応答で拡張機能へ渡す。"""

    @pytest.mark.django_db
    def test_a_code_that_is_taken_is_drawn_again(self, monkeypatch):
        """既存のルームと重なったコードは、試せる回数（3 回）の内なら引き直す。"""
        taken = AnimeRoomFactory()
        codes = iter([taken.code, taken.code, "0" * 11])
        monkeypatch.setattr(models, "new_room_code", lambda: next(codes))

        room = create_room(ANIME_STORE, part_id="1", title="")

        assert room.code == "0" * 11
        # 重なった試みは巻き戻り、外側のトランザクションも壊さない。
        assert Room.objects.count() == 2

    @pytest.mark.django_db
    def test_create_room_gives_up_when_every_code_is_taken(self, monkeypatch):
        """引き直しても重なり続けたら、一意制約の失敗をそのまま上げる（同じコードの行を作らない）。"""
        taken = AnimeRoomFactory()
        monkeypatch.setattr(models, "new_room_code", lambda: taken.code)

        with pytest.raises(IntegrityError):
            create_room(ANIME_STORE, part_id="1", title="")

    @pytest.mark.django_db(transaction=True)
    async def test_create_and_join_tell_the_room_code(self):
        """``create`` と ``join`` の応答の ``room_code`` は、そのルームの行のコード（共有 URL を組む値）。"""
        host = await connect()
        created = await create(host)
        guest = await connect()
        joined = await join(guest, created["room_id"])

        room = await stored_room(created["room_id"])
        assert created["room_code"] == room.code
        assert joined["room_code"] == room.code
        await disconnect(host, guest)


@pytest.mark.django_db
class TestServiceBoundary:
    """ルームを引く · 在室者を数えるのは、指定したサービスのルームだけ。"""

    @pytest.mark.parametrize(
        ("factory", "service", "found"),
        [
            (AnimeRoomFactory, ANIME_STORE, True),
            (AnimeRoomFactory, DMM_TV, False),
            (DmmRoomFactory, DMM_TV, True),
            (DmmRoomFactory, ANIME_STORE, False),
        ],
        ids=[
            "anime_store_from_anime_store",
            "anime_store_from_dmm_tv",
            "dmm_tv_from_dmm_tv",
            "dmm_tv_from_anime_store",
        ],
    )
    def test_a_room_is_found_only_through_its_own_service(
        self, factory, service, found
    ):
        """``get_alive_room`` は、別のサービスのルームの id では何も返さない。"""
        room = factory()

        assert get_alive_room(service, str(room.room_id)) == (room if found else None)

    def test_alive_users_are_counted_per_service_or_in_total(self):
        """サービスを渡せばそのサービスの、渡さなければ全サービスの在室者を数える。

        閉じたルームに残った在室者（閉じ損ねて Redis にだけ残った分）は数えない。
        """
        enter(AnimeRoomFactory())
        dmm = DmmRoomFactory()
        enter(dmm)
        enter(dmm)
        closed = DmmRoomFactory()
        enter(closed)
        closed.delete()

        assert repository.count_alive_users(ANIME_STORE) == 1
        assert repository.count_alive_users(DMM_TV) == 2
        assert repository.count_alive_users() == 3


@pytest.mark.django_db
class TestRoomSetting:
    """ルーム設定はルームの行の 3 列に持ち、ほかの列とは別に読み書きする。"""

    def test_setting_is_saved_without_touching_the_other_columns(self):
        """設定の保存は設定の列だけを書き、接続が持つ古い行でほかの列を上書きしない。

        別の接続がホストの話の切り替え（``meta``）を保存した後でも、それを巻き戻さない。
        """
        room = AnimeRoomFactory(part_id="1")
        Room.objects.filter(pk=room.pk).update(meta={"part_id": "2"})
        setting = RoomSetting(one_way=True, disable_reaction=True)

        save_setting(room, setting)

        assert Room.objects.get(pk=room.pk).meta == {"part_id": "2"}
        assert load_setting(room) == setting

    def test_setting_of_a_removed_room_reads_as_the_defaults(self):
        """行が消えたルームの設定は、落ちずに既定値（すべて ``False``）として読む。"""
        room = AnimeRoomFactory()
        room.delete(hard=True)

        assert load_setting(room) == RoomSetting()
