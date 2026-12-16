"""管理画面トップ（``dashboard.py``）のテスト。"""

import datetime
import tomllib

import pytest
from django.contrib.auth.models import User
from django.db import DatabaseError
from django.urls import reverse
from django.utils import timezone

from d_party.dashboard import (
    _effect_breakdown,
    _reaction_breakdown,
    dashboard_callback,
    environment_callback,
)
from streamer import fixed_rooms
from streamer.factories import (
    AnimeRoomFactory,
    DmmRoomFactory,
    enter,
    leave_room,
    react,
)
from streamer.fixed_rooms import Episode
from streamer.models import (
    ANIME_STORE,
    DMM_TV,
    DailyEffectStat,
    DailyReactionStat,
    FixedRoom,
    Room,
)


@pytest.mark.parametrize(
    ("debug", "badge"),
    [
        (True, ["Development · v1.2.3", "warning"]),
        (False, ["Production · v1.2.3", "danger"]),
    ],
)
def test_environment_badge(settings, debug, badge):
    settings.DEBUG = debug
    settings.APP_VERSION = "1.2.3"

    assert environment_callback(None) == badge


@pytest.mark.django_db
def test_reaction_breakdown_is_empty_without_reactions():
    breakdown, total = _reaction_breakdown()

    assert total == 0
    assert {row["label"] for row in breakdown} == {
        "cry",
        "middle_finger",
        "smile",
        "thumbs_up",
        "favorite",
    }
    assert all(row["count"] == 0 and row["percent"] == 0 for row in breakdown)


@pytest.mark.django_db
def test_reaction_breakdown_counts_folded_reactions_only():
    today = timezone.localdate()
    DailyReactionStat.objects.create(
        service=ANIME_STORE.key, date=today, reaction_type="S", count=5
    )
    DailyReactionStat.objects.create(
        service=ANIME_STORE.key,
        date=today - datetime.timedelta(days=1),
        reaction_type="S",
        count=1,
    )
    DailyReactionStat.objects.create(
        service=ANIME_STORE.key, date=today, reaction_type="C", count=1
    )
    # 畳み込んでいない生データは、ルームが続いていても数えない（統計 API と同じ条件）。
    live_room = AnimeRoomFactory()
    react(live_room, "S")
    react(live_room, "TU")

    breakdown, total = _reaction_breakdown()

    assert total == 7
    assert breakdown[0] == {"label": "smile", "count": 6, "percent": 86}
    counts = {row["label"]: row["count"] for row in breakdown}
    assert counts == {
        "smile": 6,
        "cry": 1,
        "thumbs_up": 0,
        "favorite": 0,
        "middle_finger": 0,
    }
    assert [row["count"] for row in breakdown] == sorted(counts.values(), reverse=True)


@pytest.mark.django_db
class TestEffectBreakdown:
    """トップの「エフェクト（累計）」は、終わったルームの分を全サービス · 全期間で種類ごとに数える。"""

    def test_counts_every_service_and_day_in_order_of_count(self):
        """サービスと日付をまたいで種類ごとに足し、多い順に並べる。数えていない種類も 0 件で出す。"""
        today = timezone.localdate()
        DailyEffectStat.objects.create(
            service=ANIME_STORE.key, date=today, effect_type="clap", count=3
        )
        DailyEffectStat.objects.create(
            service=DMM_TV.key,
            date=today - datetime.timedelta(days=400),
            effect_type="clap",
            count=2,
        )
        DailyEffectStat.objects.create(
            service=DMM_TV.key, date=today, effect_type="missile", count=5
        )

        breakdown, total = _effect_breakdown()

        assert total == 10
        assert breakdown[:2] == [
            {"label": "clap", "count": 5, "percent": 50},
            {"label": "missile", "count": 5, "percent": 50},
        ]
        assert {row["label"]: row["count"] for row in breakdown[2:]} == {
            "fireworks": 0,
            "party": 0,
            "cracker": 0,
        }

    def test_types_outside_the_list_are_left_out_of_the_total(self):
        """一覧（``EffectType``）に無い種類の過去の分は、行も作らず合計にも入れない（割合を 100% にする）。"""
        today = timezone.localdate()
        DailyEffectStat.objects.create(
            service=ANIME_STORE.key, date=today, effect_type="clap", count=1
        )
        DailyEffectStat.objects.create(
            service=ANIME_STORE.key, date=today, effect_type="confetti", count=9
        )

        breakdown, total = _effect_breakdown()

        assert total == 1
        assert breakdown[0] == {"label": "clap", "count": 1, "percent": 100}
        assert "confetti" not in {row["label"] for row in breakdown}


