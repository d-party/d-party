"""入室数の集計（``entries.py``）と、入室のたびに数える ``repository`` のテスト。"""

import datetime
import logging

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.db import DatabaseError, IntegrityError
from django.db.models import QuerySet
from django.utils import timezone

from . import presence, repository
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .entries import (
    add_room_entries,
    entries_by_hour,
    entries_per_day,
    entries_total,
    record_entry,
)
from .factories import CREATE_OPTION, AnimeRoomFactory, enter, react, send_effect
from .models import ANIME_STORE, DMM_TV, HourlyEntryStat, Room, RoomEntryStat


def _at(year, month, day, hour, minute=0) -> datetime.datetime:
    return datetime.datetime(
        year, month, day, hour, minute, tzinfo=timezone.get_current_timezone()
    )


@pytest.mark.django_db
class TestRecordEntry:
    def test_adds_to_the_slot_of_the_local_day_and_hour(self):
        record_entry(ANIME_STORE, _at(2026, 11, 27, 21, 5))
        record_entry(ANIME_STORE, _at(2026, 11, 27, 21, 55))
        record_entry(ANIME_STORE, _at(2026, 11, 27, 22, 0))

        slots = ANIME_STORE.entry_stats.order_by("hour").values_list(
            "date", "hour", "count"
        )
        assert list(slots) == [
            (datetime.date(2026, 11, 27), 21, 2),
            (datetime.date(2026, 11, 27), 22, 1),
        ]

    def test_buckets_by_time_zone_not_utc(self, settings):
        """UTC の 11/27 15:30 は、Asia/Tokyo では 11/28 の 0 時台。"""
        assert settings.TIME_ZONE == "Asia/Tokyo"

        record_entry(
            ANIME_STORE, datetime.datetime(2026, 11, 27, 15, 30, tzinfo=datetime.UTC)
        )

        slot = ANIME_STORE.entry_stats.get()
        assert (slot.date, slot.hour) == (datetime.date(2026, 11, 28), 0)

    def test_defaults_to_now(self):
        record_entry(ANIME_STORE)

        now = timezone.localtime()
        slot = ANIME_STORE.entry_stats.get()
        # 時間帯の変わり目をまたいでも落ちないよう、日付だけを見る。
        assert slot.count == 1
        assert abs((slot.date - now.date()).days) <= 1

    def test_services_are_counted_separately(self):
        record_entry(ANIME_STORE, _at(2026, 11, 27, 21))
        record_entry(DMM_TV, _at(2026, 11, 27, 21))
        record_entry(DMM_TV, _at(2026, 11, 27, 21))

        assert ANIME_STORE.entry_stats.get().count == 1
        assert DMM_TV.entry_stats.get().count == 2

    def test_adds_when_another_connection_created_the_slot_first(self, monkeypatch):
        """行が無いのを見てから作るまでの間に、別の接続が同じ時間帯の行を作った。"""
        when = _at(2026, 11, 27, 21)
        HourlyEntryStat.objects.create(
            service=ANIME_STORE.key, date=when.date(), hour=when.hour, count=1
        )
        real_update = QuerySet.update
        calls = []

        def miss_the_row_once(queryset, **fields):
            calls.append(fields)
            return 0 if len(calls) == 1 else real_update(queryset, **fields)

        monkeypatch.setattr(QuerySet, "update", miss_the_row_once)

        record_entry(ANIME_STORE, when)

        assert ANIME_STORE.entry_stats.get().count == 2

    def test_unique_per_day_and_hour(self):
        HourlyEntryStat.objects.create(
            service=ANIME_STORE.key, date=datetime.date(2026, 11, 27), hour=21, count=1
        )

        with pytest.raises(IntegrityError):
            HourlyEntryStat.objects.create(
                service=ANIME_STORE.key,
                date=datetime.date(2026, 11, 27),
                hour=21,
                count=1,
            )


