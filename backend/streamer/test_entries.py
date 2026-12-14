"""入室数の集計（``entries.py``）と、入室のたびに数える ``repository`` のテスト。

入室（create と join）ごとの ``HourlyEntryStat``（統計 API の利用者数の元）と、閉じたルームの延べ人数
（``RoomEntryStat``。管理画面のルーム一覧）を確かめる。延べ人数の元になる在室情報の採番は
``test_presence.py``、統計 API の形は ``api/test_views.py`` が持つ。
"""

import datetime
import logging

import pytest
from channels.db import database_sync_to_async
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
from .factories import (
    AnimeRoomFactory,
    effect_stats,
    enter,
    is_in_room,
    leave_room,
    react,
    reaction_stats,
    send_effect,
)
from .models import ANIME_STORE, DMM_TV, HourlyEntryStat, Room, RoomEntryStat
from .testing import (
    SERVER_RESTART,
    connect,
    create,
    disconnect,
    join,
    recv_until,
    room_with_guests,
    send_action,
    spectate,
)


def _at(year, month, day, hour, minute=0) -> datetime.datetime:
    """settings の TIME_ZONE（Asia/Tokyo）での時刻。"""
    return datetime.datetime(
        year, month, day, hour, minute, tzinfo=timezone.get_current_timezone()
    )


@database_sync_to_async
def _totals() -> tuple[int, int]:
    """``(dアニメストアの入室数, DMM TV の入室数)``。"""
    return (
        sum(ANIME_STORE.entry_stats.values_list("count", flat=True)),
        sum(DMM_TV.entry_stats.values_list("count", flat=True)),
    )


@database_sync_to_async
def _room_entries(room_id: object) -> int | None:
    """閉じたルーム ``room_id`` に残った延べ人数。行が無ければ ``None``。"""
    stat = RoomEntryStat.objects.filter(room_id=room_id).first()
    return None if stat is None else stat.count


def _fail_on_a_missing_table(*args) -> None:
    """集計のテーブルがまだ無い（migrate の前）ときと同じく、失敗した文でトランザクションを壊す。"""
    HourlyEntryStat.objects.raw("SELECT * FROM no_such_table")[0]


