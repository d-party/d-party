"""入室数の集計テーブルを作るマイグレーション（0008）のテスト。

これまでの入室（参加ユーザーの行）を集計へ流し込むので、統計 API の数字が切り替えの前後で
変わらない。
"""

import datetime

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.utils import timezone

pytestmark = pytest.mark.django_db(transaction=True)

APP = "streamer"
BEFORE = [(APP, "0007_dmmroom_dmmreactionstat_dmmsetting_dmmreaction_and_more")]
AFTER = [(APP, "0008_entrystat")]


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


def _enter(apps, room_model: str, user_model: str, part_id: str, entered: list):
    room = apps.get_model(APP, room_model).objects.create(part_id=part_id)
    users = apps.get_model(APP, user_model)
    for when in entered:
        user = users.objects.create(room_id=room, user_name="a")
        # auto_now_add は create 時に渡した値を無視する。
        users.objects.filter(pk=user.pk).update(created_at=when)
    return users


def test_backfills_past_entries_per_local_day_and_hour(at_before):
    tz = timezone.get_current_timezone()
    anime_users = _enter(
        at_before,
        "AnimeRoom",
        "AnimeUser",
        "1",
        [
            datetime.datetime(2026, 11, 27, 21, 5, tzinfo=tz),
            datetime.datetime(2026, 11, 27, 21, 50, tzinfo=tz),
            datetime.datetime(2026, 11, 27, 23, 0, tzinfo=tz),
            # UTC の 11/27 15:30 は、Asia/Tokyo では 11/28 の 0 時台。
            datetime.datetime(2026, 11, 27, 15, 30, tzinfo=datetime.UTC),
        ],
    )
    # 退室済み（論理削除）の行も、入室としては数える。
    anime_users.objects.filter(created_at__hour=23).update(deleted_at=timezone.now())
    _enter(
        at_before,
        "DmmRoom",
        "DmmUser",
        "season/content",
        [datetime.datetime(2026, 11, 26, 8, 0, tzinfo=tz)],
    )

    new_apps = _migrate(AFTER)

    def slots(model: str) -> list[tuple]:
        stat = new_apps.get_model(APP, model)
        return list(
            stat.objects.order_by("date", "hour").values_list("date", "hour", "count")
        )

    assert slots("EntryStat") == [
        (datetime.date(2026, 11, 27), 21, 2),
        (datetime.date(2026, 11, 27), 23, 1),
        (datetime.date(2026, 11, 28), 0, 1),
    ]
    assert slots("DmmEntryStat") == [(datetime.date(2026, 11, 26), 8, 1)]


def test_empty_database_backfills_nothing(at_before):
    new_apps = _migrate(AFTER)

    assert not new_apps.get_model(APP, "EntryStat").objects.exists()
    assert not new_apps.get_model(APP, "DmmEntryStat").objects.exists()


def test_user_tables_are_dropped_after_their_entries_are_counted(at_before):
    """0008 が入室数を集計へ移してから、0009 が参加ユーザーのテーブルを消す。"""
    tz = timezone.get_current_timezone()
    _enter(
        at_before,
        "AnimeRoom",
        "AnimeUser",
        "1",
        [datetime.datetime(2026, 11, 27, 21, 5, tzinfo=tz)],
    )

    new_apps = _migrate([(APP, "0009_drop_user_tables")])

    tables = connection.introspection.table_names()
    assert "streamer_animeuser" not in tables
    assert "streamer_dmmuser" not in tables
    stat = new_apps.get_model(APP, "EntryStat")
    assert [row.count for row in stat.objects.all()] == [1]


def test_remaining_reactions_are_counted_before_their_tables_are_dropped(at_before):
    """0010 は、続いているルームのリアクションを集計へ足してからテーブルを消す。"""
    tz = timezone.get_current_timezone()
    day = datetime.datetime(2026, 11, 27, 21, 5, tzinfo=tz)
    room = at_before.get_model(APP, "AnimeRoom").objects.create(part_id="1")
    reactions = at_before.get_model(APP, "AnimeReaction")
    for reaction_type in ("S", "S", "F"):
        reactions.objects.create(room_id=room, reaction_type=reaction_type)
    reactions.objects.update(created_at=day)
    stats = at_before.get_model(APP, "ReactionStat")
    stats.objects.create(date=day.date(), reaction_type="S", count=10)
    dmm_room = at_before.get_model(APP, "DmmRoom").objects.create(part_id="s/c")
    dmm_reactions = at_before.get_model(APP, "DmmReaction")
    dmm_reactions.objects.create(room_id=dmm_room, reaction_type="C")
    dmm_reactions.objects.update(created_at=day)

    new_apps = _migrate([(APP, "0010_drop_reaction_tables")])

    tables = connection.introspection.table_names()
    assert "streamer_animereaction" not in tables
    assert "streamer_dmmreaction" not in tables

    def counts(model: str) -> dict:
        stat = new_apps.get_model(APP, model)
        return {(row.date, row.reaction_type): row.count for row in stat.objects.all()}

    assert counts("ReactionStat") == {
        (day.date(), "S"): 12,
        (day.date(), "F"): 1,
    }
    assert counts("DmmReactionStat") == {(day.date(), "C"): 1}
