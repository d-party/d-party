"""``tests.py`` が触れていない API の分岐（400 / 404 / 日次の穴埋め）のテスト。"""

import datetime
import logging

import pytest
from django.utils import timezone

from api.views import _resample_per_day
from streamer.entries import record_entry
from streamer.factories import AnimeRoomFactory, enter
from streamer.models import ANIME_STORE, Room

pytestmark = pytest.mark.django_db

STATS = "/api/v1/statistics/"
DAYS_ENDPOINTS = [
    "active-user-per-day",
    "active-room-per-day",
    "hourly-average-user",
    "weekday-average-user",
    "reaction-count",
    "reaction-all-count",
    "effect-count",
    "room-all-count",
    "user-all-count",
]


def _backdate(model, instance, days: int) -> None:
    # auto_now_add は create 時に渡した値を無視する。
    model.objects.filter(pk=instance.pk).update(
        created_at=timezone.now() - datetime.timedelta(days=days)
    )


@pytest.mark.parametrize("endpoint", DAYS_ENDPOINTS)
@pytest.mark.parametrize("days", ["0", "366", "abc"])
def test_every_stats_endpoint_rejects_bad_days(client, endpoint, days):
    response = client.get(STATS + endpoint, {"days": days})

    assert response.status_code == 400
    assert response.json() == {
        "message": "days パラメータは 1〜365 の整数で指定してください"
    }


@pytest.mark.parametrize("endpoint", ["room-alive-count", "user-alive-count"])
def test_alive_counts_ignore_closed_rows(client, endpoint):
    room = AnimeRoomFactory()
    enter(room)
    closed = AnimeRoomFactory()
    # 閉じ損ねて在室情報だけ残ったルームの在室者は数えない。
    enter(closed)
    closed.delete()

    response = client.get(STATS + endpoint)

    assert response.json() == {"data": {"count": 1}}


def test_room_all_count_respects_days(client):
    AnimeRoomFactory()
    _backdate(Room, AnimeRoomFactory(), days=10)

    assert client.get(STATS + "room-all-count", {"days": 7}).json() == {
        "data": {"count": 1}
    }
    assert client.get(STATS + "room-all-count", {"days": 30}).json() == {
        "data": {"count": 2}
    }


def test_per_day_series_covers_every_day_of_the_window(client):
    today = timezone.localdate()
    AnimeRoomFactory()
    AnimeRoomFactory()
    _backdate(Room, AnimeRoomFactory(), days=2)

    data = client.get(STATS + "active-room-per-day", {"days": 4}).json()["data"]

    assert data == [
        {"day": str(today - datetime.timedelta(days=3)), "count": 0},
        {"day": str(today - datetime.timedelta(days=2)), "count": 1},
        {"day": str(today - datetime.timedelta(days=1)), "count": 0},
        {"day": str(today), "count": 2},
    ]


class TestHourlyAverageUser:
    """入室時刻だけで時間帯ごとの 1 日あたり平均を出す。"""

    @pytest.fixture
    def now(self, monkeypatch):
        # 「今」を TIME_ZONE の 14:30 に固定する（localtime / localdate も now() から作られる）。
        fixed = datetime.datetime(
            2026, 11, 27, 14, 30, tzinfo=timezone.get_current_timezone()
        )
        monkeypatch.setattr(timezone, "now", lambda: fixed)
        return fixed

    @staticmethod
    def _enter_at(now, days_ago: int, hour: int, minute: int = 0) -> None:
        entered = now.replace(hour=hour, minute=minute) - datetime.timedelta(
            days=days_ago
        )
        record_entry(ANIME_STORE, entered)

    def test_counts_entries_per_hour_over_the_days_each_hour_occurred(
        self, client, now
    ):
        for days_ago, hour, minute in [
            (2, 10, 15),
            (2, 10, 45),
            (1, 10, 5),
            (1, 23, 30),
            (0, 9, 0),
            (0, 14, 10),
        ]:
            self._enter_at(now, days_ago, hour, minute)

        data = client.get(STATS + "hourly-average-user", {"days": 7}).json()["data"]
        averages = {row["hour"]: row["average"] for row in data}

        # 最初の入室が 2 日前なので 3 日間。15 時以降は今日がまだ来ていないので 2 日間。
        assert [row["hour"] for row in data] == list(range(24))
        assert averages[10] == 1.0
        assert averages[9] == 0.33
        assert averages[14] == 0.33
        assert averages[23] == 0.5
        assert averages[0] == 0.0

    def test_days_limits_the_window_and_its_length(self, client, now):
        self._enter_at(now, 9, 20)
        self._enter_at(now, 0, 8)

        week = client.get(STATS + "hourly-average-user", {"days": 7}).json()["data"]
        month = client.get(STATS + "hourly-average-user", {"days": 30}).json()["data"]

        # 7 日だと今日だけ（1 日）、30 日だと 9 日前から（20 時台は今日を除く 9 日）。
        assert (week[8]["average"], week[20]["average"]) == (1.0, 0.0)
        assert (month[8]["average"], month[20]["average"]) == (0.1, 0.11)

    def test_empty_database_returns_zero_for_every_hour(self, client, now):
        data = client.get(STATS + "hourly-average-user").json()["data"]

        assert data == [{"hour": hour, "average": 0.0} for hour in range(24)]