@pytest.mark.django_db
class TestRecordEntry:
    """``record_entry`` は、サービス × 日 × 時間帯の行へ 1 を足す。"""

    def test_adds_to_the_slot_of_the_local_day_and_hour(self):
        """同じ時間帯の入室は同じ行へ足し、時間帯が変われば別の行にする。"""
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
        """日付と時間帯は UTC ではなく TIME_ZONE で切る（統計 API の期間の切り方と同じ）。

        UTC の 11/27 15:30 は、Asia/Tokyo では 11/28 の 0 時台。
        """
        assert settings.TIME_ZONE == "Asia/Tokyo"

        record_entry(
            ANIME_STORE, datetime.datetime(2026, 11, 27, 15, 30, tzinfo=datetime.UTC)
        )

        slot = ANIME_STORE.entry_stats.get()
        assert (slot.date, slot.hour) == (datetime.date(2026, 11, 28), 0)

    def test_defaults_to_now(self, monkeypatch):
        """時刻を省くと、今の時間帯へ数える。"""
        monkeypatch.setattr(timezone, "now", lambda: _at(2026, 11, 27, 23, 59))

        record_entry(ANIME_STORE)

        slot = ANIME_STORE.entry_stats.get()
        assert (slot.date, slot.hour, slot.count) == (
            datetime.date(2026, 11, 27),
            23,
            1,
        )

    def test_services_are_counted_separately(self):
        """同じ時間帯でも、サービスごとに別の行で数える。"""
        record_entry(ANIME_STORE, _at(2026, 11, 27, 21))
        record_entry(DMM_TV, _at(2026, 11, 27, 21))
        record_entry(DMM_TV, _at(2026, 11, 27, 21))

        assert ANIME_STORE.entry_stats.get().count == 1
        assert DMM_TV.entry_stats.get().count == 2

    def test_adds_when_another_connection_created_the_slot_first(self, monkeypatch):
        """行が無いのを見てから作るまでの間に別の接続が同じ行を作っても、取りこぼさずに足す。"""
        when = _at(2026, 11, 27, 21)
        HourlyEntryStat.objects.create(
            service=ANIME_STORE.key, date=when.date(), hour=when.hour, count=1
        )
        real_update = QuerySet.update
        calls = []

        def miss_the_row_once(queryset, **fields):
            # 最初の足し込みだけ、まだ行が無かったことにする。
            calls.append(fields)
            return 0 if len(calls) == 1 else real_update(queryset, **fields)

        monkeypatch.setattr(QuerySet, "update", miss_the_row_once)

        record_entry(ANIME_STORE, when)

        assert ANIME_STORE.entry_stats.get().count == 2

    def test_unique_per_day_and_hour(self):
        """同じサービス × 日 × 時間帯の行は 1 つだけ（同時の最初の入室を一意制約で 1 行にする）。"""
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
    """読み出しは全サービスを合算し、``since`` の日（その日を含む）以降に絞る。"""

    @pytest.fixture(autouse=True)
    def entered(self):
        """11/25 に 3 件（9 時台 1 · 21 時台 2）、11/27 の 9 時台に 1 件。サービスはまたがる。"""
        for service, when in [
            (ANIME_STORE, _at(2026, 11, 25, 9)),
            (ANIME_STORE, _at(2026, 11, 25, 21)),
            (DMM_TV, _at(2026, 11, 25, 21)),
            (DMM_TV, _at(2026, 11, 27, 9)),
        ]:
            record_entry(service, when)

    @pytest.mark.parametrize(
        ("since", "expected"),
        [
            (
                datetime.date(2026, 11, 1),
                [
                    {"day": datetime.date(2026, 11, 25), "count": 3},
                    {"day": datetime.date(2026, 11, 27), "count": 1},
                ],
            ),
            (
                datetime.date(2026, 11, 26),
                [{"day": datetime.date(2026, 11, 27), "count": 1}],
            ),
        ],
        ids=["all", "since"],
    )
    def test_per_day_merges_services_in_date_order(self, since, expected):
        """日ごとの入室数を日付順に返し、入室の無い日は含めない。"""
        assert entries_per_day(since) == expected

    @pytest.mark.parametrize(
        ("since", "expected"),
        [
            (datetime.date(2026, 11, 1), 4),
            (datetime.date(2026, 11, 26), 1),
            (datetime.date(2026, 11, 27), 1),
            (datetime.date(2026, 11, 28), 0),
        ],
        ids=["all", "since_a_day_without_entries", "since_the_day", "after"],
    )
    def test_total(self, since, expected):
        """入室数の合計。``since`` の日の分は含め、入室が無ければ 0。"""
        assert entries_total(since) == expected

    @pytest.mark.parametrize(
        ("since", "counts", "first"),
        [
            (datetime.date(2026, 11, 1), {9: 2, 21: 2}, datetime.date(2026, 11, 25)),
            (datetime.date(2026, 11, 26), {9: 1}, datetime.date(2026, 11, 27)),
            (datetime.date(2026, 11, 28), {}, None),
        ],
        ids=["all", "since_skips_earlier_days", "without_entries"],
    )
    def test_by_hour_reports_the_first_day(self, since, counts, first):
        """時間帯ごとの入室数と、期間で最初に入室があった日。入室が無ければ日は ``None``。"""
        assert entries_by_hour(since) == (counts, first)


@pytest.mark.django_db(transaction=True)
class TestCountingEntries:
    """入室（create と join）のたびにそのサービスへ 1 を足し、ほかでは足さない。"""

    @pytest.mark.parametrize(
        ("consumer", "totals"),
        [
            (AnimePartyConsumer, [(1, 0), (2, 0)]),
            (DmmPartyConsumer, [(0, 1), (0, 2)]),
        ],
        ids=["anime_store", "dmm_tv"],
    )
    async def test_create_and_join_each_count_one_entry(self, consumer, totals):
        """``create`` と ``join`` は、接続したサービスの入室数へ 1 ずつ足す。退室しても減らない。"""
        host = await connect(consumer)
        created = await create(host)
        assert await _totals() == totals[0]

        guest = await connect(consumer)
        await join(guest, created["room_id"])
        assert await _totals() == totals[1]

        await disconnect(guest, host)
        assert await _totals() == totals[1]

    async def test_spectating_and_a_failed_join_are_not_entries(self):
        """観覧（``spectate``）と、入れなかった ``join`` は数えない。"""
        room = await database_sync_to_async(AnimeRoomFactory)()
        spectator = await connect()
        await spectate(spectator, room.room_id)
        stranger = await connect()
        await send_action(stranger, "join", room_id="nope", user_name="a")
        failed = await recv_until(stranger, "server_message")
        assert failed["message_type"] == "failed_join"

        assert await _totals() == (0, 0)
        await disconnect(spectator)

    async def test_a_resume_is_not_another_entry(self):
        """再接続（``resume_token``）で戻った分は、入室数にも閉じたルームの延べ人数にも足さない。"""
        party = await room_with_guests()
        await party.guests[0].disconnect(code=SERVER_RESTART)
        back = await connect()

        resumed = await join(
            back, party.room_id, resume_token=party.joined[0]["resume_token"]
        )

        assert resumed["user"] == party.joined[0]["user"]
        assert await _totals() == (2, 0)
        await send_action(party.host, "delete_room")
        # 自分宛ての配信は、送った action の処理（ルームを閉じる）が終わってから届く。
        deleted = await recv_until(party.host, "server_message")
        assert deleted["message_type"] == "room_deleted"
        assert await _room_entries(party.room_id) == 2
        await disconnect(party.host, back)


