import datetime
import logging
import re
import urllib.parse
from collections import Counter

import redis
from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.db.models import Count
from django.db.models.functions import TruncDate
from django.utils import timezone
from django.utils.cache import patch_cache_control
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from announcements import versions
from announcements.models import Announcement
from streamer import fixed_rooms
from streamer.codes import is_fixed_room_code, is_room_code
from streamer.entries import entries_by_hour, entries_per_day, entries_total
from streamer.models import (
    ANIME_STORE,
    DMM_TV,
    EffectType,
    ReactionType,
    Room,
    service_of,
)
from streamer.reactions import effect_counts_by_type, reaction_counts_by_type
from streamer.repository import count_alive_users

from .serializers import (
    AnnouncementListResultSerializer,
    AnnouncementSerializer,
    ApiMessageSerializer,
    CountResultSerializer,
    EffectTypeCountResultSerializer,
    HourlyAverageResultSerializer,
    PerDayResultSerializer,
    ReactionTypeCountResultSerializer,
    RoomSerializer,
    VersionCheckResultSerializer,
    WeekdayAverageResultSerializer,
)

logger = logging.getLogger(__name__)

# ヘルスチェックが Redis の応答を待つ上限（秒）。
HEALTH_CHECK_REDIS_TIMEOUT_SECONDS = 2

# A strict ``major.minor.patch`` triple.
_STRICT_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")

# 配信中のアナウンスをブラウザ（拡張機能の fetch）に覚えさせる秒数。管理画面での
# 追加・終了が拡張機能に届くまでの遅れの上限になる。
ANNOUNCEMENTS_MAX_AGE = 60

# OpenAPI スキーマに載せる ``?extension_version=x.y.z`` の定義。
_EXTENSION_VERSION_PARAMETER = OpenApiParameter(
    name="extension_version",
    type={
        "type": "string",
        "pattern": versions.PATTERN,
        "maxLength": versions.MAX_LENGTH,
    },
    description=(
        "拡張機能のバージョン（x.y.z。各部は 0〜65535 の整数。例: 2.15.0）。"
        "指定すると、このバージョンが配信対象（下限 ≤ バージョン ≤ 上限。"
        "下限・上限が空の側は制限なし）のものだけを返す。"
        "省略すると、バージョンでは絞り込まない（対象バージョンに関係なく、配信中のものをすべて返す）。"
        "形式が不正なら 400。"
    ),
)

# ``?days=N`` の既定と上限は 1 年。
DEFAULT_STATS_DAYS = 365
MAX_STATS_DAYS = 365

# OpenAPI スキーマ（``backend/openapi.json``）に載せる ``?days=N`` の定義。
_DAYS_PARAMETER = OpenApiParameter(
    name="days",
    type={
        "type": "integer",
        "minimum": 1,
        "maximum": MAX_STATS_DAYS,
        "default": DEFAULT_STATS_DAYS,
    },
    description="集計する日数。",
)


def _stats_schema(operation_id: str, response, *, days: bool = True):
    """統計 API の ``get`` に付けるスキーマ。``operation_id`` が TypeScript の関数名になる。"""
    responses = {200: response}
    if days:
        responses[400] = ApiMessageSerializer
    return extend_schema(
        operation_id=operation_id,
        parameters=[_DAYS_PARAMETER] if days else [],
        responses=responses,
    )


def _parse_days(request) -> int | None:
    """Parse ``?days=N`` into ``1..MAX_STATS_DAYS``; ``None`` signals an invalid request."""
    raw = request.GET.get("days")
    if raw is None:
        return DEFAULT_STATS_DAYS
    try:
        days = int(raw)
    except ValueError:
        return None
    return days if 1 <= days <= MAX_STATS_DAYS else None


def _since(days: int) -> datetime.date:
    """Inclusive start date of a ``days``-long window ending today.

    ``TruncDate`` と同じく settings の TIME_ZONE で日付を切る（``date.today()`` は使わない）。
    """
    return timezone.localdate() - datetime.timedelta(days=days - 1)


