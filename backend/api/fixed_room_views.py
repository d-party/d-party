"""常設ルームの REST API（``/api/v1/fixed-rooms``）。操作の中身は ``streamer/fixed_rooms.py``。

- 読むのと「続きから」は、コードを知っていれば誰でもできる（共有 URL を知っていることが入室の条件
  なのと同じ）。
- 作る · 名前などを変える · URL を作り直す · 履歴を消す · 削除は、オーナーの鍵（``X-Owner-Key``
  ヘッダー。拡張機能が ``chrome.storage.sync`` に持つ乱数）が要る。
- 書き込みは IP ごとに回数を抑える（``client_ip`` で数える。Cloudflare の ``CF-Connecting-IP``）。
"""

import logging

from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from d_party.client_ip import client_ip
from streamer import fixed_rooms
from streamer.fixed_rooms import (
    HISTORY_LIMIT,
    MAX_FIXED_ROOMS_PER_OWNER,
    NothingToResumeError,
    TooManyFixedRoomsError,
)
from streamer.models import DEFAULT_FIXED_ROOM_ICON, FixedRoom, service_by_key
from streamer.notify import notify_room_deleted
from streamer.presence import count_members
from streamer.repository import close_room_now

from .serializers import (
    FIXED_ROOM_LOOKUP_HELP,
    ApiMessageSerializer,
    FixedRoomCreateRequestSerializer,
    FixedRoomDetailSerializer,
    FixedRoomListResultSerializer,
    FixedRoomSerializer,
    FixedRoomUpdateRequestSerializer,
    RoomSerializer,
)
from .views import room_data

logger = logging.getLogger(__name__)

OWNER_KEY_HEADER = "X-Owner-Key"

_OWNER_KEY_PARAMETER = OpenApiParameter(
    name=OWNER_KEY_HEADER,
    location=OpenApiParameter.HEADER,
    required=True,
    type=str,
    description=(
        "オーナーの鍵（拡張機能が作る 32 バイトの乱数の base64url。パディング無しの 43 文字）。"
        "サーバーは SHA-256 だけを持つ。"
    ),
)


class _WriteThrottle(SimpleRateThrottle):
    """書き込み（GET 以外）だけを、IP ごとに数える。"""

    def get_cache_key(self, request, view):
        if request.method in SAFE_METHODS:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": client_ip(request) or "unknown",
        }


class FixedRoomWriteThrottle(_WriteThrottle):
    """作る · 変える · 削除。1 人が普通に使う量（作り直しを含めても数回）より十分に多く。"""

    scope = "fixed_room_write"
    rate = "60/hour"


class FixedRoomSessionThrottle(_WriteThrottle):
    """「続きから」。ロビーで押すたびに呼ぶ（続いている集まりがあれば、それを返すだけ）。"""

    scope = "fixed_room_session"
    rate = "30/minute"


def _message(text: str, code: int) -> Response:
    return Response({"message": text}, status=code)


_NOT_FOUND = "常設ルームが見つかりません"
_ICON_ERROR = "アイコンは react-icons のキー（英数字 64 文字まで）で指定してください"


def _bookmark_data(fixed: FixedRoom) -> dict | None:
    service = fixed_rooms.bookmark_service(fixed)
    if service is None:
        return None
    return {
        "service": service.slug,
        "meta": fixed.bookmark_meta,
        "title": fixed.bookmark_title,
        "position": fixed.bookmark_position,
        "bookmarked_at": fixed.bookmarked_at,
    }


def fixed_room_data(fixed: FixedRoom, *, detail: bool = False) -> dict:
    """常設ルームの応答（``FixedRoom`` · ``detail`` なら ``FixedRoomDetail``）。"""
    live = fixed_rooms.live_session(fixed)
    if live is not None:
        state = "live"
    elif fixed.has_bookmark:
        state = "idle"
    else:
        state = "empty"
    data = {
        "code": fixed.code,
        "name": fixed.name,
        "icon": fixed.icon,
        "state": state,
        "members": count_members(live.room_id) if live else 0,
        "load_by_owner_only": fixed.load_by_owner_only,
        "bookmark": _bookmark_data(fixed),
    }
    if detail:
        history = fixed.history.order_by("-watched_at", "-id")[:HISTORY_LIMIT]
        data["history"] = [
            {
                "service": service_by_key(entry.service).slug,
                "meta": entry.meta,
                "title": entry.title,
                "watched_at": entry.watched_at,
            }
            for entry in history
        ]
        data["room"] = room_data(live, code=fixed.code) if live else None
    return data