@pytest.mark.django_db
class TestEntryCountFailure:
    """入室数を足せなくても、入室は止めない。

    テストを外側の atomic（``transaction=True`` でない ``django_db``）の中で走らせ、集計の失敗が
    そのトランザクションを壊さないことまで見る。``transaction=True`` だと外側の atomic が無く、失敗した
    文の後でも続けて書けてしまうので、壊していても確かめにならない。
    """

    def test_entering_succeeds_even_if_the_entry_cannot_be_counted(
        self, monkeypatch, caplog
    ):
        """集計のテーブルがまだ無い（本番の migrate の前）ときも、入室させて記録する。

        外側のトランザクションも壊さない（続けて書ける）。
        """
        monkeypatch.setattr(repository, "record_entry", _fail_on_a_missing_table)
        room = AnimeRoomFactory()

        with caplog.at_level(logging.ERROR, logger="streamer.repository"):
            member = repository.add_user.func(
                room, user_name="guest", user_icon="FaCat", conn="conn-1"
            )
            another = AnimeRoomFactory()

        assert is_in_room(room.room_id, member.user_id)
        assert Room.objects.filter(pk=another.pk).exists()
        (record,) = caplog.records
        assert record.event == "entry_count_failed"
        assert record.service == "anime_store"
        assert isinstance(record.exc_info[1], DatabaseError)


@pytest.mark.django_db
class TestRoomEntries:
    """ルームを閉じるとき、延べ人数（在室情報の採番）を ``RoomEntryStat`` へ移す。"""

    def test_closing_a_room_keeps_how_many_entered(self):
        """閉じたルームの延べ人数は DB に残る。退室した人も数える。"""
        room = AnimeRoomFactory()
        enter(room, is_host=True)
        leave_room(room.room_id, enter(room).user_id)

        assert repository.close_room_now(room.room_id) is True

        assert RoomEntryStat.objects.get(room=room).count == 2
        assert presence.count_entries(room.room_id) == 0

    def test_a_room_closed_twice_keeps_its_entries_once(self):
        """閉じ終えたルームをもう一度閉じても（ホストの削除と猶予後の削除のように、順に 2 回閉じた）、2 回足さない。

        並行して閉じる場合（ルームの行のロック）は ``test_stats_folding.py`` が受け持つ。
        """
        room = AnimeRoomFactory()
        enter(room, is_host=True)
        repository.close_room_now(room.room_id)

        assert repository.close_room_now(room.room_id) is False

        assert RoomEntryStat.objects.get(room=room).count == 1

    def test_a_room_whose_presence_was_lost_keeps_no_entries(self):
        """在室情報が消えていたら（Redis の再起動）延べ人数は分からないので、行を作らない（一覧は空欄）。"""
        room = AnimeRoomFactory(open=False)

        assert repository.close_room_now(room.room_id) is True

        assert not RoomEntryStat.objects.exists()

    def test_entries_of_a_revived_room_add_up(self):
        """管理画面で戻したルームをもう一度閉じたときは、前に残した分へ足す（0 は足さない）。"""
        room = AnimeRoomFactory()

        add_room_entries(room.room_id, 3)
        add_room_entries(room.room_id, 2)
        add_room_entries(room.room_id, 0)

        assert RoomEntryStat.objects.get(room=room).count == 5

    def test_a_room_closes_even_if_its_entries_cannot_be_kept(
        self, monkeypatch, caplog
    ):
        """延べ人数のテーブルがまだ無い（本番の migrate の前）ときも、ルームは閉じる。

        リアクション · エフェクトは足し、延べ人数は捨てて記録する。
        """
        room = AnimeRoomFactory()
        enter(room, is_host=True)
        react(room, "S")
        send_effect(room, "fireworks")
        monkeypatch.setattr(repository, "add_room_entries", _fail_on_a_missing_table)

        with caplog.at_level(logging.ERROR, logger="streamer.repository"):
            assert repository.close_room_now(room.room_id) is True

        assert not Room.objects.alive().filter(pk=room.pk).exists()
        assert reaction_stats(ANIME_STORE).get(reaction_type="S").count == 1
        assert effect_stats(ANIME_STORE).get(effect_type="fireworks").count == 1
        assert presence.count_entries(room.room_id) == 0
        (record,) = caplog.records
        assert record.event == "entry_fold_failed"
        assert record.room_id == str(room.room_id)
        assert isinstance(record.exc_info[1], DatabaseError)
