import datetime
from unittest import mock

import pytest
import redis
from django.conf import settings
from django.db import OperationalError
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from api import serializers, views
from streamer.entries import record_entry
from streamer.factories import (
    AnimeRoomFactory,
    DmmRoomFactory,
    enter,
    react,
    reaction_stats,
    send_effect,
)
from streamer.models import (
    ANIME_STORE,
    DMM_TV,
    DailyEffectStat,
    DailyReactionStat,
    Room,
)


class TestHealthCheckAPI(APITestCase):
    def setUp(self) -> None:
        self.client = APIClient()
        self.endpoint = "/api/v1/health"

    @pytest.mark.django_db
    def test_health_check_ok_200(self):
        # pytest は Redis なしで走らせるので、Redis の確認だけ差し替える。
        with mock.patch("api.views._redis_ok", return_value=True):
            response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_200_OK
        assert response.content == b""

    @pytest.mark.django_db
    def test_health_check_database_down_503(self):
        with mock.patch("api.views._database_ok", return_value=False):
            response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert response.content == b""

    @pytest.mark.django_db
    def test_health_check_redis_down_503(self):
        with mock.patch("api.views._redis_ok", return_value=False):
            response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert response.content == b""

    def test_database_ok_false_when_query_fails(self):
        with mock.patch("api.views.connection.cursor", side_effect=OperationalError):
            assert views._database_ok() is False

    def test_redis_ok_false_when_ping_fails(self):
        with mock.patch(
            "api.views.redis.Redis.ping", side_effect=redis.ConnectionError
        ):
            assert views._redis_ok() is False


class TestVersionCheckAPI(APITestCase):
    def setUp(self) -> None:
        self.client = APIClient()
        self.endpoint = "/api/v1/chrome-extension/version-check"

    @pytest.mark.django_db
    def test_version_check_possible_ok_200(self):
        get_params = {"extension-version": "1000.0.0"}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_200_OK
        assert response.data["is_possible"]
        assert type(response.data["is_possible"]) == bool

    @pytest.mark.django_db
    def test_version_check_possible_edgecase_ok_200(self):
        """最小バージョンと同じなら可。"""
        get_params = {"extension-version": settings.CHROME_EXTENSION_REQUIRED_VERSION}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_200_OK
        assert response.data["is_possible"]
        assert type(response.data["is_possible"]) == bool

    @pytest.mark.django_db
    def test_version_check_impossible_ok_200(self):
        get_params = {"extension-version": "0.0.0"}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_200_OK
        assert not response.data["is_possible"]
        assert type(response.data["is_possible"]) == bool

    @pytest.mark.django_db
    def test_version_check_ng_406(self):
        get_params = {"extension-version": "string"}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_406_NOT_ACCEPTABLE
        get_params = {"extension-version": 1000}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_406_NOT_ACCEPTABLE
        get_params = {"extension-version": "1000.0.0.0.0"}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_406_NOT_ACCEPTABLE

    @pytest.mark.django_db
    def test_version_check_ng_400(self):
        response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        get_params = {"version": "1000.0.0"}
        response = self.client.get(self.endpoint, get_params)
        assert response.status_code == status.HTTP_400_BAD_REQUEST


