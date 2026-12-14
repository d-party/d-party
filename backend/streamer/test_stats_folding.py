"""Tests for adding a room's reaction and effect counts to the daily stats when it ends."""

import datetime
import logging
import threading

import pytest
from django.db import DatabaseError
from django.db.models import QuerySet
from django.utils import timezone

from . import repository
from .factories import (
    AnimeRoomFactory,
    DmmRoomFactory,
    effect_stats,
    pending_effects,
    pending_reactions,
    react,
    reaction_stats,
    send_effect,
)
from .models import ANIME_STORE, DMM_TV, DailyReactionStat, Room
from .reactions import add_reaction_counts
from .testing import in_thread, wait_until_blocked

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
    assert reaction_stats(ANIME_STORE).get(date=yesterday, reaction_type="S").count == 2
    assert reaction_stats(ANIME_STORE).get(date=yesterday, reaction_type="F").count == 1
    assert reaction_stats(ANIME_STORE).get(date=today, reaction_type="S").count == 1


def test_reactions_of_several_rooms_accumulate():
    """同じ日 × 種別へ複数のルームから足すと count が加算される。"""
    day = timezone.localdate()
    for count in (2, 1):
        room = AnimeRoomFactory()
        for _ in range(count):
            react(room, "TU", day)
        repository.close_room_now(room.room_id)

    assert reaction_stats(ANIME_STORE).get(date=day, reaction_type="TU").count == 3


def test_reactions_of_a_dmm_room_go_to_the_dmm_stats():
    """DMM TV のルームの分は DmmReactionStat へ入り、dアニメストアの集計には触れない。"""
    day = timezone.localdate()
    room = DmmRoomFactory()
    react(room, "S", day)
    react(room, "S", day)

    repository.close_room_now(room.room_id)

    assert pending_reactions(room) == 0
    assert reaction_stats(DMM_TV).get(date=day, reaction_type="S").count == 2
    assert not reaction_stats(ANIME_STORE).exists()


def test_a_room_closed_twice_is_counted_once():
    room = AnimeRoomFactory()
    react(room, "S")
    repository.close_room_now(room.room_id)
    # 閉じた後に届いたリアクション（配信と行き違い）は、数えない。
    react(room, "S")

    assert repository.close_room_now(room.room_id) is False

    assert reaction_stats(ANIME_STORE).get(reaction_type="S").count == 1
    assert pending_reactions(room) == 0


@pytest.mark.django_db(transaction=True)
class TestClosingAtOnce:
    """終了が本当に並んだとき（別々のワーカーが同じルームを同時に閉じる）。ルームの行のロックが守る。"""

    def test_a_room_closed_by_two_workers_at_once_is_counted_once(self, monkeypatch):
        """2 つのワーカーが同じルームを同時に閉じても、統計へ足すのは 1 回だけ。

        先に閉じ始めた方がルームの行をロックしているので、後の方はそれが終わるのを待ち、閉じ終えた
        ルームを見て何もしない。先の方を統計へ足す途中で止め、後の方がロックを待ち始めてから進める
        （ロックが無ければ、後の方は待たずに同じ分を足して閉じ終え、先の方も足す）。
        """
        room = AnimeRoomFactory()
        react(room, "S")
        inside, release = threading.Event(), threading.Event()
        original = repository.add_reaction_counts

        def add_after_a_pause(service, counts):
            # 先に閉じ始めた方だけを止める。
            if not inside.is_set():
                inside.set()
                release.wait(10)
            original(service, counts)

        monkeypatch.setattr(repository, "add_reaction_counts", add_after_a_pause)
        results: dict[str, object] = {}
        threads = []
        try:
            threads.append(
                in_thread(
                    lambda: repository.close_room_now(room.room_id), results, "first"
                )
            )
            assert inside.wait(10)
            threads.append(
                in_thread(
                    lambda: repository.close_room_now(room.room_id), results, "second"
                )
            )
            wait_until_blocked(threads[1])
        finally:
            release.set()
            for thread in threads:
                thread.join(10)
        assert not any(thread.is_alive() for thread in threads)

        assert results == {"first": True, "second": False}
        assert reaction_stats(ANIME_STORE).get(reaction_type="S").count == 1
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

    assert not reaction_stats(ANIME_STORE).exists()
    assert pending_reactions(room) == 1

    assert repository.close_room_now(room.room_id) is True
    assert reaction_stats(ANIME_STORE).get(reaction_type="S").count == 1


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

    assert reaction_stats(ANIME_STORE).get(date=day, reaction_type="S").count == 6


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
        effect_stats(ANIME_STORE).get(date=yesterday, effect_type="fireworks").count
        == 2
    )
    assert effect_stats(ANIME_STORE).get(date=today, effect_type="clap").count == 1
    # リアクションの集計とは混ざらない。
    assert reaction_stats(ANIME_STORE).get(date=today, reaction_type="S").count == 1
    assert effect_stats(ANIME_STORE).count() == 2


def test_effects_of_a_dmm_room_go_to_the_dmm_stats():
    day = timezone.localdate()
    for service_room, effect_type in (
        (DmmRoomFactory(), "party"),
        (AnimeRoomFactory(), "party"),
    ):
        send_effect(service_room, effect_type, day)
        repository.close_room_now(service_room.room_id)

    assert effect_stats(DMM_TV).get(date=day, effect_type="party").count == 1
    assert effect_stats(ANIME_STORE).get(date=day, effect_type="party").count == 1


def test_a_room_closed_twice_counts_its_effects_once():
    room = AnimeRoomFactory()
    send_effect(room, "missile")
    repository.close_room_now(room.room_id)
    # 閉じた後に届いたエフェクト（配信と行き違い）は、数えない。
    send_effect(room, "missile")

    assert repository.close_room_now(room.room_id) is False

    assert effect_stats(ANIME_STORE).get(effect_type="missile").count == 1
    assert pending_effects(room) == 0


def test_a_room_closes_even_if_its_effects_cannot_be_folded(monkeypatch, caplog):
    """エフェクトの集計のテーブルがまだ無い（本番の migrate の前）ときも、ルームは閉じる。

    リアクションは足し、エフェクトの数は捨てて記録する。
    """
    room = AnimeRoomFactory()
    react(room, "S")
    send_effect(room, "fireworks")

    def fail(service, counts):
        # 実際と同じく、失敗した文でトランザクションを壊す。
        effect_stats(ANIME_STORE).raw("SELECT * FROM no_such_table")[0]

    monkeypatch.setattr(repository, "add_effect_counts", fail)

    with caplog.at_level(logging.ERROR, logger="streamer.repository"):
        assert repository.close_room_now(room.room_id) is True

    assert not Room.objects.alive().filter(pk=room.pk).exists()
    assert reaction_stats(ANIME_STORE).get(reaction_type="S").count == 1
    assert pending_effects(room) == 0
    (record,) = caplog.records
    assert record.event == "effect_fold_failed"
    assert record.room_id == str(room.room_id)
    assert isinstance(record.exc_info[1], DatabaseError)
