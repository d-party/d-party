"""全サービス共通のテーブル（``Room`` · ``DailyReactionStat`` · ``HourlyEntryStat``）を作る
マイグレーション（0011）のテスト。

これまでの行を写し、以後の元のテーブルへの書き込みも DB のトリガーが写し続ける。
"""

import datetime
import re

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.db.models import F
from django.utils import timezone

from .codes import ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, new_room_code
from .entries import record_entry
from .models import (
    ANIME_STORE,
    DMM_TV,
    AnimeRoom,
    DailyReactionStat,
    DmmRoom,
    DmmSetting,
    HourlyEntryStat,
    Room,
    Setting,
)
from .reactions import add_reaction_counts

APP = "streamer"
BEFORE = [(APP, "0010_drop_reaction_tables")]
AFTER = [(APP, "0011_unified_room_tables")]
CODE_PATTERN = re.compile(rf"[{ROOM_CODE_ALPHABET}]{{{ROOM_CODE_LENGTH}}}")
DAY = datetime.date(2026, 11, 27)


def _migrate(targets):
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate(targets)
    return executor.loader.project_state(targets).apps


@pytest.fixture
def at_before():
    yield _migrate(BEFORE)
    # 後のテストのため、最新まで戻す。
    _migrate(MigrationExecutor(connection).loader.graph.leaf_nodes())


# --- コード ---------------------------------------------------------------------


def test_room_code_is_eleven_base62_characters():
    codes = {new_room_code() for _ in range(200)}

    assert len(codes) == 200
    assert all(CODE_PATTERN.fullmatch(code) for code in codes)


@pytest.mark.django_db
def test_database_generates_codes_of_the_same_shape():
    """トリガーとコピーが使う SQL の関数も、``codes.py`` と同じ形のコードを作る。"""
    with connection.cursor() as cursor:
        cursor.execute("SELECT streamer_new_room_code() FROM generate_series(1, 200)")
        codes = {row[0] for row in cursor.fetchall()}

    assert len(codes) == 200
    assert all(CODE_PATTERN.fullmatch(code) for code in codes)


# --- これまでの行のコピー ----------------------------------------------------------


@pytest.mark.django_db(transaction=True)
def test_existing_rows_are_copied(at_before):
    anime_rooms = at_before.get_model(APP, "AnimeRoom")
    closed = anime_rooms.objects.create(part_id="123", title="星降る町の喫茶店")
    anime_rooms.objects.filter(pk=closed.pk).update(deleted_at=timezone.now())
    at_before.get_model(APP, "Setting").objects.create(
        room=closed, one_way=True, disable_reaction=True
    )
    # 設定の行が無いルーム（古いデータ）。
    plain = anime_rooms.objects.create(part_id="456")
    dmm_rooms = at_before.get_model(APP, "DmmRoom")
    dmm = dmm_rooms.objects.create(part_id="season1/content2")
    at_before.get_model(APP, "DmmSetting").objects.create(
        room=dmm, owner_leave_delete=True
    )
    bare = dmm_rooms.objects.create(part_id="content-only")
    at_before.get_model(APP, "ReactionStat").objects.create(
        date=DAY, reaction_type="S", count=3
    )
    at_before.get_model(APP, "DmmReactionStat").objects.create(
        date=DAY, reaction_type="S", count=4
    )
    at_before.get_model(APP, "EntryStat").objects.create(date=DAY, hour=21, count=5)
    at_before.get_model(APP, "DmmEntryStat").objects.create(date=DAY, hour=21, count=6)
    closed.refresh_from_db()

    new_apps = _migrate(AFTER)

    rooms = {
        room.room_id: room for room in new_apps.get_model(APP, "Room").objects.all()
    }
    assert set(rooms) == {closed.pk, plain.pk, dmm.pk, bare.pk}
    copied = rooms[closed.pk]
    assert copied.service == "anime_store"
    assert copied.meta == {"part_id": "123"}
    assert copied.title == "星降る町の喫茶店"
    assert (copied.one_way, copied.owner_leave_delete, copied.disable_reaction) == (
        True,
        False,
        True,
    )
    assert copied.created_at == closed.created_at
    assert copied.updated_at == closed.updated_at
    assert copied.deleted_at == closed.deleted_at
    assert rooms[plain.pk].deleted_at is None
    assert not rooms[plain.pk].one_way
    assert rooms[dmm.pk].service == "dmm_tv"
    assert rooms[dmm.pk].meta == {"season": "season1", "content": "content2"}
    assert rooms[dmm.pk].owner_leave_delete
    assert rooms[bare.pk].meta == {"season": "", "content": "content-only"}
    codes = {room.code for room in rooms.values()}
    assert len(codes) == len(rooms)
    assert all(CODE_PATTERN.fullmatch(code) for code in codes)

    reactions = new_apps.get_model(APP, "DailyReactionStat").objects
    assert set(reactions.values_list("service", "date", "reaction_type", "count")) == {
        ("anime_store", DAY, "S", 3),
        ("dmm_tv", DAY, "S", 4),
    }
    entries = new_apps.get_model(APP, "HourlyEntryStat").objects
    assert set(entries.values_list("service", "date", "hour", "count")) == {
        ("anime_store", DAY, 21, 5),
        ("dmm_tv", DAY, 21, 6),
    }


