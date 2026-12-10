"""サービスごとのテーブルを、全サービス共通のテーブル（``Room`` · ``DailyReactionStat`` ·
``HourlyEntryStat``）へまとめたマイグレーション（0011 · 0012 · 0013）のテスト。

0011 がこれまでの行を写し、以後の元のテーブルへの書き込みも DB のトリガーが写し続ける。
0012 はモデルを消すだけで、元のテーブルとトリガーは DB に残す（前のリリースへ戻せるように）。
0013 が元のテーブル · トリガー · 関数を消す。
"""

import datetime
import re

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.db.models import F
from django.utils import timezone

from .codes import ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, is_room_code, new_room_code

APP = "streamer"
BEFORE = [(APP, "0010_drop_reaction_tables")]
AFTER = [(APP, "0011_unified_room_tables")]
SWITCHED = [(APP, "0012_stop_using_per_service_tables")]
DROPPED = [(APP, "0013_drop_per_service_tables")]
CODE_PATTERN = re.compile(rf"[{ROOM_CODE_ALPHABET}]{{{ROOM_CODE_LENGTH}}}")
DAY = datetime.date(2026, 11, 27)


def _migrate(targets):
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate(targets)
    return executor.loader.project_state(targets).apps


# サービスごとのテーブル。0012 でモデルを消し、0013 で DB から消す。
LEGACY_TABLES = (
    "streamer_setting",
    "streamer_dmmsetting",
    "streamer_animeroomhistory",
    "streamer_dmmroomhistory",
    "streamer_animeroom",
    "streamer_dmmroom",
    "streamer_reactionstat",
    "streamer_dmmreactionstat",
    "streamer_entrystat",
    "streamer_dmmentrystat",
)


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


@pytest.mark.parametrize(
    "value", ["", "short", "0" * 12, "!" * 11, "あ" * 11, None, 12345678901]
)
def test_values_of_another_shape_are_not_codes(value):
    assert is_room_code(new_room_code())
    assert not is_room_code(value)


@pytest.mark.django_db(transaction=True)
def test_database_generates_codes_of_the_same_shape(at_before):
    """トリガーとコピーが使う SQL の関数も、``codes.py`` と同じ形のコードを作る。"""
    _migrate(AFTER)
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
# 元のテーブルへ書くのは、切り替える前のリリースのコードだけ（切り替えた後に戻したときも含む）。


@pytest.fixture
def mirrored(at_before):
    """0011 まで進めた状態（元のテーブルとトリガーがある）のモデル。"""
    return _migrate(AFTER)


def _room(apps, pk):
    return apps.get_model(APP, "Room").objects.get(pk=pk)


@pytest.mark.django_db(transaction=True)
def test_new_rooms_are_mirrored_with_a_code(mirrored):
    anime = mirrored.get_model(APP, "AnimeRoom").objects.create(
        part_id="123", title="作品"
    )
    dmm = mirrored.get_model(APP, "DmmRoom").objects.create(part_id="season/content")

    room = _room(mirrored, anime.pk)
    assert room.service == "anime_store"
    assert room.meta == {"part_id": "123"}
    assert room.title == "作品"
    assert CODE_PATTERN.fullmatch(room.code)
    assert room.created_at == anime.created_at
    assert room.deleted_at is None
    dmm_room = _room(mirrored, dmm.pk)
    assert dmm_room.service == "dmm_tv"
    assert dmm_room.meta == {"season": "season", "content": "content"}


@pytest.mark.django_db(transaction=True)
def test_room_updates_are_mirrored(mirrored):
    anime_rooms = mirrored.get_model(APP, "AnimeRoom")
    room = anime_rooms.objects.create(part_id="123")
    code = _room(mirrored, room.pk).code
    closed_at = timezone.now()

    room.part_id = "456"
    room.save(update_fields=["part_id", "updated_at"])
    anime_rooms.objects.filter(pk=room.pk).update(deleted_at=closed_at)

    copied = _room(mirrored, room.pk)
    assert copied.meta == {"part_id": "456"}
    assert copied.deleted_at == closed_at
    assert copied.updated_at == room.updated_at
    # コードは作ったときのまま。
    assert copied.code == code


@pytest.mark.django_db(transaction=True)
def test_dmm_updates_and_revivals_are_mirrored(mirrored):
    rooms = mirrored.get_model(APP, "DmmRoom").objects
    room = rooms.create(part_id="season/content1")

    rooms.filter(pk=room.pk).update(
        part_id="season/content2", deleted_at=timezone.now()
    )
    assert _room(mirrored, room.pk).deleted_at is not None

    rooms.filter(pk=room.pk).update(deleted_at=None)
    revived = _room(mirrored, room.pk)
    assert revived.meta == {"season": "season", "content": "content2"}
    assert revived.deleted_at is None


@pytest.mark.django_db(transaction=True)
def test_an_update_copies_only_the_columns_it_changed(mirrored):
    """切り替えの途中で新しいテーブルへ直接書かれた値を、元のテーブルの更新で戻さない。"""
    room = mirrored.get_model(APP, "AnimeRoom").objects.create(part_id="123")
    closed_at = timezone.now()
    mirrored.get_model(APP, "Room").objects.filter(pk=room.pk).update(
        deleted_at=closed_at
    )

    room.part_id = "456"
    room.save(update_fields=["part_id", "updated_at"])

    copied = _room(mirrored, room.pk)
    assert copied.meta == {"part_id": "456"}
    assert copied.deleted_at == closed_at