def _owner_hash(request) -> str | None:
    return fixed_rooms.hash_owner_key(request.headers.get(OWNER_KEY_HEADER))


def _owned(request, code: str) -> FixedRoom | Response:
    """オーナーの鍵で ``code`` の常設ルームを引く。引けなければ返す応答（401 · 403 · 404）。"""
    owner_hash = _owner_hash(request)
    if owner_hash is None:
        return _message(
            f"{OWNER_KEY_HEADER} ヘッダーが無いか、形が違います",
            status.HTTP_401_UNAUTHORIZED,
        )
    fixed = fixed_rooms.find(code)
    if fixed is None:
        return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
    if not fixed_rooms.is_owner(fixed, owner_hash):
        return _message(
            "この常設ルームのオーナーではありません", status.HTTP_403_FORBIDDEN
        )
    return fixed


_OWNER_ERRORS = {
    401: ApiMessageSerializer,
    403: ApiMessageSerializer,
    404: ApiMessageSerializer,
}


class FixedRoomCollectionAPI(APIView):
    """Fixed rooms: look several up by their codes, or create one."""

    # docstring は OpenAPI の description になるので、実装の事情はコメントに書く。
    # 引くのは、拡張機能が覚えている「入ったことのある常設ルーム」の今の状態を出すため。
    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomsByCodes",
        parameters=[
            OpenApiParameter(
                name="code",
                type=str,
                many=True,
                required=True,
                description=FIXED_ROOM_LOOKUP_HELP,
            )
        ],
        responses={200: FixedRoomListResultSerializer, 400: ApiMessageSerializer},
    )
    def get(self, request, format=None) -> Response:
        codes = request.GET.getlist("code")
        if not codes:
            return _message(
                "code パラメータが存在しません", status.HTTP_400_BAD_REQUEST
            )
        found = fixed_rooms.find_many(codes)
        return Response({"data": [fixed_room_data(fixed) for fixed in found]})

    @extend_schema(
        operation_id="fixedRoomCreate",
        parameters=[_OWNER_KEY_PARAMETER],
        request=FixedRoomCreateRequestSerializer,
        responses={
            201: FixedRoomSerializer,
            400: ApiMessageSerializer,
            401: ApiMessageSerializer,
            409: ApiMessageSerializer,
        },
    )
    def post(self, request, format=None) -> Response:
        owner_hash = _owner_hash(request)
        if owner_hash is None:
            return _message(
                f"{OWNER_KEY_HEADER} ヘッダーが無いか、形が違います",
                status.HTTP_401_UNAUTHORIZED,
            )
        body = request.data if isinstance(request.data, dict) else {}
        name = fixed_rooms.clean_name(body.get("name"))
        if name is None:
            return _message(
                "名前は 1〜30 文字で、改行などは使えません",
                status.HTTP_400_BAD_REQUEST,
            )
        icon = fixed_rooms.clean_icon(body.get("icon", DEFAULT_FIXED_ROOM_ICON))
        if icon is None:
            return _message(_ICON_ERROR, status.HTTP_400_BAD_REQUEST)
        try:
            fixed = fixed_rooms.create(owner_hash, name, icon)
        except TooManyFixedRoomsError:
            return _message(
                f"常設ルームは {MAX_FIXED_ROOMS_PER_OWNER} つまで作れます",
                status.HTTP_409_CONFLICT,
            )
        return Response(fixed_room_data(fixed), status=status.HTTP_201_CREATED)


class FixedRoomOwnedAPI(APIView):
    """The fixed rooms the owner key in `X-Owner-Key` owns, oldest first."""

    @extend_schema(
        operation_id="fixedRoomsOwned",
        parameters=[_OWNER_KEY_PARAMETER],
        responses={200: FixedRoomListResultSerializer, 401: ApiMessageSerializer},
    )
    def get(self, request, format=None) -> Response:
        owner_hash = _owner_hash(request)
        if owner_hash is None:
            return _message(
                f"{OWNER_KEY_HEADER} ヘッダーが無いか、形が違います",
                status.HTTP_401_UNAUTHORIZED,
            )
        return Response(
            {"data": [fixed_room_data(f) for f in fixed_rooms.owned(owner_hash)]}
        )


