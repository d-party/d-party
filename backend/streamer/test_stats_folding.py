"""Tests for reaction folding into ``ReactionStat`` on room end."""

import datetime

import pytest
from django.utils import timezone

from .factories import AnimeRoomFactory, DmmRoomFactory
from .models import (
    ANIME_STORE,
    DMM_TV,
    AnimeReaction,
    DmmReaction,
    DmmReactionStat,
    ReactionStat,
)
from .reactions import fold_room_reactions


def _make_reaction(room, reaction_type: str, when: datetime.datetime):
    """Create a reaction then force ``created_at`` (``auto_now_add`` ignores it)."""
    reaction = AnimeReaction.objects.create(room_id=room, reaction_type=reaction_type)
    AnimeReaction.objects.filter(pk=reaction.pk).update(created_at=when)
    return reaction


def _day(when: datetime.datetime) -> datetime.date:
    """The day bucket ``fold_room_reactions`` uses for ``when``.

    ``TruncDate`` converts to the active timezone (``TIME_ZONE``, USE_TZ=True)
    before truncating, so stats are bucketed per *local* day. ``timezone.now()``
    is UTC-aware and its ``.date()`` is the UTC day, which differs from the
    local day for part of each day (e.g. Asia/Tokyo from 15:00 UTC onwards) —
    asserting on it made these tests fail depending on the time of day.
    """
    return timezone.localtime(when).date()


@pytest.mark.django_db
def test_fold_room_reactions_aggregates_and_hard_deletes():
    """畳み込みで日次×種別に集計され、生の AnimeReaction は物理削除される。"""
    room = AnimeRoomFactory()
    day1 = timezone.now() - datetime.timedelta(days=2)
    day2 = timezone.now() - datetime.timedelta(days=1)
    _make_reaction(room, "S", day1)
    _make_reaction(room, "S", day1)
    _make_reaction(room, "F", day1)
    _make_reaction(room, "S", day2)

    fold_room_reactions(room.room_id, service=ANIME_STORE)

    assert AnimeReaction.objects.filter(room_id=room.room_id).count() == 0
    # day1: S=2, F=1 / day2: S=1。TruncDate は TIME_ZONE(JST) で切るため、
    # 期待日付も _day()（= localdate）で合わせる（UTC .date() だと夕方に日付がずれる）。
    assert ReactionStat.objects.get(date=_day(day1), reaction_type="S").count == 2
    assert ReactionStat.objects.get(date=_day(day1), reaction_type="F").count == 1
    assert ReactionStat.objects.get(date=_day(day2), reaction_type="S").count == 1


@pytest.mark.django_db
def test_fold_room_reactions_accumulates_into_existing_rows():
    """同じ日×種別へ複数回畳み込むと count が加算される。"""
    day = timezone.now() - datetime.timedelta(days=1)

    room_a = AnimeRoomFactory()
    _make_reaction(room_a, "TU", day)
    _make_reaction(room_a, "TU", day)
    fold_room_reactions(room_a.room_id, service=ANIME_STORE)

    room_b = AnimeRoomFactory()
    _make_reaction(room_b, "TU", day)
    fold_room_reactions(room_b.room_id, service=ANIME_STORE)

    assert ReactionStat.objects.get(date=_day(day), reaction_type="TU").count == 3


@pytest.mark.django_db
def test_fold_room_reactions_for_dmm_uses_the_dmm_tables():
    """DMM TV のルームの畳み込みは DmmReactionStat へ入り、dアニメストアの集計には触れない。"""
    day = timezone.now() - datetime.timedelta(days=1)
    room = DmmRoomFactory()
    for _ in range(2):
        reaction = DmmReaction.objects.create(room_id=room, reaction_type="S")
        DmmReaction.objects.filter(pk=reaction.pk).update(created_at=day)

    fold_room_reactions(room.room_id, service=DMM_TV)

    assert DmmReaction.objects.filter(room_id=room.room_id).count() == 0
    assert DmmReactionStat.objects.get(date=_day(day), reaction_type="S").count == 2
    assert not ReactionStat.objects.filter(reaction_type="S").exists()