@pytest.mark.django_db(transaction=True)
def test_hard_deleted_rooms_are_removed(mirrored):
    anime_rooms = mirrored.get_model(APP, "AnimeRoom")
    room = anime_rooms.objects.create(part_id="123")

    anime_rooms.objects.filter(pk=room.pk).delete()

    assert not mirrored.get_model(APP, "Room").objects.filter(pk=room.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_settings_are_mirrored_into_the_room(mirrored):
    anime = mirrored.get_model(APP, "AnimeRoom").objects.create(part_id="123")
    setting = mirrored.get_model(APP, "Setting").objects.create(room=anime)
    dmm = mirrored.get_model(APP, "DmmRoom").objects.create(part_id="s/c")
    mirrored.get_model(APP, "DmmSetting").objects.create(
        room=dmm, disable_reaction=True
    )
    assert not _room(mirrored, anime.pk).one_way

    setting.one_way = True
    setting.save()

    room = _room(mirrored, anime.pk)
    assert (room.one_way, room.owner_leave_delete) == (True, False)
    assert _room(mirrored, dmm.pk).disable_reaction


@pytest.mark.django_db(transaction=True)
def test_counts_are_mirrored_per_service(mirrored):
    entries = mirrored.get_model(APP, "EntryStat").objects
    entries.create(date=DAY, hour=21, count=1)
    entries.update(count=F("count") + 1)
    mirrored.get_model(APP, "DmmEntryStat").objects.create(date=DAY, hour=21, count=1)
    reactions = mirrored.get_model(APP, "ReactionStat").objects
    reactions.create(date=DAY, reaction_type="S", count=2)
    reactions.update(count=F("count") + 3)
    mirrored.get_model(APP, "DmmReactionStat").objects.create(
        date=DAY, reaction_type="S", count=7
    )

    hourly = mirrored.get_model(APP, "HourlyEntryStat").objects
    assert set(hourly.values_list("service", "date", "hour", "count")) == {
        ("anime_store", DAY, 21, 2),
        ("dmm_tv", DAY, 21, 1),
    }
    daily = mirrored.get_model(APP, "DailyReactionStat").objects
    assert set(daily.values_list("service", "date", "reaction_type", "count")) == {
        ("anime_store", DAY, "S", 5),
        ("dmm_tv", DAY, "S", 7),
    }


@pytest.mark.django_db(transaction=True)
def test_counts_added_directly_to_the_new_table_survive(mirrored):
    """集計は増えた分だけを足すので、新しいテーブルへ直接足された分は消えない。"""
    entries = mirrored.get_model(APP, "EntryStat").objects
    entries.create(date=DAY, hour=21, count=1)
    hourly = mirrored.get_model(APP, "HourlyEntryStat").objects
    hourly.update(count=F("count") + 10)

    entries.update(count=F("count") + 1)

    assert hourly.get().count == 12


# --- 元のテーブルの削除（0012） -----------------------------------------------------


@pytest.mark.django_db(transaction=True)
def test_per_service_tables_keep_mirroring_after_the_switch(mirrored):
    """0012 は DB を変えない。前のリリースへ戻しても、元のテーブルへの書き込みが写り続ける。"""
    _migrate(SWITCHED)

    room = mirrored.get_model(APP, "AnimeRoom").objects.create(part_id="123")
    mirrored.get_model(APP, "EntryStat").objects.create(date=DAY, hour=21, count=5)

    assert _room(mirrored, room.pk).meta == {"part_id": "123"}
    assert mirrored.get_model(APP, "HourlyEntryStat").objects.get().count == 5


# --- 元のテーブルを消す（0013） -----------------------------------------------------


def _mirror_functions() -> list[str]:
    with connection.cursor() as cursor:
        cursor.execute("SELECT proname FROM pg_proc WHERE proname LIKE 'streamer_%'")
        return [name for (name,) in cursor.fetchall()]


@pytest.mark.django_db(transaction=True)
def test_dropping_removes_the_per_service_tables_and_keeps_the_rows(mirrored):
    room = mirrored.get_model(APP, "AnimeRoom").objects.create(part_id="123")
    mirrored.get_model(APP, "DmmEntryStat").objects.create(date=DAY, hour=21, count=5)

    apps = _migrate(DROPPED)

    assert not set(LEGACY_TABLES) & set(connection.introspection.table_names())
    assert _mirror_functions() == []
    assert _room(apps, room.pk).meta == {"part_id": "123"}
    assert apps.get_model(APP, "HourlyEntryStat").objects.get().count == 5
    # コードは Python が作る。DB の関数が無くても、ルームを作れる。
    apps.get_model(APP, "Room").objects.create(
        service="dmm_tv", code=new_room_code(), meta={"season": "s", "content": "c"}
    )


@pytest.mark.django_db(transaction=True)
def test_reversing_the_drop_restores_empty_tables_that_mirror(mirrored):
    """逆向きは開発 · テスト用。行は戻らないが、前の migration が前提とする形には戻る。"""
    mirrored.get_model(APP, "AnimeRoom").objects.create(part_id="123")
    _migrate(DROPPED)

    _migrate(SWITCHED)

    assert set(LEGACY_TABLES) <= set(connection.introspection.table_names())
    assert not mirrored.get_model(APP, "AnimeRoom").objects.exists()
    room = mirrored.get_model(APP, "DmmRoom").objects.create(part_id="s/c")
    mirrored.get_model(APP, "DmmSetting").objects.create(room=room, one_way=True)
    assert _room(mirrored, room.pk).one_way is True
    assert mirrored.get_model(APP, "Room").objects.count() == 2
