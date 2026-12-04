"""Tests for the startup ghost-session reaper (``close_active_sessions``).

Only rooms whose ``updated_at`` is older than ``STALE_AFTER`` should be
closed; sessions touched recently (i.e. still being served) must be left alive
so that running on a fresh replica never wipes another replica's live sessions.
"""

import datetime
import logging

import pytest
from django.core.management import call_command
from django.utils import timezone

from . import presence
from .factories import AnimeRoomFactory, DmmRoomFactory, enter
from .models import (
    AnimeReaction,
    AnimeRoom,
    DmmReaction,
    DmmReactionStat,
    DmmRoom,
    ReactionStat,
)

LOGGER = "streamer.management.commands.close_active_sessions"


def _events(caplog, event: str) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == LOGGER and getattr(r, "event", None) == event
    ]


def _set_updated_at(instance, when):
    """Force ``updated_at`` past the ``auto_now`` that fires on save."""
    type(instance).objects.filter(pk=instance.pk).update(updated_at=when)


@pytest.mark.django_db
def test_closes_only_stale_alive_rows():
    stale = timezone.now() - datetime.timedelta(days=2)
    fresh = timezone.now() - datetime.timedelta(minutes=5)

    stale_room = AnimeRoomFactory()
    fresh_room = AnimeRoomFactory()
    enter(stale_room)
    enter(fresh_room)
    _set_updated_at(stale_room, stale)
    _set_updated_at(fresh_room, fresh)

    call_command("close_active_sessions")

    # 古い (>1日) ルームは論理削除されて在室情報も消え、新しいルームはそのまま残る。
    assert AnimeRoom.objects.alive().filter(pk=stale_room.pk).exists() is False
    assert not presence.room_exists(stale_room.room_id)
    assert presence.count_members(stale_room.room_id) == 0
    assert AnimeRoom.objects.alive().filter(pk=fresh_room.pk).exists() is True
    assert presence.count_members(fresh_room.room_id) == 1


@pytest.mark.django_db
def test_idempotent_and_keeps_recent_room():
    room = AnimeRoomFactory()
    _set_updated_at(room, timezone.now())

    call_command("close_active_sessions")
    call_command("close_active_sessions")

    assert AnimeRoom.objects.alive().filter(pk=room.pk).exists() is True


@pytest.mark.django_db
def test_folds_reactions_of_stale_rooms():
    stale = timezone.now() - datetime.timedelta(days=2)
    room = AnimeRoomFactory()
    AnimeReaction.objects.create(room_id=room, reaction_type="S")
    AnimeReaction.objects.create(room_id=room, reaction_type="S")
    _set_updated_at(room, stale)
    before = sum(ReactionStat.objects.values_list("count", flat=True))

    call_command("close_active_sessions")

    assert AnimeRoom.objects.alive().filter(pk=room.pk).exists() is False
    assert AnimeReaction.objects.filter(room_id=room).exists() is False
    assert sum(ReactionStat.objects.values_list("count", flat=True)) == before + 2


@pytest.mark.django_db
def test_closes_stale_dmm_rows_too():
    stale = timezone.now() - datetime.timedelta(days=2)
    fresh = timezone.now() - datetime.timedelta(minutes=5)

    stale_room = DmmRoomFactory()
    fresh_room = DmmRoomFactory()
    enter(stale_room)
    enter(fresh_room)
    _set_updated_at(stale_room, stale)
    _set_updated_at(fresh_room, fresh)

    call_command("close_active_sessions")

    assert DmmRoom.objects.alive().filter(pk=stale_room.pk).exists() is False
    assert presence.count_members(stale_room.room_id) == 0
    assert DmmRoom.objects.alive().filter(pk=fresh_room.pk).exists() is True
    assert presence.count_members(fresh_room.room_id) == 1


@pytest.mark.django_db
def test_folds_reactions_of_stale_dmm_rooms_into_dmm_stats():
    stale = timezone.now() - datetime.timedelta(days=2)
    room = DmmRoomFactory()
    DmmReaction.objects.create(room_id=room, reaction_type="S")
    DmmReaction.objects.create(room_id=room, reaction_type="S")
    _set_updated_at(room, stale)

    call_command("close_active_sessions")

    assert DmmRoom.objects.alive().filter(pk=room.pk).exists() is False
    assert DmmReaction.objects.filter(room_id=room).exists() is False
    assert DmmReactionStat.objects.get(reaction_type="S").count == 2
    # dアニメストアの集計には混ぜない。
    assert ReactionStat.objects.exists() is False


@pytest.mark.django_db
def test_counts_rows_of_every_service(caplog):
    caplog.set_level(logging.INFO, logger=LOGGER)
    stale = timezone.now() - datetime.timedelta(days=2)
    rooms = (AnimeRoomFactory(), DmmRoomFactory())
    for room in rooms:
        _set_updated_at(room, stale)

    call_command("close_active_sessions")

    (summary,) = _events(caplog, "stale_sessions_closed")
    assert summary.rooms == 2
    assert summary.getMessage() == "closed 2 stale room(s)"
    closed = {(r.service, r.room_id, r.reason) for r in _events(caplog, "room_closed")}
    assert closed == {
        ("anime_store", str(rooms[0].pk), "stale"),
        ("dmm_tv", str(rooms[1].pk), "stale"),
    }


@pytest.mark.django_db
def test_a_run_with_nothing_stale_still_logs_its_summary(caplog):
    caplog.set_level(logging.INFO, logger=LOGGER)
    AnimeRoomFactory()

    call_command("close_active_sessions")

    (summary,) = _events(caplog, "stale_sessions_closed")
    assert summary.rooms == 0
    assert _events(caplog, "room_closed") == []


@pytest.mark.django_db
def test_room_closed_by_someone_else_meanwhile_is_not_counted(monkeypatch, caplog):
    from .management.commands import close_active_sessions

    caplog.set_level(logging.INFO, logger=LOGGER)
    room = AnimeRoomFactory()
    _set_updated_at(room, timezone.now() - datetime.timedelta(days=2))
    monkeypatch.setattr(
        close_active_sessions, "close_room_now", lambda service, room_id: False
    )

    call_command("close_active_sessions")

    (summary,) = _events(caplog, "stale_sessions_closed")
    assert summary.rooms == 0
    assert _events(caplog, "room_closed") == []