class TestRoomDetailAPI(APITestCase):
    """``GET /api/v1/rooms/{room_id}``（id でルームを引く）。"""

    def setUp(self) -> None:
        self.client = APIClient()

    def endpoint(self, room_id) -> str:
        return f"/api/v1/rooms/{room_id}"

    @pytest.mark.django_db
    def test_anime_store_room(self):
        room = AnimeRoomFactory(part_id="654321", title="鬼滅の刃 - 第1話 - 残酷")
        response = self.client.get(self.endpoint(room.room_id))
        assert response.status_code == status.HTTP_200_OK
        # 拡張機能は転送先の URL から ``party`` と ``room_id`` を読んで参加する。
        assert response.json() == {
            "room_id": str(room.room_id),
            "code": room.code,
            "service": "anime-store",
            "title": "鬼滅の刃 - 第1話 - 残酷",
            "meta": {"part_id": "654321"},
            "redirect_url": (
                f"https://{settings.D_ANIME_STORE_DOMAIN}/animestore/sc_d_pc"
                f"?partId=654321&party=join&room_id={room.room_id}"
            ),
        }

    @pytest.mark.django_db
    def test_dmm_tv_room_splits_season_and_content(self):
        """part_id="season/content" を再生ページ URL の season/content へ分解することを確認"""
        season_id = "4wkcznqei1bwdh0axu7zyojaa"
        content_id = "5kx6qgf15fhe80w4ndxppnyb7"
        room = DmmRoomFactory(
            part_id=f"{season_id}/{content_id}", title="大賢者リドル - 第1話"
        )
        response = self.client.get(self.endpoint(room.room_id))
        assert response.status_code == status.HTTP_200_OK
        assert response.data["service"] == "dmm-tv"
        assert response.data["meta"] == {"season": season_id, "content": content_id}
        assert response.data["room_id"] == str(room.room_id)
        assert response.data["title"] == "大賢者リドル - 第1話"
        assert response.data["redirect_url"] == (
            f"https://{settings.DMM_TV_DOMAIN}/vod/playback/on-demand/"
            f"?content={content_id}&party=join&room_id={room.room_id}"
            f"&season={season_id}"
        )

    @pytest.mark.django_db
    def test_dmm_tv_room_content_only_when_no_slash(self):
        """スラッシュを含まない part_id は content のみ（season なし）として扱う"""
        content_id = "c7tzzizzvhuj53zhmpf9aa2c0"
        room = DmmRoomFactory(part_id=content_id)
        response = self.client.get(self.endpoint(room.room_id))
        assert response.status_code == status.HTTP_200_OK
        url = response.data["redirect_url"]
        assert f"content={content_id}" in url
        assert "season=" not in url

    @pytest.mark.django_db
    def test_not_found_404(self):
        """存在しないルーム ID では 404 が返ることを確認"""
        import uuid

        response = self.client.get(self.endpoint(uuid.uuid4()))
        assert response.status_code == status.HTTP_404_NOT_FOUND
        assert response.json() == {"message": "ルームが見つかりません"}

    @pytest.mark.django_db
    def test_ended_room_404(self):
        """論理削除済み（終了した）ルームでは 404 が返ることを確認"""
        room = DmmRoomFactory()
        room.delete()
        response = self.client.get(self.endpoint(room.room_id))
        assert response.status_code == status.HTTP_404_NOT_FOUND
        assert response.json() == {"message": "ルームは終了しています"}


class TestRoomByCodeAPI(APITestCase):
    """``GET /api/v1/rooms?code=...``（共有 URL のコードでルームを引く）。"""

    endpoint = "/api/v1/rooms"

    def setUp(self) -> None:
        self.client = APIClient()

    @pytest.mark.django_db
    def test_returns_the_same_room_as_its_id(self):
        room = DmmRoomFactory(part_id="season/content", title="作品")
        by_code = self.client.get(self.endpoint, {"code": room.code})
        assert by_code.status_code == status.HTTP_200_OK
        assert (
            by_code.json() == self.client.get(f"{self.endpoint}/{room.room_id}").json()
        )
        assert by_code.json()["room_id"] == str(room.room_id)

    @pytest.mark.django_db
    def test_code_is_required(self):
        AnimeRoomFactory()
        response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert response.json() == {"message": "code パラメータが存在しません"}

    @pytest.mark.django_db
    def test_unknown_code_404(self):
        AnimeRoomFactory()
        response = self.client.get(self.endpoint, {"code": "0" * 11})
        assert response.status_code == status.HTTP_404_NOT_FOUND
        assert response.json() == {"message": "ルームが見つかりません"}

    @pytest.mark.django_db
    def test_a_value_that_is_not_a_code_never_reaches_the_database(self):
        room = AnimeRoomFactory()
        # 形が違う値（別の長さ · 記号 · ルームの id · NUL）では DB を引かない。12 文字は常設ルームの
        # コードの形なので、ここには入れない（``test_fixed_rooms.py``）。
        for value in [
            "",
            "short",
            room.code + "00",
            "!" * 11,
            str(room.room_id),
            "\x00" * 11,
        ]:
            with self.assertNumQueries(0):
                response = self.client.get(self.endpoint, {"code": value})
            assert response.status_code == status.HTTP_404_NOT_FOUND, value

    @pytest.mark.django_db
    def test_code_is_case_sensitive(self):
        room = AnimeRoomFactory()
        Room.objects.filter(pk=room.pk).update(code="AbCdEfGhIjK")
        assert (
            self.client.get(self.endpoint, {"code": "AbCdEfGhIjK"}).status_code == 200
        )
        assert (
            self.client.get(self.endpoint, {"code": "abcdefghijk"}).status_code == 404
        )

    @pytest.mark.django_db
    def test_ended_room_404(self):
        room = AnimeRoomFactory()
        room.delete()
        response = self.client.get(self.endpoint, {"code": room.code})
        assert response.status_code == status.HTTP_404_NOT_FOUND
        assert response.json() == {"message": "ルームは終了しています"}