def _cached(key: str, producer):
    return cache.get_or_set(key, producer, settings.STATS_CACHE_SECONDS)


def _parse_strict_version(value: str | None) -> tuple[int, ...] | None:
    """Parse a strict ``x.y.z`` version into a comparable tuple, else ``None``."""
    if value is None or not _STRICT_VERSION_RE.match(value):
        return None
    return tuple(int(part) for part in value.split("."))


def _rooms_per_day(since: datetime.date) -> list[dict]:
    """``[{"day": date, "count": n}, ...]``。``since`` 以降の、作成日ごとのルーム数（全サービスの合算）。"""
    rows = Room.objects.filter(created_at__date__gte=since)
    return list(
        rows.annotate(day=TruncDate("created_at"))
        .values("day")
        .annotate(count=Count("created_at"))
        .order_by("day")
    )


def _resample_per_day(
    rows: list[dict], since: datetime.date | None = None
) -> list[dict]:
    """Fill gaps so every calendar day up to today has a count.

    The series starts at ``since`` when given, else at the first row.
    """
    today = timezone.localdate()
    counts = {row["day"]: row["count"] for row in rows}
    start = since or (rows[0]["day"] if rows else today)
    span = (max(today, start) - start).days
    return [
        {"day": day, "count": counts.get(day, 0)}
        for day in (start + datetime.timedelta(days=n) for n in range(span + 1))
    ]


def _hourly_average_entries(since: datetime.date) -> list[dict]:
    """``[{"hour": 0..23, "average": x}, ...]``。時間帯ごとの 1 日あたり平均入室数。

    入室の集計（``streamer.entries``。全サービスの合算）から数え、退室時刻は見ない。
    時刻は settings の TIME_ZONE で切る。分母はその時間帯が来た日数で、期間は
    ``since`` と最初の入室日の遅い方から今日まで。今日のまだ来ていない時間帯は分母に
    入れない。
    """
    counts, first = entries_by_hour(since)
    if first is None:
        return [{"hour": hour, "average": 0.0} for hour in range(24)]
    now = timezone.localtime()
    days = (now.date() - first).days + 1

    def average(hour: int) -> float:
        occurrences = days - (hour > now.hour)
        return round(counts.get(hour, 0) / occurrences, 2) if occurrences else 0.0

    return [{"hour": hour, "average": average(hour)} for hour in range(24)]


def _weekday_average_entries(since: datetime.date) -> list[dict]:
    """``[{"weekday": 0..6, "average": x}, ...]``。曜日ごとの 1 日あたり平均入室数。

    ``weekday`` は ``date.weekday()`` と同じで 0 が月曜、6 が日曜。入室の集計
    （``streamer.entries``。全サービスの合算）から数える。分母は期間内にその曜日が来た回数で、
    期間は ``since`` と最初の入室日の遅い方から今日まで（途中の今日も 1 回に数える）。
    """
    rows = entries_per_day(since)
    counts: Counter[int] = Counter()
    for row in rows:
        counts[row["day"].weekday()] += row["count"]
    occurrences: Counter[int] = Counter()
    if rows:
        first, today = rows[0]["day"], timezone.localdate()
        for n in range((today - first).days + 1):
            occurrences[(first + datetime.timedelta(days=n)).weekday()] += 1

    def average(weekday: int) -> float:
        times = occurrences[weekday]
        return round(counts[weekday] / times, 2) if times else 0.0

    return [{"weekday": weekday, "average": average(weekday)} for weekday in range(7)]


def _database_ok() -> bool:
    """Whether PostgreSQL answers a trivial query."""
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except Exception:
        logger.warning("health check: database is unavailable", exc_info=True)
        return False
    return True


def _redis_ok() -> bool:
    """Whether the Redis behind the channel layer answers PING.

    Pings Redis directly instead of going through the channel layer or the
    cache, so the short timeouts apply and a hung Redis cannot stall the probe.
    """
    client = redis.Redis(
        host=settings.REDIS_HOST,
        port=settings.REDIS_PORT,
        socket_connect_timeout=HEALTH_CHECK_REDIS_TIMEOUT_SECONDS,
        socket_timeout=HEALTH_CHECK_REDIS_TIMEOUT_SECONDS,
    )
    try:
        return bool(client.ping())
    except Exception:
        logger.warning("health check: redis is unavailable", exc_info=True)
        return False
    finally:
        client.close()


