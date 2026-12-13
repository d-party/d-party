"""Tests for the scheduled room reaper (``close_expired_rooms``).

Rooms created more than the maximum lifetime ago are force-closed even when
they are still in use; younger rooms are left alone.
"""

import datetime
import logging

import pytest
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from api.views import MAX_STATS_DAYS

from . import presence
from .factories import AnimeRoomFactory, DmmRoomFactory, enter, pending_reactions, react
from .management.commands import close_expired_rooms
from .models import (
    ANIME_STORE,
    DMM_TV,
    Room,
    RoomEntryStat,
)
from .testing import events


def _make_room(age: datetime.timedelta, *, users: int = 1) -> Room:
    """Create an alive room of the given age that was touched just now."""
    room = AnimeRoomFactory()
    # auto_now_add / auto_now ignore the values passed on create.
    Room.objects.filter(pk=room.pk).update(
        created_at=timezone.now() - age, updated_at=timezone.now()
    )
    for _ in range(users):
        enter(room)
    return room


def _make_dmm_room(age: datetime.timedelta, *, users: int = 1) -> Room:
    """``_make_room`` の DMM TV 版。"""
    room = DmmRoomFactory()
    Room.objects.filter(pk=room.pk).update(
        created_at=timezone.now() - age, updated_at=timezone.now()
    )
    for _ in range(users):
        enter(room)
    return room


# 実行のまとめはコマンドが、閉じたルームごとの ``room_closed`` は ``streamer/closing.py`` が記録する。
LOGGERS = ("streamer.management.commands.close_expired_rooms", "streamer.closing")


@pytest.fixture(autouse=True)
def capture_info(caplog):
    for name in LOGGERS:
        caplog.set_level(logging.INFO, logger=name)


def _closed_count(caplog) -> int:
    (summary,) = events(caplog, "expired_rooms_closed", LOGGERS)
    return summary.rooms


def _is_alive(room: Room) -> bool:
    return Room.objects.alive().filter(pk=room.pk).exists()


@pytest.mark.django_db
def test_closes_rooms_older_than_24_hours_even_if_in_use():
    expired = _make_room(datetime.timedelta(hours=25), users=2)
    young = _make_room(datetime.timedelta(hours=23), users=2)

    call_command("close_expired_rooms")

    # 直近に更新されていても（＝利用中でも）24 時間を超えたルームは閉じる。
    assert _is_alive(expired) is False
    assert presence.room_exists(expired.room_id) is False
    assert presence.count_members(expired.room_id) == 0
    assert _is_alive(young) is True
    assert presence.count_members(young.room_id) == 2


@pytest.mark.django_db
def test_folds_reactions_of_closed_rooms():
    expired = _make_room(datetime.timedelta(hours=25))
    young = _make_room(datetime.timedelta(hours=1))
    react(expired, "S")
    react(expired, "S")
    react(young, "S")

    call_command("close_expired_rooms")

    assert pending_reactions(expired) == 0
    assert ANIME_STORE.reaction_stats.get(reaction_type="S").count == 2
    assert pending_reactions(young) == 1


@pytest.mark.django_db
def test_notifies_connections_still_in_the_room():
    expired = _make_room(datetime.timedelta(hours=25))
    layer = get_channel_layer()
    channel = async_to_sync(layer.new_channel)()
    async_to_sync(layer.group_add)(str(expired.room_id), channel)

    call_command("close_expired_rooms")

    message = async_to_sync(layer.receive)(channel)
    assert message["type"] == "room_send"
    assert message["response"]["action"] == "server_message"
    assert message["response"]["message_type"] == "room_deleted"


@pytest.mark.django_db
def test_hours_option_and_idempotency():
    room = _make_room(datetime.timedelta(hours=3))

    call_command("close_expired_rooms")
    assert _is_alive(room) is True

    call_command("close_expired_rooms", hours=2)
    assert _is_alive(room) is False
    deleted_at = Room.objects.get(pk=room.pk).deleted_at

    # 既に閉じたルームには触らない。
    call_command("close_expired_rooms", hours=2)
    assert Room.objects.get(pk=room.pk).deleted_at == deleted_at