class TestStatsDaysParam(APITestCase):
    """``?days=N`` の検証（未指定→既定、範囲外→400）。"""

    def setUp(self) -> None:
        self.client = APIClient()
        self.endpoint = "/api/v1/statistics/active-user-per-day"

    @pytest.mark.django_db
    def test_missing_days_defaults_ok_200(self):
        response = self.client.get(self.endpoint)
        assert response.status_code == status.HTTP_200_OK

    @pytest.mark.django_db
    def test_days_out_of_range_400(self):
        for bad in ("0", "366", "-1", "abc", "1.5"):
            response = self.client.get(self.endpoint, {"days": bad})
            assert response.status_code == status.HTTP_400_BAD_REQUEST, bad

    @pytest.mark.django_db
    def test_days_in_range_ok_200(self):
        for ok in ("1", "30", "365"):
            response = self.client.get(self.endpoint, {"days": ok})
            assert response.status_code == status.HTTP_200_OK, ok


class TestStatsPeriodScope(APITestCase):
    """期間スコープ（累計・リアクション）が days に従うことを確認。"""

    def setUp(self) -> None:
        self.client = APIClient()

    @pytest.mark.django_db
    def test_user_all_count_respects_days(self):
        """40 日前の入室は 30 日窓では数えず 365 日窓では数える。"""
        record_entry(ANIME_STORE)
        record_entry(ANIME_STORE, timezone.now() - datetime.timedelta(days=40))
        endpoint = "/api/v1/statistics/user-all-count"

        c30 = self.client.get(endpoint, {"days": "30"}).data["data"]["count"]
        c365 = self.client.get(endpoint, {"days": "365"}).data["data"]["count"]
        assert c30 == 1  # recent だけ
        assert c365 == 2  # 40 日前の入室も入る

    @pytest.mark.django_db
    def test_reaction_counts_come_from_reactionstat_only(self):
        """リアクション集計は DailyReactionStat（畳み込み済み）だけ。続いているルームの分は数えない。"""
        today = timezone.localdate()
        DailyReactionStat.objects.create(
            service=ANIME_STORE.key, date=today, reaction_type="S", count=5
        )
        live_room = AnimeRoomFactory()  # alive
        react(live_room, "S")

        by_type = self.client.get("/api/v1/statistics/reaction-count", {"days": "30"})
        smile = next(r for r in by_type.data["data"] if r["reaction_type"] == "smile")
        assert smile["count"] == 5  # live の 1 件は、ルームが終わるまで入らない

        total = self.client.get("/api/v1/statistics/reaction-all-count", {"days": "30"})
        assert total.data["data"]["count"] == 5

    @pytest.mark.django_db
    def test_effect_counts_come_from_effectstat_only(self):
        """エフェクトの集計も DailyEffectStat（畳み込み済み）だけ。全サービスを合算し、
        続いているルームの分と期間の外の分は数えない。種類はすべて（0 件も）返す。"""
        today = timezone.localdate()
        DailyEffectStat.objects.create(
            service=ANIME_STORE.key, date=today, effect_type="fireworks", count=2
        )
        DailyEffectStat.objects.create(
            service=DMM_TV.key, date=today, effect_type="fireworks", count=3
        )
        DailyEffectStat.objects.create(
            service=ANIME_STORE.key,
            date=today - datetime.timedelta(days=40),
            effect_type="clap",
            count=7,
        )
        send_effect(AnimeRoomFactory(), "fireworks")  # alive

        by_type = self.client.get("/api/v1/statistics/effect-count", {"days": "30"})
        counts = {r["effect_type"]: r["count"] for r in by_type.data["data"]}
        assert counts == {
            "fireworks": 5,
            "clap": 0,
            "party": 0,
            "cracker": 0,
            "missile": 0,
        }

        longer = self.client.get("/api/v1/statistics/effect-count", {"days": "365"})
        clap = next(r for r in longer.data["data"] if r["effect_type"] == "clap")
        assert clap["count"] == 7  # 40 日前の分は 365 日なら入る

    @pytest.mark.django_db
    def test_reaction_counts_include_dmm_sources(self):
        """リアクション集計は DMM TV の分も合算する。続いているルームの分は数えない。"""
        today = timezone.now().date()
        # dアニメ: 畳み込み 2（alive の 1 件は数えない）
        DailyReactionStat.objects.create(
            service=ANIME_STORE.key, date=today, reaction_type="S", count=2
        )
        anime_room = AnimeRoomFactory()
        react(anime_room, "S")
        # DMM: 畳み込み 3（alive の 1 件は数えない）
        DailyReactionStat.objects.create(
            service=DMM_TV.key, date=today, reaction_type="S", count=3
        )
        dmm_room = DmmRoomFactory()
        react(dmm_room, "S")

        by_type = self.client.get("/api/v1/statistics/reaction-count", {"days": "30"})
        smile = next(r for r in by_type.data["data"] if r["reaction_type"] == "smile")
        assert smile["count"] == 5  # 2 anime + 3 dmm

        total = self.client.get("/api/v1/statistics/reaction-all-count", {"days": "30"})
        assert total.data["data"]["count"] == 5


