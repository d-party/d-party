"""全サービス共通のルーム（``Room``）と、サービスごとの話の表し方（``Service``）のテスト。"""

import pytest
from channels.testing import WebsocketCommunicator
from django.db import IntegrityError

from . import repository
from .codes import is_room_code
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .factories import (
    CREATE_OPTION,
    AnimeRoomFactory,
    DmmRoomFactory,
    enter,
    stored_room,
)
from .format import RoomSetting
from .models import ANIME_STORE, DMM_TV, SERVICES, Room, service_of

# repository の関数は consumer から await で呼ぶ形（``database_sync_to_async``）なので、
# 同期のテストでは包まれている中身（``func``）を直接呼ぶ。
create_room = repository.create_room.func
get_alive_room = repository.get_alive_room.func
load_setting = repository.load_setting.func
save_setting = repository.save_setting.func


# --- 話の表し方（part_id ⇔ meta） ---------------------------------------------------


@pytest.mark.parametrize(
    ("service", "part_id", "meta"),
    [
        (ANIME_STORE, "123456", {"part_id": "123456"}),
        (ANIME_STORE, "", {"part_id": ""}),
        (DMM_TV, "season/content", {"season": "season", "content": "content"}),
        # スラッシュが無ければ content だけ。
        (DMM_TV, "content", {"season": "", "content": "content"}),
        # 分けるのは最初のスラッシュ（拡張機能と同じ）。
        (DMM_TV, "a/b/c", {"season": "a", "content": "b/c"}),
        (DMM_TV, "", {"season": "", "content": ""}),
    ],
)
def test_part_id_round_trips_through_meta(service, part_id, meta):
    assert service.to_meta(part_id) == meta
    assert service.to_part_id(meta) == part_id


@pytest.mark.parametrize("service", SERVICES)
def test_meta_of_an_unexpected_shape_reads_as_an_empty_part_id(service):
    assert service.to_part_id({}) == ""


@pytest.mark.django_db
def test_room_knows_its_service_and_part_id():
    anime = AnimeRoomFactory(part_id="654321")
    dmm = DmmRoomFactory(part_id="season/content")

    assert service_of(anime) is ANIME_STORE
    assert anime.part_id == "654321"
    assert service_of(dmm) is DMM_TV
    assert dmm.part_id == "season/content"
    assert list(ANIME_STORE.rooms) == [anime]
    assert list(DMM_TV.rooms) == [dmm]


# --- ルームの作成とコード ------------------------------------------------------------


@pytest.mark.django_db
def test_create_room_stores_the_service_meta_and_a_code():
    room = create_room(DMM_TV, part_id="season/content", title="作品")

    stored = Room.objects.get(pk=room.pk)
    assert stored.service == "dmm_tv"
    assert stored.meta == {"season": "season", "content": "content"}
    assert stored.title == "作品"
    assert is_room_code(stored.code)
    assert (stored.one_way, stored.owner_leave_delete, stored.disable_reaction) == (
        False,
        False,
        False,
    )


@pytest.mark.django_db
def test_a_code_that_is_taken_is_drawn_again(monkeypatch):
    taken = AnimeRoomFactory()
    codes = iter([taken.code, taken.code, "0" * 11])
    monkeypatch.setattr(repository, "new_room_code", lambda: next(codes))

    room = create_room(ANIME_STORE, part_id="1", title="")

    assert room.code == "0" * 11
    assert Room.objects.count() == 2


@pytest.mark.django_db
def test_create_room_gives_up_when_every_code_is_taken(monkeypatch):
    taken = AnimeRoomFactory()
    monkeypatch.setattr(repository, "new_room_code", lambda: taken.code)

    with pytest.raises(IntegrityError):
        create_room(ANIME_STORE, part_id="1", title="")


# --- サービスの境界 ------------------------------------------------------------------


@pytest.mark.django_db
def test_a_room_is_found_only_through_its_own_service():
    room = AnimeRoomFactory()

    assert get_alive_room(ANIME_STORE, str(room.room_id)) == room
    assert get_alive_room(DMM_TV, str(room.room_id)) is None


@pytest.mark.django_db
def test_alive_users_are_counted_per_service_or_in_total():
    enter(AnimeRoomFactory())
    dmm = DmmRoomFactory()
    enter(dmm)
    enter(dmm)

    assert repository.count_alive_users(ANIME_STORE) == 1
    assert repository.count_alive_users(DMM_TV) == 2
    assert repository.count_alive_users() == 3


@pytest.mark.django_db(transaction=True)
async def test_the_other_services_endpoint_cannot_join_a_room():
    host = WebsocketCommunicator(AnimePartyConsumer.as_asgi(), "/anime-store/party/")
    await host.connect()
    await host.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )
    created = await host.receive_json_from()
    guest = WebsocketCommunicator(DmmPartyConsumer.as_asgi(), "/dmm-tv/party/")
    await guest.connect()

    await guest.send_json_to(
        {
            "action": "join",
            "user_name": "guest",
            "room_id": created["room_id"],
            "request_id": 1,
        }
    )

    assert (await guest.receive_json_from())["message_type"] == "failed_join"
    await host.disconnect()


# --- 入室の応答のコード --------------------------------------------------------------


@pytest.mark.django_db(transaction=True)
async def test_create_and_join_tell_the_room_code():
    host = WebsocketCommunicator(AnimePartyConsumer.as_asgi(), "/anime-store/party/")
    await host.connect()
    await host.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )
    created = await host.receive_json_from()
    room = await stored_room(created["room_id"])
    guest = WebsocketCommunicator(AnimePartyConsumer.as_asgi(), "/anime-store/party/")
    await guest.connect()

    await guest.send_json_to(
        {
            "action": "join",
            "user_name": "guest",
            "room_id": created["room_id"],
            "request_id": 1,
        }
    )
    joined = await guest.receive_json_from()

    assert created["room_code"] == room.code
    assert joined["action"] == "join"
    assert joined["room_code"] == room.code
    await guest.disconnect()
    await host.disconnect()


# --- ルーム設定（ルームの行の列） ------------------------------------------------------


@pytest.mark.django_db
def test_setting_is_saved_without_touching_the_other_columns():
    room = AnimeRoomFactory(part_id="1")
    # 別の接続がホストの話の切り替えを保存した後でも、古い行で上書きしない。
    Room.objects.filter(pk=room.pk).update(meta={"part_id": "2"})

    save_setting(room, RoomSetting(one_way=True, disable_reaction=True))

    stored = Room.objects.get(pk=room.pk)
    assert stored.meta == {"part_id": "2"}
    assert (stored.one_way, stored.owner_leave_delete, stored.disable_reaction) == (
        True,
        False,
        True,
    )
    loaded = load_setting(room)
    assert (loaded.one_way, loaded.owner_leave_delete, loaded.disable_reaction) == (
        True,
        False,
        True,
    )


@pytest.mark.django_db
def test_setting_of_a_removed_room_reads_as_the_defaults():
    room = AnimeRoomFactory()
    room.delete(hard=True)

    assert load_setting(room) == RoomSetting()