class FixedRoomDetailAPI(APIView):
    """One fixed room: its state, bookmark, history and current session.

    Anyone with the code can read it (the lobby polls it while waiting). Only
    its owner can change or delete it.
    """

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomByCode",
        responses={200: FixedRoomDetailSerializer, 404: ApiMessageSerializer},
    )
    def get(self, request, code, format=None) -> Response:
        fixed = fixed_rooms.find(code)
        if fixed is None:
            return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
        return Response(fixed_room_data(fixed, detail=True))

    @extend_schema(
        operation_id="fixedRoomUpdate",
        parameters=[_OWNER_KEY_PARAMETER],
        request=FixedRoomUpdateRequestSerializer,
        responses={
            200: FixedRoomSerializer,
            400: ApiMessageSerializer,
            **_OWNER_ERRORS,
        },
    )
    def patch(self, request, code, format=None) -> Response:
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        body = request.data if isinstance(request.data, dict) else {}
        name = None
        if "name" in body:
            name = fixed_rooms.clean_name(body["name"])
            if name is None:
                return _message(
                    "名前は 1〜30 文字で、改行などは使えません",
                    status.HTTP_400_BAD_REQUEST,
                )
        icon = None
        if "icon" in body:
            icon = fixed_rooms.clean_icon(body["icon"])
            if icon is None:
                return _message(_ICON_ERROR, status.HTTP_400_BAD_REQUEST)
        flags = {key: body.get(key) for key in ("load_by_owner_only", "clear_bookmark")}
        if any(
            value is not None and not isinstance(value, bool)
            for value in flags.values()
        ):
            return _message(
                "load_by_owner_only と clear_bookmark は true か false で指定してください",
                status.HTTP_400_BAD_REQUEST,
            )
        fixed_rooms.update(
            fixed,
            name=name,
            icon=icon,
            load_by_owner_only=flags["load_by_owner_only"],
            clear_bookmark=flags["clear_bookmark"] is True,
        )
        return Response(fixed_room_data(fixed))

    @extend_schema(
        operation_id="fixedRoomDelete",
        parameters=[_OWNER_KEY_PARAMETER],
        responses={204: None, **_OWNER_ERRORS},
    )
    def delete(self, request, code, format=None) -> Response:
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        live = fixed_rooms.delete(fixed)
        if live is not None and close_room_now(live.room_id):
            logger.info(
                "room closed",
                extra={
                    "event": "room_closed",
                    "service": live.service,
                    "room_id": str(live.room_id),
                    "reason": "fixed_room_deleted",
                },
            )
            notify_room_deleted(live.room_id, service=live.service)
        return Response(status=status.HTTP_204_NO_CONTENT)


class FixedRoomSessionAPI(APIView):
    """Start a session from the bookmark ("continue watching"), or get the current one.

    The session starts paused at the bookmark's position. The first person to
    join it becomes its host. 409 when nothing has been loaded yet.
    """

    throttle_classes = [FixedRoomSessionThrottle]

    @extend_schema(
        operation_id="fixedRoomResume",
        request=None,
        responses={
            200: RoomSerializer,
            404: ApiMessageSerializer,
            409: ApiMessageSerializer,
        },
    )
    def post(self, request, code, format=None) -> Response:
        try:
            room = fixed_rooms.resume(code)
        except NothingToResumeError:
            return _message("まだ何も読み込まれていません", status.HTTP_409_CONFLICT)
        if room is None:
            return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
        return Response(room_data(room, code=code))


class FixedRoomRotateAPI(APIView):
    """Give the fixed room a new code (share URL). The old URL stops working."""

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomRotate",
        parameters=[_OWNER_KEY_PARAMETER],
        request=None,
        responses={200: FixedRoomSerializer, **_OWNER_ERRORS},
    )
    def post(self, request, code, format=None) -> Response:
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        return Response(fixed_room_data(fixed_rooms.rotate(fixed)))


class FixedRoomHistoryAPI(APIView):
    """Forget the fixed room's watch history (the bookmark stays)."""

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomClearHistory",
        parameters=[_OWNER_KEY_PARAMETER],
        responses={204: None, **_OWNER_ERRORS},
    )
    def delete(self, request, code, format=None) -> Response:
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        fixed_rooms.clear_history(fixed)
        return Response(status=status.HTTP_204_NO_CONTENT)