@pytest.mark.django_db
class TestReads:
    @pytest.fixture(autouse=True)
    def entered(self):
        for service, when in [
            (ANIME_STORE, _at(2026, 11, 25, 9)),
            (ANIME_STORE, _at(2026, 11, 25, 21)),
            (DMM_TV, _at(2026, 11, 25, 21)),
            (DMM_TV, _at(2026, 11, 27, 9)),
        ]:
            record_entry(service, when)

    def test_per_day_merges_services_in_date_order(self):
        assert entries_per_day() == [
            {"day": datetime.date(2026, 11, 25), "count": 3},
            {"day": datetime.date(2026, 11, 27), "count": 1},
        ]

    def test_per_day_since(self):
        assert entries_per_day(datetime.date(2026, 11, 26)) == [
            {"day": datetime.date(2026, 11, 27), "count": 1},
        ]

    def test_total(self):
        assert entries_total() == 4
        assert entries_total(datetime.date(2026, 11, 26)) == 1
        assert entries_total(datetime.date(2026, 11, 28)) == 0

    def test_by_hour_merges_services_and_reports_the_first_day(self):
        counts, first = entries_by_hour(datetime.date(2026, 11, 1))

        assert counts == {9: 2, 21: 2}
        assert first == datetime.date(2026, 11, 25)

    def test_by_hour_since_skips_services_without_entries(self):
        counts, first = entries_by_hour(datetime.date(2026, 11, 26))

        assert counts == {9: 1}
        assert first == datetime.date(2026, 11, 27)

    def test_by_hour_without_entries(self):
        assert entries_by_hour(datetime.date(2026, 11, 28)) == ({}, None)


# --- 入室のたびに数える -----------------------------------------------------------


async def _create(consumer, path: str) -> tuple[WebsocketCommunicator, str]:
    communicator = WebsocketCommunicator(consumer.as_asgi(), path)
    connected, _ = await communicator.connect()
    assert connected
    await communicator.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
        }
    )
    created = await communicator.receive_json_from()
    for _ in range(2):  # user_list, room_setting
        await communicator.receive_json_from()
    return communicator, created["room_id"]


@database_sync_to_async
def _totals() -> tuple[int, int]:
    return (
        sum(ANIME_STORE.entry_stats.values_list("count", flat=True)),
        sum(DMM_TV.entry_stats.values_list("count", flat=True)),
    )


@pytest.mark.django_db(transaction=True)
async def test_create_and_join_each_count_one_entry():
    host, room_id = await _create(AnimePartyConsumer, "/anime-store/party/")
    assert await _totals() == (1, 0)

    guest = WebsocketCommunicator(AnimePartyConsumer.as_asgi(), "/anime-store/party/")
    await guest.connect()
    await guest.send_json_to(
        {"action": "join", "room_id": room_id, "user_name": "guest", "request_id": 1}
    )
    assert (await guest.receive_json_from())["action"] == "join"

    assert await _totals() == (2, 0)
    # 退室しても、入室した数は減らない。
    await guest.disconnect()
    await host.disconnect()
    assert await _totals() == (2, 0)


@pytest.mark.django_db(transaction=True)
async def test_dmm_entries_go_to_the_dmm_stat():
    host, _ = await _create(DmmPartyConsumer, "/dmm-tv/party/")

    assert await _totals() == (0, 1)
    await host.disconnect()


@pytest.mark.django_db(transaction=True)
async def test_spectate_and_failed_join_are_not_entries():
    room = await database_sync_to_async(AnimeRoomFactory)()
    spectator = WebsocketCommunicator(
        AnimePartyConsumer.as_asgi(), "/anime-store/party/"
    )
    await spectator.connect()
    await spectator.send_json_to(
        {"action": "spectate", "room_id": str(room.room_id), "request_id": 1}
    )
    assert (await spectator.receive_json_from())["action"] == "spectate"

    stranger = WebsocketCommunicator(
        AnimePartyConsumer.as_asgi(), "/anime-store/party/"
    )
    await stranger.connect()
    await stranger.send_json_to(
        {"action": "join", "room_id": "nope", "user_name": "a", "request_id": 1}
    )
    assert (await stranger.receive_json_from())["message_type"] == "failed_join"

    assert await _totals() == (0, 0)
    await spectator.disconnect()