class TestWeekdayAverageUser:
    """入室した日の曜日ごとに、1 日あたりの平均を出す。"""

    @pytest.fixture
    def now(self, monkeypatch):
        # 「今」を TIME_ZONE の 2026-11-27（金曜）14:30 に固定する。
        fixed = datetime.datetime(
            2026, 11, 27, 14, 30, tzinfo=timezone.get_current_timezone()
        )
        monkeypatch.setattr(timezone, "now", lambda: fixed)
        return fixed

    @staticmethod
    def _enter(now, days_ago: int, times: int = 1) -> None:
        for _ in range(times):
            record_entry(ANIME_STORE, now - datetime.timedelta(days=days_ago))

    def test_averages_entries_over_the_times_each_weekday_occurred(self, client, now):
        self._enter(now, 9, times=3)  # 11/18（水）
        self._enter(now, 7, times=2)  # 11/20（金）
        self._enter(now, 2)  # 11/25（水）
        self._enter(now, 0)  # 11/27（金。今日）

        data = client.get(STATS + "weekday-average-user", {"days": 30}).json()["data"]
        averages = {row["weekday"]: row["average"] for row in data}

        # 期間は最初の入室の 11/18（水）から今日まで。水 · 木 · 金は 2 回、ほかは 1 回来ている。
        assert [row["weekday"] for row in data] == list(range(7))
        assert averages[2] == 2.0
        assert averages[4] == 1.5
        assert averages[3] == 0.0
        assert averages[0] == 0.0

    def test_days_limits_the_window_and_its_length(self, client, now):
        self._enter(now, 9, times=3)  # 11/18（水）
        self._enter(now, 2)  # 11/25（水）

        week = client.get(STATS + "weekday-average-user", {"days": 7}).json()["data"]
        month = client.get(STATS + "weekday-average-user", {"days": 30}).json()["data"]

        assert week[2]["average"] == 1.0
        assert month[2]["average"] == 2.0

    def test_empty_database_returns_zero_for_every_weekday(self, client, now):
        data = client.get(STATS + "weekday-average-user").json()["data"]

        assert data == [{"weekday": weekday, "average": 0.0} for weekday in range(7)]


@pytest.mark.parametrize(
    ("version", "is_possible"),
    [("1.10.0", True), ("1.9.0", True), ("2.0.0", True), ("1.8.99", False)],
)
def test_version_check_compares_numerically(client, settings, version, is_possible):
    """文字列として比べると ``1.10.0`` < ``1.9.0`` になる。"""
    settings.CHROME_EXTENSION_REQUIRED_VERSION = "1.9.0"

    response = client.get(
        "/api/v1/chrome-extension/version-check", {"extension-version": version}
    )

    assert response.json() == {"is_possible": is_possible}


@pytest.mark.parametrize("required", [None, "", "1.9", "v1.9.0"])
def test_version_check_logs_a_misconfigured_required_version(
    client, settings, caplog, required
):
    """``CHROME_EXTENSION_REQUIRED_VERSION`` が x.y.z でなければ、全員に 406 を返し続ける。"""
    settings.CHROME_EXTENSION_REQUIRED_VERSION = required

    response = client.get(
        "/api/v1/chrome-extension/version-check", {"extension-version": "1.9.0"}
    )

    assert response.status_code == 406
    (record,) = [
        r
        for r in caplog.records
        if getattr(r, "event", None) == "required_version_misconfigured"
    ]
    assert record.name == "api.views"
    assert record.levelno == logging.ERROR
    assert repr(required) in record.getMessage()