@pytest.mark.django_db
def test_rejects_non_positive_hours():
    with pytest.raises(CommandError):
        call_command("close_expired_rooms", hours=0)


@pytest.mark.django_db
def test_room_closed_by_a_concurrent_run_is_not_counted_or_notified(
    monkeypatch, caplog
):
    from . import closing

    _make_room(datetime.timedelta(hours=25))
    notified = []
    monkeypatch.setattr(closing, "close_room_now", lambda room_id: False)
    monkeypatch.setattr(closing, "notify_room_deleted", notified.append)

    call_command("close_expired_rooms")

    assert notified == []
    assert _closed_count(caplog) == 0
    assert events(caplog, "room_closed", LOGGERS) == []


@pytest.mark.django_db
def test_channel_layer_failure_does_not_fail_the_run(monkeypatch, caplog):
    from . import notify

    class BrokenLayer:
        async def group_send(self, group, message):
            raise ConnectionError("redis is down")

    expired = _make_room(datetime.timedelta(hours=25))
    monkeypatch.setattr(notify, "get_channel_layer", BrokenLayer)

    call_command("close_expired_rooms")

    assert not _is_alive(expired)
    assert _closed_count(caplog) == 1
    # 知らせるのは ``streamer/notify.py``（REST API の常設ルームの削除も使う）。
    (failed,) = events(caplog, "room_notify_failed", "streamer.notify")
    assert failed.levelno == logging.ERROR
    assert (failed.service, failed.room_id) == ("anime_store", str(expired.pk))
    assert f"failed to notify room {expired.pk}" in failed.getMessage()
    assert "redis is down" in failed.exc_text


@pytest.mark.django_db
def test_closes_expired_dmm_rooms_too(caplog):
    expired = _make_dmm_room(datetime.timedelta(hours=25), users=2)
    young = _make_dmm_room(datetime.timedelta(hours=23), users=2)
    anime = _make_room(datetime.timedelta(hours=25))

    call_command("close_expired_rooms")

    assert _is_alive(expired) is False
    assert presence.count_members(expired.room_id) == 0
    assert _is_alive(young) is True
    assert presence.count_members(young.room_id) == 2
    assert _is_alive(anime) is False
    (summary,) = events(caplog, "expired_rooms_closed", LOGGERS)
    assert (summary.rooms, summary.hours) == (2, 24)
    assert (
        summary.getMessage()
        == "closed 2 room(s) older than 24 hour(s), 0 room(s) without presence "
        "and 0 unused fixed room session(s)"
    )
    closed = {
        (r.service, r.room_id, r.reason) for r in events(caplog, "room_closed", LOGGERS)
    }
    assert closed == {
        ("dmm_tv", str(expired.pk), "expired"),
        ("anime_store", str(anime.pk), "expired"),
    }


@pytest.mark.django_db
def test_folds_reactions_of_closed_dmm_rooms_into_dmm_stats():
    expired = _make_dmm_room(datetime.timedelta(hours=25))
    react(expired, "S")
    react(expired, "C")

    call_command("close_expired_rooms")

    assert pending_reactions(expired) == 0
    assert DMM_TV.reaction_stats.get(reaction_type="S").count == 1
    assert DMM_TV.reaction_stats.get(reaction_type="C").count == 1
    # dアニメストアの集計には混ぜない。
    assert ANIME_STORE.reaction_stats.exists() is False


@pytest.mark.django_db
def test_notifies_connections_still_in_a_dmm_room():
    expired = _make_dmm_room(datetime.timedelta(hours=25))
    layer = get_channel_layer()
    channel = async_to_sync(layer.new_channel)()
    async_to_sync(layer.group_add)(str(expired.room_id), channel)

    call_command("close_expired_rooms")

    message = async_to_sync(layer.receive)(channel)
    assert message["response"]["message_type"] == "room_deleted"


