"""Tests for the startup ghost-session reaper (``close_active_sessions``).

Only rooms/users whose ``updated_at`` is older than ``STALE_AFTER`` should be
closed; sessions touched recently (i.e. still being served) must be left alive
so that running on a fresh replica never wipes another replica's live sessions.
"""

import datetime
import logging

import pytest
from django.core.management import call_command
from django.utils import timezone

from .factories import (
    AnimeRoomFactory,
    AnimeUserFactory,
    DmmRoomFactory,
    DmmUserFactory,
)
from .models import (
    AnimeReaction,
    AnimeRoom,
    AnimeUser,
    DmmReaction,
    DmmReactionStat,
    DmmRoom,
    DmmUser,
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

    stale_user = AnimeUserFactory()
    fresh_user = AnimeUserFactory()
    _set_updated_at(stale_user.room_id, stale)
    _set_updated_at(stale_user, stale)
    _set_updated_at(fresh_user.room_id, fresh)
    _set_updated_at(fresh_user, fresh)

    call_command("close_active_sessions")

    # 古い (>1日) 行は論理削除され、新しい行は alive のまま残る。
    assert AnimeUser.objects.alive().filter(pk=stale_user.pk).exists() is False
    assert AnimeRoom.objects.alive().filter(pk=stale_user.room_id.pk).exists() is False
    assert AnimeUser.objects.alive().filter(pk=fresh_user.pk).exists() is True
    assert AnimeRoom.objects.alive().filter(pk=fresh_user.room_id.pk).exists() is True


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

    stale_user = DmmUserFactory()
    fresh_user = DmmUserFactory()
    _set_updated_at(stale_user.room_id, stale)
    _set_updated_at(stale_user, stale)
    _set_updated_at(fresh_user.room_id, fresh)
    _set_updated_at(fresh_user, fresh)

    call_command("close_active_sessions")

    assert DmmUser.objects.alive().filter(pk=stale_user.pk).exists() is False
    assert DmmRoom.objects.alive().filter(pk=stale_user.room_id.pk).exists() is False
    assert DmmUser.objects.alive().filter(pk=fresh_user.pk).exists() is True
    assert DmmRoom.objects.alive().filter(pk=fresh_user.room_id.pk).exists() is True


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
    users = (AnimeUserFactory(), DmmUserFactory())
    for user in users:
        _set_updated_at(user.room_id, stale)
        _set_updated_at(user, stale)

    call_command("close_active_sessions")

    (summary,) = _events(caplog, "stale_sessions_closed")
    assert (summary.users, summary.rooms) == (2, 2)
    assert summary.getMessage() == "closed 2 stale user(s) and 2 stale room(s)"
    closed = {(r.service, r.room_id, r.reason) for r in _events(caplog, "room_closed")}
    assert closed == {
        ("anime_store", str(users[0].room_id.pk), "stale"),
        ("dmm_tv", str(users[1].room_id.pk), "stale"),
    }


@pytest.mark.django_db
def test_a_run_with_nothing_stale_still_logs_its_summary(caplog):
    caplog.set_level(logging.INFO, logger=LOGGER)
    AnimeUserFactory()

    call_command("close_active_sessions")

    (summary,) = _events(caplog, "stale_sessions_closed")
    assert (summary.users, summary.rooms) == (0, 0)
    assert _events(caplog, "room_closed") == []