def test_version_check_does_not_blame_the_server_for_a_bad_client_version(
    client, settings, caplog
):
    settings.CHROME_EXTENSION_REQUIRED_VERSION = "1.9.0"

    response = client.get(
        "/api/v1/chrome-extension/version-check", {"extension-version": "nope"}
    )

    assert response.status_code == 406
    assert not any(
        getattr(r, "event", None) == "required_version_misconfigured"
        for r in caplog.records
    )


class TestVersionCheckInput:
    """拡張機能のバージョンは Chrome の manifest と同じ形（``x.y.z``。各部は 0〜65535 の ASCII の数字で、0 以外は
    0 で始めない）だけを読み、ほかは 406 で断る（どれも 500 にしない）。"""

    URL = "/api/v1/chrome-extension/version-check"

    @pytest.mark.parametrize(
        "version",
        [
            "1" * 5000 + ".0.0",
            "\u0661\u0661.0.0",
            "1.0.0\n",
            "01.0.0",
            "65536.0.0",
            "1.0",
            "1.0.0.0",
            "",
        ],
        ids=[
            "too_many_digits",
            "arabic_indic_digits",
            "trailing_newline",
            "leading_zero",
            "over_65535",
            "two_parts",
            "four_parts",
            "empty",
        ],
    )
    def test_refused(self, client, settings, caplog, version):
        """4300 桁を超える数字（``int()`` の上限）でも ValueError にせず、ASCII でない数字も数として読まない。

        サーバの設定ミスとしては記録しない（``required_version_misconfigured`` は出ない）。
        """
        settings.CHROME_EXTENSION_REQUIRED_VERSION = "1.0.0"

        response = client.get(self.URL, {"extension-version": version})

        assert response.status_code == 406
        assert response.json() == {
            "message": "求めているバージョンの記法と一致しません"
        }
        assert not any(
            getattr(r, "event", None) == "required_version_misconfigured"
            for r in caplog.records
        )

    def test_the_largest_version_is_read(self, client, settings):
        """各部の上限（65535）までは読む。"""
        settings.CHROME_EXTENSION_REQUIRED_VERSION = "1.0.0"

        response = client.get(self.URL, {"extension-version": "65535.65535.65535"})

        assert response.json() == {"is_possible": True}

    def test_a_required_version_with_too_many_digits_is_a_misconfiguration(
        self, client, settings, caplog
    ):
        """設定の値が読めなくても 500 にせず、設定ミスとして記録して 406 を返す。"""
        settings.CHROME_EXTENSION_REQUIRED_VERSION = "9" * 5000 + ".0.0"

        response = client.get(self.URL, {"extension-version": "1.0.0"})

        assert response.status_code == 406
        assert [
            r
            for r in caplog.records
            if getattr(r, "event", None) == "required_version_misconfigured"
        ]


def test_room_rejects_malformed_room_id(client):
    assert client.get("/api/v1/rooms/not-a-uuid").status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/anime-store/lobby/00000000-0000-0000-0000-000000000000",
        "/api/v1/dmm-tv/lobby/00000000-0000-0000-0000-000000000000",
        "/api/v1/statistics/anime-store/active-user-per-day",
    ],
)
def test_paths_per_service_are_gone(client, path):
    """サービス名の入ったパスは無くした（呼ぶのは一緒にデプロイする frontend だけ）。"""
    assert client.get(path).status_code == 404


class TestResamplePerDay:
    def test_since_today_without_rows_returns_today_only(self):
        today = timezone.localdate()

        assert _resample_per_day([], today) == [{"day": today, "count": 0}]

    def test_since_in_the_future_returns_that_day_only(self):
        tomorrow = timezone.localdate() + datetime.timedelta(days=1)

        assert _resample_per_day([], tomorrow) == [{"day": tomorrow, "count": 0}]


def test_browser_request_gets_json_not_the_browsable_api(client):
    # ブラウザの Accept（text/html 優先）でも、DRF の Browsable API は返さない。
    response = client.get(
        STATS + "room-alive-count",
        HTTP_ACCEPT="text/html,application/xhtml+xml,*/*;q=0.8",
    )

    assert response.status_code == 200
    assert response["Content-Type"] == "application/json"


def test_format_suffix_cannot_select_the_browsable_api(client):
    assert client.get(STATS + "room-alive-count?format=api").status_code == 404