class HealthCheckAPI(APIView):
    """Readiness of the whole service: Django, PostgreSQL and Redis.

    Returns 200 when rooms can be created, 503 otherwise. The extension disables
    the "create room" button on anything but 200. The body stays empty; which
    dependency failed is only logged.

    Not for container liveness probes: those must not depend on the database.
    """

    @extend_schema(operation_id="health", responses={200: None, 503: None})
    def get(self, request, format=None) -> Response:
        if _database_ok() and _redis_ok():
            return Response(status=status.HTTP_200_OK)
        return Response(status=status.HTTP_503_SERVICE_UNAVAILABLE)


class ChromeExtensionVersionCheckAPI(APIView):
    """Check whether a Chrome extension version is compatible with the backend."""

    @extend_schema(
        operation_id="versionCheck",
        parameters=[
            OpenApiParameter(
                name="extension-version",
                type=str,
                required=True,
                description="拡張機能のバージョン（x.y.z）。",
            )
        ],
        responses={
            200: VersionCheckResultSerializer,
            400: ApiMessageSerializer,
            406: ApiMessageSerializer,
        },
    )
    def get(self, request, format=None) -> Response:
        if "extension-version" not in request.GET:
            return Response(
                {"message": "extension-versionパラメータが存在しません"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        current_version = _parse_strict_version(request.GET["extension-version"])
        required_version = _parse_strict_version(
            settings.CHROME_EXTENSION_REQUIRED_VERSION
        )
        if required_version is None:
            # サーバの設定ミス。どの拡張機能にも 406 を返し続けるが、応答は拡張機能の
            # 入力の誤りと同じなので、ここで残さないと気付けない。
            logger.error(
                "CHROME_EXTENSION_REQUIRED_VERSION is not x.y.z: %r",
                settings.CHROME_EXTENSION_REQUIRED_VERSION,
                extra={"event": "required_version_misconfigured"},
            )
        if current_version is None or required_version is None:
            return Response(
                {"message": "求めているバージョンの記法と一致しません"},
                status=status.HTTP_406_NOT_ACCEPTABLE,
            )

        return Response({"is_possible": current_version >= required_version})


class _StatsView(APIView):
    """``?days=N`` の期間で集計し、結果をキャッシュして ``{"data": ...}`` で返す。

    サブクラスは ``cache_key`` と ``produce`` を定義し、``get`` を ``_stats_schema`` 付きで
    宣言する（``operation_id`` を view ごとに変えるため）。
    """

    cache_key: str

    def produce(self, since: datetime.date):
        raise NotImplementedError

    def respond(self, request) -> Response:
        days = _parse_days(request)
        if days is None:
            return Response(
                {
                    "message": f"days パラメータは 1〜{MAX_STATS_DAYS} の整数で指定してください"
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        since = _since(days)
        data = _cached(f"stats:{self.cache_key}:{days}", lambda: self.produce(since))
        return Response({"data": data})


class ActiveUserPerDayAPI(_StatsView):
    """Daily count of users that have ever been in a room."""

    cache_key = "active-user-per-day"

    def produce(self, since):
        return _resample_per_day(entries_per_day(since), since)

    @_stats_schema("statsActiveUserPerDay", PerDayResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class ActiveRoomPerDayAPI(_StatsView):
    """Daily count of rooms created by users."""

    cache_key = "active-room-per-day"

    def produce(self, since):
        return _resample_per_day(_rooms_per_day(since), since)

    @_stats_schema("statsActiveRoomPerDay", PerDayResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class HourlyAverageUserAPI(_StatsView):
    """Average users entering a room in each hour of the day (by entry time)."""

    cache_key = "hourly-average-user"

    def produce(self, since):
        return _hourly_average_entries(since)

    @_stats_schema("statsHourlyAverageUser", HourlyAverageResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class WeekdayAverageUserAPI(_StatsView):
    """Average users entering a room on each day of the week (by entry date)."""

    cache_key = "weekday-average-user"

    def produce(self, since):
        return _weekday_average_entries(since)

    @_stats_schema("statsWeekdayAverageUser", WeekdayAverageResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class ReactionCountAPI(_StatsView):
    """Per-type reaction counts."""

    cache_key = "reaction-count"

    def produce(self, since):
        counts = reaction_counts_by_type(since)
        return [
            {"count": counts[value], "reaction_type": label}
            for value, label in ReactionType.choices
        ]

    @_stats_schema("statsReactionCount", ReactionTypeCountResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class ReactionAllCountAPI(_StatsView):
    """Total reaction count."""

    cache_key = "reaction-all-count"

    def produce(self, since):
        return {"count": reaction_counts_by_type(since).total()}

    @_stats_schema("statsReactionAllCount", CountResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class EffectCountAPI(_StatsView):
    """Per-type effect counts."""

    cache_key = "effect-count"

    def produce(self, since):
        counts = effect_counts_by_type(since)
        return [
            {"count": counts[value], "effect_type": value}
            for value in EffectType.values
        ]

    @_stats_schema("statsEffectCount", EffectTypeCountResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class UserAllCountAPI(_StatsView):
    """User count within the requested period (by creation date)."""

    cache_key = "user-all-count"

    def produce(self, since):
        return {"count": entries_total(since)}

    @_stats_schema("statsUserAllCount", CountResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class RoomAllCountAPI(_StatsView):
    """Room count within the requested period (by creation date)."""

    cache_key = "room-all-count"

    def produce(self, since):
        return {"count": Room.objects.filter(created_at__date__gte=since).count()}

    @_stats_schema("statsRoomAllCount", CountResultSerializer)
    def get(self, request, format=None) -> Response:
        return self.respond(request)


class UserAliveCountAPI(APIView):
    """Currently connected user count."""

    @_stats_schema("statsUserAliveCount", CountResultSerializer, days=False)
    def get(self, request, format=None) -> Response:
        return Response({"data": {"count": count_alive_users()}})


class RoomAliveCountAPI(APIView):
    """Currently active room count."""

    @_stats_schema("statsRoomAliveCount", CountResultSerializer, days=False)
    def get(self, request, format=None) -> Response:
        return Response({"data": {"count": Room.objects.alive().count()}})


def _anime_store_player_url(room: Room) -> str:
    query = urllib.parse.urlencode(
        {"partId": room.part_id, "party": "join", "room_id": str(room.room_id)}
    )
    return f"https://{settings.D_ANIME_STORE_DOMAIN}/animestore/sc_d_pc?{query}"


def _dmm_tv_player_url(room: Room) -> str:
    # DMM の再生ページは ``?season=..&content=..`` の両方で再生する話が決まる。
    # season が空（content だけで作られたルーム）なら付けない。
    params = {
        "content": room.meta.get("content", ""),
        "party": "join",
        "room_id": str(room.room_id),
    }
    if season := room.meta.get("season"):
        params["season"] = season
    query = urllib.parse.urlencode(params)
    return f"https://{settings.DMM_TV_DOMAIN}/vod/playback/on-demand/?{query}"


# サービスごとの、再生ページ（``party=join`` 付き）の URL の組み方。再生ページへは今までどおり
# ``room_id``（UUID）を渡す（古い版の拡張機能も、この値で入室する）。
_PLAYER_URLS = {
    ANIME_STORE.key: _anime_store_player_url,
    DMM_TV.key: _dmm_tv_player_url,
}


def room_data(room: Room, *, code: str | None = None) -> dict:
    """ルームの応答（``Room``）の中身。``code`` は共有 URL のコード（常設ルームの集まりでは常設ルームの）。"""
    return {
        "room_id": str(room.room_id),
        "code": code or room.code,
        "service": service_of(room).slug,
        "title": room.title,
        "meta": room.meta,
        "redirect_url": _PLAYER_URLS[room.service](room),
    }


def _room_response(room: Room | None, *, code: str | None = None) -> Response:
    """ルームの応答（``Room``）。無いルームと終了したルームは 404。"""
    if room is None:
        return Response(
            {"message": "ルームが見つかりません"},
            status=status.HTTP_404_NOT_FOUND,
        )
    if room.is_dead():
        return Response(
            {"message": "ルームは終了しています"},
            status=status.HTTP_404_NOT_FOUND,
        )
    return Response(room_data(room, code=code))


class RoomByCodeAPI(APIView):
    """Look a room up by the code in its share URL (`/room?code=...`).

    Called by the frontend's lobby page and by the extension on that page.
    The code of a fixed room (12 characters) gives the room of its current
    session, if one is going on.
    """

    # docstring は OpenAPI の description になるので、実装の事情はコメントに書く。
    # 一覧は返さない（コードを知っていることが入室の権利なので、コード無しでは何も引けない）。

    @extend_schema(
        operation_id="roomByCode",
        parameters=[
            OpenApiParameter(
                name="code",
                type=str,
                required=True,
                description=(
                    "ルームのコード（共有 URL の `code`）。常設ルームのコードなら、"
                    "続いている集まりのルーム（`code` は常設ルームのコード）。"
                ),
            )
        ],
        responses={
            200: RoomSerializer,
            400: ApiMessageSerializer,
            404: ApiMessageSerializer,
        },
    )
    def get(self, request, format=None) -> Response:
        code = request.GET.get("code")
        if code is None:
            return Response(
                {"message": "code パラメータが存在しません"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if is_fixed_room_code(code):
            fixed = fixed_rooms.find(code)
            live = fixed_rooms.live_session(fixed) if fixed else None
            return _room_response(live, code=code)
        # コードの形をしていない値では DB を引かない。
        room = Room.objects.filter(code=code).first() if is_room_code(code) else None
        return _room_response(room)


class RoomDetailAPI(APIView):
    """Look a room up by its id.

    Called by the frontend's lobby pages that carry the id
    (`/anime-store/lobby/<room_id>` and `/dmm-tv/lobby/<room_id>`).
    """

    @extend_schema(
        operation_id="roomById",
        responses={200: RoomSerializer, 404: ApiMessageSerializer},
    )
    def get(self, request, room_id, format=None) -> Response:
        return _room_response(Room.objects.filter(room_id=room_id).first())


class AnnouncementsActiveAPI(APIView):
    """Announcements being delivered now (``starts_at`` <= now < ``ends_at``).

    Read-only and public: the extension's popup and sidebar fetch it. Ordered by
    the newest start (regardless of the level). ``extension_version``
    narrows the collection to the announcements targeting that extension version.
    """

    # docstring は OpenAPI の description になるので、実装の事情はコメントに書く。
    # 書き込みの口は持たない（作成・編集は管理画面だけ）ので、GET 以外は 405 になる。
    # 拡張機能はポップアップやサイドバーを開くたびに叩くので、短い max-age を付ける。
    # キャッシュはクエリ文字列ごとに分かれるので、バージョンごとの応答が混ざることはない。

    @extend_schema(
        operation_id="announcementsActive",
        parameters=[_EXTENSION_VERSION_PARAMETER],
        responses={
            200: AnnouncementListResultSerializer,
            400: ApiMessageSerializer,
        },
    )
    def get(self, request, format=None) -> Response:
        rows = Announcement.objects.live()
        if "extension_version" in request.GET:
            version = request.GET["extension_version"]
            if versions.parse(version) is None:
                return Response(
                    {
                        "message": "extension_version パラメータは x.y.z の形式（例: 2.15.0）で指定してください"
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            rows = rows.for_extension_version(version)
        # 開始が同じものは後から登録したもの（id が大きい方）を先にして、並びを決める。
        rows = rows.order_by("-starts_at", "-id")
        response = Response({"data": AnnouncementSerializer(rows, many=True).data})
        patch_cache_control(response, public=True, max_age=ANNOUNCEMENTS_MAX_AGE)
        return response