class TestStatsCache(APITestCase):
    """キャッシュヒット時に DB の変化が TTL 内では反映されないこと。"""

    def setUp(self) -> None:
        self.client = APIClient()
        self.endpoint = "/api/v1/statistics/reaction-all-count"

    @pytest.mark.django_db
    def test_response_is_cached(self):
        today = timezone.localdate()
        DailyReactionStat.objects.create(
            service=ANIME_STORE.key, date=today, reaction_type="S", count=3
        )

        first = self.client.get(self.endpoint, {"days": "30"})
        assert first.data["data"]["count"] == 3

        reaction_stats(ANIME_STORE).filter(date=today, reaction_type="S").update(
            count=99
        )
        second = self.client.get(self.endpoint, {"days": "30"})
        assert second.data["data"]["count"] == 3  # キャッシュヒット


class TestResponsesMatchSchema(APITestCase):
    """実際のレスポンスが ``serializers.py`` の宣言（= OpenAPI スキーマ）と一致すること。

    view は serializer を通さずに dict を返すので、宣言だけがずれても気付けない。
    """

    def assert_matches(self, url: str, serializer_class) -> None:
        response = self.client.get(url)
        assert response.status_code == status.HTTP_200_OK, url
        body = response.json()
        serializer = serializer_class(data=body)
        assert serializer.is_valid(), (url, serializer.errors)
        # 宣言に無いキーを返していないこと（必須キーの欠落は is_valid が見る）。
        assert set(body) <= set(serializer.fields), url

    @pytest.mark.django_db
    def test_responses_match_schema(self):
        room = AnimeRoomFactory(part_id="654321", title="title")
        enter(room)
        stats = "/api/v1/statistics"
        cases = [
            (
                "/api/v1/chrome-extension/version-check?extension-version=1.0.0",
                serializers.VersionCheckResultSerializer,
            ),
            (f"/api/v1/rooms/{room.room_id}", serializers.RoomSerializer),
            (f"/api/v1/rooms?code={room.code}", serializers.RoomSerializer),
            (f"{stats}/active-user-per-day", serializers.PerDayResultSerializer),
            (f"{stats}/active-room-per-day", serializers.PerDayResultSerializer),
            (
                f"{stats}/reaction-count",
                serializers.ReactionTypeCountResultSerializer,
            ),
            (f"{stats}/reaction-all-count", serializers.CountResultSerializer),
            (f"{stats}/room-all-count", serializers.CountResultSerializer),
            (f"{stats}/user-all-count", serializers.CountResultSerializer),
            (f"{stats}/room-alive-count", serializers.CountResultSerializer),
            (f"{stats}/user-alive-count", serializers.CountResultSerializer),
        ]
        for url, serializer_class in cases:
            self.assert_matches(url, serializer_class)

    @pytest.mark.django_db
    def test_error_responses_match_schema(self):
        for url in [
            "/api/v1/chrome-extension/version-check",
            "/api/v1/statistics/user-all-count?days=0",
            "/api/v1/rooms/00000000-0000-0000-0000-000000000000",
            "/api/v1/rooms",
            "/api/v1/rooms?code=00000000000",
        ]:
            body = self.client.get(url).json()
            assert serializers.ApiMessageSerializer(data=body).is_valid(), url
