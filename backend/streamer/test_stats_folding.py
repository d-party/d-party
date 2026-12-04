"""Tests for adding a room's reaction counts to ``ReactionStat`` when it ends."""

import datetime

import pytest
from django.db.models import QuerySet
from django.utils import timezone

from . import repository
from .factories import AnimeRoomFactory, DmmRoomFactory, pending_reactions, react
from .models import ANIME_STORE, DMM_TV, DmmReactionStat, ReactionStat
from .reactions import add_reaction_counts

pytestmark = pytest.mark.django_db


def test_closing_a_room_adds_its_reactions_per_day_and_type():
    """ルームが終わると、日次 × 種別の集計へ足され、Redis で数えていた分は消える。"""
    room = AnimeRoomFactory()
    today = timezone.localdate()
    yesterday = today - datetime.timedelta(days=1)
    react(room, "S", yesterday)
    react(room, "S", yesterday)
    react(room, "F", yesterday)
    react(room, "S", today)

    assert repository.close_room_now(ANIME_STORE, room.room_id) is True

    assert pending_reactions(room) == 0
    assert ReactionStat.objects.get(date=yesterday, reaction_type="S").count == 2
    assert ReactionStat.objects.get(date=yesterday, reaction_type="F").count == 1
    assert ReactionStat.objects.get(date=today, reaction_type="S").count == 1


def test_reactions_of_several_rooms_accumulate():
    """同じ日 × 種別へ複数のルームから足すと count が加算される。"""
    day = timezone.localdate()
    for count in (2, 1):
        room = AnimeRoomFactory()
        for _ in range(count):
            react(room, "TU", day)
        repository.close_room_now(ANIME_STORE, room.room_id)

    assert ReactionStat.objects.get(date=day, reaction_type="TU").count == 3


def test_reactions_of_a_dmm_room_go_to_the_dmm_stats():
    """DMM TV のルームの分は DmmReactionStat へ入り、dアニメストアの集計には触れない。"""
    day = timezone.localdate()
    room = DmmRoomFactory()
    react(room, "S", day)
    react(room, "S", day)

    repository.close_room_now(DMM_TV, room.room_id)

    assert pending_reactions(room) == 0
    assert DmmReactionStat.objects.get(date=day, reaction_type="S").count == 2
    assert not ReactionStat.objects.exists()


def test_a_room_closed_twice_is_counted_once():
    room = AnimeRoomFactory()
    react(room, "S")
    repository.close_room_now(ANIME_STORE, room.room_id)
    # 閉じた後に届いたリアクション（配信と行き違い）は、数えない。
    react(room, "S")

    assert repository.close_room_now(ANIME_STORE, room.room_id) is False

    assert ReactionStat.objects.get(reaction_type="S").count == 1
    assert pending_reactions(room) == 0


def test_a_failed_close_keeps_the_counts_for_the_next_try(monkeypatch):
    """途中で落ちたら統計への加算ごと巻き戻り、数えていた分は Redis に残る。"""
    room = AnimeRoomFactory()
    react(room, "S")

    def add_then_fail(service, counts):
        # 統計へ足した後、ルームを閉じる前に落ちる。
        add_reaction_counts(service, counts)
        raise RuntimeError("boom")

    with monkeypatch.context() as patch:
        patch.setattr(repository, "add_reaction_counts", add_then_fail)
        with pytest.raises(RuntimeError):
            repository.close_room_now(ANIME_STORE, room.room_id)

    assert not ReactionStat.objects.exists()
    assert pending_reactions(room) == 1

    assert repository.close_room_now(ANIME_STORE, room.room_id) is True
    assert ReactionStat.objects.get(reaction_type="S").count == 1


def test_the_first_count_of_a_slot_survives_a_concurrent_create(monkeypatch):
    """その日 × 種別の行を別のルームの終了が先に作っても、足し損ねない。"""
    day = timezone.localdate()
    ReactionStat.objects.create(date=day, reaction_type="S", count=4)
    original = QuerySet.update
    calls = []

    def update(self, **kwargs):
        calls.append(1)
        # 1 回目は「まだ行が無い」と見えたことにする。
        return 0 if len(calls) == 1 else original(self, **kwargs)

    monkeypatch.setattr(QuerySet, "update", update)

    add_reaction_counts(ANIME_STORE, {(day, "S"): 2})

    assert ReactionStat.objects.get(date=day, reaction_type="S").count == 6
