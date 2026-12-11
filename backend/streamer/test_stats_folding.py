"""Tests for adding a room's reaction and effect counts to the daily stats when it ends."""

import datetime

import pytest
from django.db.models import QuerySet
from django.utils import timezone

from . import repository
from .factories import (
    AnimeRoomFactory,
    DmmRoomFactory,
    pending_effects,
    pending_reactions,
    react,
    send_effect,
)
from .models import ANIME_STORE, DMM_TV, DailyReactionStat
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

    assert repository.close_room_now(room.room_id) is True

    assert pending_reactions(room) == 0
    assert ANIME_STORE.reaction_stats.get(date=yesterday, reaction_type="S").count == 2
    assert ANIME_STORE.reaction_stats.get(date=yesterday, reaction_type="F").count == 1
    assert ANIME_STORE.reaction_stats.get(date=today, reaction_type="S").count == 1


def test_reactions_of_several_rooms_accumulate():
    """同じ日 × 種別へ複数のルームから足すと count が加算される。"""
    day = timezone.localdate()
    for count in (2, 1):
        room = AnimeRoomFactory()
        for _ in range(count):
            react(room, "TU", day)
        repository.close_room_now(room.room_id)

    assert ANIME_STORE.reaction_stats.get(date=day, reaction_type="TU").count == 3


def test_reactions_of_a_dmm_room_go_to_the_dmm_stats():
    """DMM TV のルームの分は DmmReactionStat へ入り、dアニメストアの集計には触れない。"""
    day = timezone.localdate()
    room = DmmRoomFactory()
    react(room, "S", day)
    react(room, "S", day)

    repository.close_room_now(room.room_id)

    assert pending_reactions(room) == 0
    assert DMM_TV.reaction_stats.get(date=day, reaction_type="S").count == 2
    assert not ANIME_STORE.reaction_stats.exists()


def test_a_room_closed_twice_is_counted_once():
    room = AnimeRoomFactory()
    react(room, "S")
    repository.close_room_now(room.room_id)
    # 閉じた後に届いたリアクション（配信と行き違い）は、数えない。
    react(room, "S")

    assert repository.close_room_now(room.room_id) is False

    assert ANIME_STORE.reaction_stats.get(reaction_type="S").count == 1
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
            repository.close_room_now(room.room_id)

    assert not ANIME_STORE.reaction_stats.exists()
    assert pending_reactions(room) == 1

    assert repository.close_room_now(room.room_id) is True
    assert ANIME_STORE.reaction_stats.get(reaction_type="S").count == 1


def test_the_first_count_of_a_slot_survives_a_concurrent_create(monkeypatch):
    """その日 × 種別の行を別のルームの終了が先に作っても、足し損ねない。"""
    day = timezone.localdate()
    DailyReactionStat.objects.create(
        service=ANIME_STORE.key, date=day, reaction_type="S", count=4
    )
    original = QuerySet.update
    calls = []

    def update(self, **kwargs):
        calls.append(1)
        # 1 回目は「まだ行が無い」と見えたことにする。
        return 0 if len(calls) == 1 else original(self, **kwargs)

    monkeypatch.setattr(QuerySet, "update", update)

    add_reaction_counts(ANIME_STORE, {(day, "S"): 2})

    assert ANIME_STORE.reaction_stats.get(date=day, reaction_type="S").count == 6


def test_closing_a_room_adds_its_effects_per_day_and_type():
    """エフェクトもリアクションと同じく、ルームが終わると日次 × 種類の集計へ足される。"""
    room = AnimeRoomFactory()
    today = timezone.localdate()
    yesterday = today - datetime.timedelta(days=1)
    send_effect(room, "fireworks", yesterday)
    send_effect(room, "fireworks", yesterday)
    send_effect(room, "clap", today)
    react(room, "S", today)

    assert repository.close_room_now(room.room_id) is True

    assert pending_effects(room) == 0
    assert (
        ANIME_STORE.effect_stats.get(date=yesterday, effect_type="fireworks").count == 2
    )
    assert ANIME_STORE.effect_stats.get(date=today, effect_type="clap").count == 1
    # リアクションの集計とは混ざらない。
    assert ANIME_STORE.reaction_stats.get(date=today, reaction_type="S").count == 1
    assert ANIME_STORE.effect_stats.count() == 2


def test_effects_of_a_dmm_room_go_to_the_dmm_stats():
    day = timezone.localdate()
    for service_room, effect_type in (
        (DmmRoomFactory(), "party"),
        (AnimeRoomFactory(), "party"),
    ):
        send_effect(service_room, effect_type, day)
        repository.close_room_now(service_room.room_id)

    assert DMM_TV.effect_stats.get(date=day, effect_type="party").count == 1
    assert ANIME_STORE.effect_stats.get(date=day, effect_type="party").count == 1


def test_a_room_closed_twice_counts_its_effects_once():
    room = AnimeRoomFactory()
    send_effect(room, "missile")
    repository.close_room_now(room.room_id)
    # 閉じた後に届いたエフェクト（配信と行き違い）は、数えない。
    send_effect(room, "missile")

    assert repository.close_room_now(room.room_id) is False

    assert ANIME_STORE.effect_stats.get(effect_type="missile").count == 1
    assert pending_effects(room) == 0