@pytest.mark.django_db
def test_closes_rooms_whose_presence_is_gone(caplog):
    """Redis が再起動して在室情報が消えたルームは、寿命の前でも閉じて知らせる。"""
    lost = _make_room(datetime.timedelta(hours=1))
    kept = _make_room(datetime.timedelta(hours=1))
    presence.close_room(lost.room_id)
    channel_layer = get_channel_layer()
    async_to_sync(channel_layer.group_add)(str(lost.pk), "test-lost")

    call_command("close_expired_rooms")

    assert _is_alive(lost) is False
    assert _is_alive(kept) is True
    (summary,) = events(caplog, "expired_rooms_closed", LOGGERS)
    assert (summary.rooms, summary.presence_lost) == (0, 1)
    closed = [(r.room_id, r.reason) for r in events(caplog, "room_closed", LOGGERS)]
    assert closed == [(str(lost.pk), "presence_lost")]
    message = async_to_sync(channel_layer.receive)("test-lost")
    assert message["response"]["message_type"] == "room_deleted"


@pytest.mark.django_db
def test_a_room_just_created_is_not_taken_for_one_without_presence():
    """行を作ってから在室情報を書くまでの合間のルームを、消えたものと見誤らない。"""
    room = _make_room(datetime.timedelta(minutes=1))
    presence.close_room(room.room_id)

    call_command("close_expired_rooms")

    assert _is_alive(room) is True


def _closed_room(age: datetime.timedelta) -> Room:
    """``age`` 前に作られ、もう閉じた（論理削除した）ルーム。延べ人数の行も付ける。"""
    room = AnimeRoomFactory()
    RoomEntryStat.objects.create(room=room, count=3)
    Room.objects.filter(pk=room.pk).update(
        created_at=timezone.now() - age, deleted_at=timezone.now() - age
    )
    return room


@pytest.mark.django_db
class TestPurgingOldRooms:
    """閉じてから長くたったルームの行は消す（作り続けられても、表が際限なく増えないように）。

    公開の統計は作成日で 1 年さかのぼってルームを数えるので、それより新しい行は消さない。
    """

    def test_the_rows_are_kept_longer_than_the_statistics_look_back(self):
        """残す日数は、統計がさかのぼる日数（``MAX_STATS_DAYS``）より長い。"""
        assert close_expired_rooms.ROOM_RETENTION_DAYS > MAX_STATS_DAYS

    def test_only_old_closed_rooms_are_deleted(self, caplog):
        """残す日数より前に作られた、閉じたルームだけを消す（延べ人数の行も一緒に消える）。"""
        retention = datetime.timedelta(days=close_expired_rooms.ROOM_RETENTION_DAYS)
        old = _closed_room(retention + datetime.timedelta(days=1))
        recent = _closed_room(retention - datetime.timedelta(days=1))
        alive = _make_room(datetime.timedelta(hours=1))

        call_command("close_expired_rooms")

        assert not Room.objects.filter(pk=old.pk).exists()
        assert not RoomEntryStat.objects.filter(room_id=old.pk).exists()
        assert Room.objects.filter(pk=recent.pk).exists()
        assert _is_alive(alive)
        (record,) = events(caplog, "closed_rooms_purged", LOGGERS)
        assert (record.rooms, record.days) == (
            1,
            close_expired_rooms.ROOM_RETENTION_DAYS,
        )

    def test_a_run_deletes_a_bounded_number_of_rows(self, monkeypatch):
        """1 回の実行で消すのは ``PURGE_BATCH_SIZE`` × ``PURGE_MAX_BATCHES`` 行まで。残りは次の実行で消す。"""
        monkeypatch.setattr(close_expired_rooms, "PURGE_BATCH_SIZE", 2)
        monkeypatch.setattr(close_expired_rooms, "PURGE_MAX_BATCHES", 2)
        age = datetime.timedelta(days=close_expired_rooms.ROOM_RETENTION_DAYS + 1)
        for _ in range(5):
            _closed_room(age)

        call_command("close_expired_rooms")
        assert Room.objects.count() == 1
        call_command("close_expired_rooms")
        assert Room.objects.count() == 0

    def test_nothing_to_delete_logs_nothing(self, caplog):
        call_command("close_expired_rooms")

        assert events(caplog, "closed_rooms_purged", LOGGERS) == []