@pytest.mark.django_db
def test_dashboard_cards_count_alive_rooms_and_users():
    room = AnimeRoomFactory()
    enter(room)
    left = enter(room)
    leave_room(room.room_id, left.user_id)
    AnimeRoomFactory().delete()
    yesterday = AnimeRoomFactory()
    Room.objects.filter(pk=yesterday.pk).update(
        created_at=timezone.now() - datetime.timedelta(days=1)
    )
    DailyReactionStat.objects.create(
        service=ANIME_STORE.key,
        date=timezone.localdate(),
        reaction_type="S",
        count=1234,
    )

    context = dashboard_callback(None, {"existing": 1})

    assert context["existing"] == 1
    values = {card["title"]: card["value"] for card in context["dp_cards"]}
    assert values == {
        "アクティブなルーム": 2,
        "接続中ユーザー": 1,
        # 論理削除済みを含み、昨日のルームは含まない。
        "本日作成ルーム": 2,
        "累計リアクション": "1,234",
    }
    reactions, effects = context["dp_breakdowns"]
    assert reactions["title"] == "リアクション（累計）"
    assert reactions["rows"][0]["label"] == "smile"
    assert effects["title"] == "エフェクト（累計）"
    assert {row["label"] for row in effects["rows"]} == {
        "fireworks",
        "clap",
        "party",
        "cracker",
        "missile",
    }


@pytest.mark.django_db
def test_dashboard_cards_count_every_service_with_a_breakdown():
    enter(AnimeRoomFactory())
    dmm_room = DmmRoomFactory()
    enter(dmm_room)
    enter(dmm_room)
    left = enter(dmm_room)
    leave_room(dmm_room.room_id, left.user_id)
    DmmRoomFactory().delete()

    context = dashboard_callback(None, {})

    cards = {card["title"]: card for card in context["dp_cards"]}
    assert cards["アクティブなルーム"]["value"] == 2
    assert cards["アクティブなルーム"]["description"] == (
        "現在 alive な視聴ルーム（dアニメストア 1 · DMM TV 1 · うち常設ルーム 0）"
    )
    assert cards["接続中ユーザー"]["value"] == 3
    assert cards["接続中ユーザー"]["description"] == (
        "続いているルームの在室者（dアニメストア 1 · DMM TV 2）"
    )
    assert cards["本日作成ルーム"]["value"] == 3
    assert cards["本日作成ルーム"]["description"] == (
        "論理削除済みを含む本日の作成数（dアニメストア 1 · DMM TV 2）"
    )


@pytest.mark.django_db
def test_dashboard_counts_the_sessions_of_fixed_rooms():
    owner = fixed_rooms.hash_owner_key("k" * 43)
    assert owner is not None
    live = fixed_rooms.create(owner, "金曜アニメ会")
    fixed_rooms.load(live.code, "", Episode(ANIME_STORE, {"part_id": "1"}, "", 0))
    closed = fixed_rooms.create(owner, "家族用")
    _, room, _ = fixed_rooms.load(
        closed.code, "", Episode(ANIME_STORE, {"part_id": "2"}, "", 0)
    )
    room.delete()
    AnimeRoomFactory()

    context = dashboard_callback(None, {})

    (card,) = [c for c in context["dp_cards"] if c["title"] == "アクティブなルーム"]
    assert card["value"] == 2
    assert card["description"] == (
        "現在 alive な視聴ルーム（dアニメストア 2 · DMM TV 0 · うち常設ルーム 1）"
    )


@pytest.mark.django_db
def test_dashboard_opens_before_the_fixed_room_table_exists(monkeypatch):
    def missing(*args, **kwargs):
        raise DatabaseError("relation does not exist")

    monkeypatch.setattr(FixedRoom.objects, "filter", missing)
    AnimeRoomFactory()

    context = dashboard_callback(None, {})

    (card,) = [c for c in context["dp_cards"] if c["title"] == "アクティブなルーム"]
    assert (
        card["description"] == "現在 alive な視聴ルーム（dアニメストア 1 · DMM TV 0）"
    )


@pytest.mark.django_db
def test_admin_index_renders_the_dashboard(client):
    client.force_login(User.objects.create_superuser(username="root"))
    AnimeRoomFactory()

    response = client.get(reverse("admin:index"))

    assert response.status_code == 200
    content = response.content.decode()
    assert "アクティブなルーム" in content
    assert "累計リアクション" in content
    assert "リアクション（累計）" in content
    assert "エフェクト（累計）" in content
    assert "fireworks" in content
    assert reverse("admin:streamer_fixedroom_changelist") in content


def test_app_version_matches_pyproject(settings):
    with (settings.BASE_DIR / "pyproject.toml").open("rb") as f:
        version = tomllib.load(f)["project"]["version"]

    assert version == settings.APP_VERSION