@pytest.mark.django_db(transaction=True)
def test_rolling_back_removes_the_triggers(at_before):
    _migrate(AFTER)
    _migrate(BEFORE)

    assert "streamer_room" not in connection.introspection.table_names()
    # トリガーが残っていると、写す先が無くて落ちる。
    at_before.get_model(APP, "AnimeRoom").objects.create(part_id="1")


# --- 以後の書き込み（トリガー） -----------------------------------------------------


@pytest.mark.django_db
def test_new_rooms_are_mirrored_with_a_code():
    anime = AnimeRoom.objects.create(part_id="123", title="作品")
    dmm = DmmRoom.objects.create(part_id="season/content")

    mirrored = Room.objects.get(pk=anime.pk)
    assert mirrored.service == ANIME_STORE.key
    assert mirrored.meta == {"part_id": "123"}
    assert mirrored.title == "作品"
    assert CODE_PATTERN.fullmatch(mirrored.code)
    assert mirrored.created_at == anime.created_at
    assert mirrored.is_alive()
    mirrored_dmm = Room.objects.get(pk=dmm.pk)
    assert mirrored_dmm.service == DMM_TV.key
    assert mirrored_dmm.meta == {"season": "season", "content": "content"}


@pytest.mark.django_db
def test_room_updates_are_mirrored():
    room = AnimeRoom.objects.create(part_id="123")
    code = Room.objects.get(pk=room.pk).code

    room.part_id = "456"
    room.save(update_fields=["part_id", "updated_at"])
    AnimeRoom.objects.filter(pk=room.pk).delete()

    mirrored = Room.objects.get(pk=room.pk)
    assert mirrored.meta == {"part_id": "456"}
    assert mirrored.is_dead()
    assert mirrored.updated_at == room.updated_at
    # コードは作ったときのまま。
    assert mirrored.code == code


@pytest.mark.django_db
def test_dmm_updates_and_revivals_are_mirrored():
    room = DmmRoom.objects.create(part_id="season/content1")

    DmmRoom.objects.filter(pk=room.pk).update(part_id="season/content2")
    DmmRoom.objects.filter(pk=room.pk).delete()
    assert Room.objects.get(pk=room.pk).is_dead()

    DmmRoom.objects.filter(pk=room.pk).update(deleted_at=None)
    mirrored = Room.objects.get(pk=room.pk)
    assert mirrored.meta == {"season": "season", "content": "content2"}
    assert not mirrored.is_dead()


@pytest.mark.django_db
def test_an_update_copies_only_the_columns_it_changed():
    """切り替えの途中で新しいテーブルへ直接書かれた値を、元のテーブルの更新で戻さない。"""
    room = AnimeRoom.objects.create(part_id="123")
    Room.objects.filter(pk=room.pk).delete()

    room.part_id = "456"
    room.save(update_fields=["part_id", "updated_at"])

    mirrored = Room.objects.get(pk=room.pk)
    assert mirrored.meta == {"part_id": "456"}
    assert mirrored.is_dead()


@pytest.mark.django_db
def test_hard_deleted_rooms_are_removed():
    room = AnimeRoom.objects.create(part_id="123")

    room.delete(hard=True)

    assert not Room.objects.filter(pk=room.pk).exists()


@pytest.mark.django_db
def test_settings_are_mirrored_into_the_room():
    anime = AnimeRoom.objects.create(part_id="123")
    setting = Setting.objects.create(room=anime)
    dmm = DmmRoom.objects.create(part_id="s/c")
    DmmSetting.objects.create(room=dmm, disable_reaction=True)
    assert not Room.objects.get(pk=anime.pk).one_way

    setting.one_way = True
    setting.save()

    mirrored = Room.objects.get(pk=anime.pk)
    assert (mirrored.one_way, mirrored.owner_leave_delete) == (True, False)
    assert Room.objects.get(pk=dmm.pk).disable_reaction


@pytest.mark.django_db
def test_entry_counts_are_mirrored_per_service():
    at = datetime.datetime(2026, 11, 27, 21, 5, tzinfo=timezone.get_current_timezone())
    record_entry(ANIME_STORE, at)
    record_entry(ANIME_STORE, at)
    record_entry(DMM_TV, at)

    assert set(
        HourlyEntryStat.objects.values_list("service", "date", "hour", "count")
    ) == {("anime_store", DAY, 21, 2), ("dmm_tv", DAY, 21, 1)}


@pytest.mark.django_db
def test_reaction_counts_are_mirrored_per_service():
    add_reaction_counts(ANIME_STORE, {(DAY, "S"): 2})
    add_reaction_counts(ANIME_STORE, {(DAY, "S"): 3, (DAY, "F"): 1})
    add_reaction_counts(DMM_TV, {(DAY, "S"): 7})

    assert set(
        DailyReactionStat.objects.values_list(
            "service", "date", "reaction_type", "count"
        )
    ) == {
        ("anime_store", DAY, "S", 5),
        ("anime_store", DAY, "F", 1),
        ("dmm_tv", DAY, "S", 7),
    }


@pytest.mark.django_db
def test_counts_added_directly_to_the_new_table_survive():
    """集計は増えた分だけを足すので、新しいテーブルへ直接足された分は消えない。"""
    at = datetime.datetime(2026, 11, 27, 21, 5, tzinfo=timezone.get_current_timezone())
    record_entry(ANIME_STORE, at)
    HourlyEntryStat.objects.update(count=F("count") + 10)

    record_entry(ANIME_STORE, at)

    assert HourlyEntryStat.objects.get().count == 12