@pytest.mark.django_db
def test_entering_succeeds_even_if_the_entry_cannot_be_counted(monkeypatch, caplog):
    """集計のテーブルがまだ無い（migrate の前）ときも、入室は止めない。"""

    def fail(service):
        # 実際と同じく、失敗した文でトランザクションを壊す。
        ANIME_STORE.entry_stats.raw("SELECT * FROM no_such_table")[0]

    monkeypatch.setattr(repository, "record_entry", fail)

    with caplog.at_level(logging.ERROR, logger="streamer.repository"):
        repository._count_entry(ANIME_STORE)
        # 外側のトランザクションは壊れていないので、続けて書ける。
        room = AnimeRoomFactory()

    assert Room.objects.filter(pk=room.pk).exists()
    (record,) = caplog.records
    assert record.event == "entry_count_failed"
    assert record.service == "anime_store"
    assert isinstance(record.exc_info[1], DatabaseError)


@pytest.mark.django_db
def test_closing_a_room_keeps_how_many_entered():
    """閉じたルームの延べ人数は DB に残る。退室した人も数える。"""
    room = AnimeRoomFactory()
    enter(room, is_host=True)
    presence.remove_member(room.room_id, enter(room).user_id)

    assert repository.close_room_now(room.room_id) is True

    assert RoomEntryStat.objects.get(room=room).count == 2
    assert presence.count_entries(room.room_id) == 0


@pytest.mark.django_db
def test_a_room_closed_twice_keeps_its_entries_once():
    room = AnimeRoomFactory()
    enter(room, is_host=True)
    repository.close_room_now(room.room_id)

    assert repository.close_room_now(room.room_id) is False

    assert RoomEntryStat.objects.get(room=room).count == 1


@pytest.mark.django_db
def test_a_room_whose_presence_was_lost_keeps_no_entries():
    """在室情報が消えていたら（Redis の再起動）延べ人数は分からないので、行を作らない。"""
    room = AnimeRoomFactory(open=False)

    assert repository.close_room_now(room.room_id) is True

    assert not RoomEntryStat.objects.exists()


@pytest.mark.django_db
def test_entries_of_a_revived_room_add_up():
    """管理画面で戻したルームをもう一度閉じたときは、前に残した分へ足す。"""
    room = AnimeRoomFactory()

    add_room_entries(room.room_id, 3)
    add_room_entries(room.room_id, 2)
    add_room_entries(room.room_id, 0)

    assert RoomEntryStat.objects.get(room=room).count == 5


@pytest.mark.django_db
def test_a_room_closes_even_if_its_entries_cannot_be_kept(monkeypatch, caplog):
    """延べ人数のテーブルがまだ無い（本番の migrate の前）ときも、ルームは閉じる。

    リアクション · エフェクトは足し、延べ人数は捨てて記録する。
    """
    room = AnimeRoomFactory()
    enter(room, is_host=True)
    react(room, "S")
    send_effect(room, "fireworks")

    def fail(room_id, count):
        # 実際と同じく、失敗した文でトランザクションを壊す。
        RoomEntryStat.objects.raw("SELECT * FROM no_such_table")[0]

    monkeypatch.setattr(repository, "add_room_entries", fail)

    with caplog.at_level(logging.ERROR, logger="streamer.repository"):
        assert repository.close_room_now(room.room_id) is True

    assert not Room.objects.alive().filter(pk=room.pk).exists()
    assert ANIME_STORE.reaction_stats.get(reaction_type="S").count == 1
    assert ANIME_STORE.effect_stats.get(effect_type="fireworks").count == 1
    assert presence.count_entries(room.room_id) == 0
    (record,) = caplog.records
    assert record.event == "entry_fold_failed"
    assert record.room_id == str(room.room_id)
    assert isinstance(record.exc_info[1], DatabaseError)
