"""常設ルームの REST API（``/api/v1/fixed-rooms``）。操作の中身は ``streamer/fixed_rooms.py``。

リソースと、その下のリソース（パスは名詞だけにし、操作は HTTP のメソッドで表す）::

    GET    /fixed-rooms?code=..        コードで引く（いくつでも）
    GET    /fixed-rooms                鍵のオーナーの常設ルーム
    POST   /fixed-rooms                作る（201 · Location）
    GET    /fixed-rooms/{code}         状態 · しおり · 履歴の最初のページ · 続いている集まり
    PATCH  /fixed-rooms/{code}         名前 · アイコン · 読み込める人
    DELETE /fixed-rooms/{code}         削除
    POST   /fixed-rooms/{code}/codes   新しいコード（共有 URL）を発行する。前のコードは使えなくなる
    DELETE /fixed-rooms/{code}/bookmark  しおりを外す
    GET    /fixed-rooms/{code}/history   履歴（新しい順に 100 件ずつ。``cursor`` で続き）
    DELETE /fixed-rooms/{code}/history   履歴を消す
    POST   /fixed-rooms/{code}/session   しおりから集まりを始める（201）。続いていればそれ（200）

- 読むのと「続きから」は、コードを知っていれば誰でもできる（共有 URL を知っていることが入室の条件
  なのと同じ）。
- 作る · 変える · コードの発行 · しおりと履歴の消去 · 削除と、自分の常設ルームの一覧は、オーナーの鍵
  （``X-Owner-Key`` ヘッダー。拡張機能が ``chrome.storage.sync`` に持つ乱数）が要る。
- 書き込みは IP ごとに回数を抑える（``client_ip`` で数える。Cloudflare の ``CF-Connecting-IP``）。
"""

from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from d_party.client_ip import client_ip
from streamer import fixed_rooms
from streamer.closing import delete_fixed_room, rotate_fixed_room
from streamer.fixed_rooms import (
    MAX_FIXED_ROOMS_PER_OWNER,
    InvalidCursorError,
    NothingToResumeError,
    TooManyFixedRoomsError,
)
from streamer.models import (
    DEFAULT_FIXED_ROOM_ICON,
    FixedRoom,
    FixedRoomHistory,
    service_by_key,
)

from .serializers import (
    FIXED_ROOM_LOOKUP_HELP,
    ApiMessageSerializer,
    FixedRoomCreateRequestSerializer,
    FixedRoomDetailSerializer,
    FixedRoomHistoryPageSerializer,
    FixedRoomListResultSerializer,
    FixedRoomSerializer,
    FixedRoomUpdateRequestSerializer,
    RoomSerializer,
)
from .views import episode_url, room_data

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
_CURSOR_ERROR = "履歴のカーソルの形が違います"
_NAME_ERROR = "名前は 1〜30 文字で、改行などは使えません"
_ICON_ERROR = "アイコンは react-icons のキー（英数字 64 文字まで）で指定してください"


def _path(code: str) -> str:
    """常設ルームの URL（``Location`` に載せる）。"""
    return f"/api/v1/fixed-rooms/{code}"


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


def _history_entry(entry: FixedRoomHistory) -> dict:
    service = service_by_key(entry.service)
    return {
        "service": service.slug,
        "meta": entry.meta,
        "title": entry.title,
        "watched_at": entry.watched_at,
        "url": episode_url(service.key, entry.meta),
    }


def fixed_room_data(fixed: FixedRoom, *, detail: bool = False) -> dict:
    """常設ルームの応答（``FixedRoom`` · ``detail`` なら ``FixedRoomDetail``）。"""
    current = fixed_rooms.status(fixed)
    data = {
        "code": fixed.code,
        "name": fixed.name,
        "icon": fixed.icon,
        "state": current.state,
        "members": current.members,
        "load_by_owner_only": fixed.load_by_owner_only,
        "bookmark": _bookmark_data(fixed),
    }
    if detail:
        # 履歴は最初のページだけ（ロビーは待つ間これを読み直すので、全部は載せない）。続きは GET .../history。
        page = fixed_rooms.history_page(fixed)
        data["history"] = [_history_entry(entry) for entry in page.entries]
        data["history_next_cursor"] = page.next_cursor
        live = current.session
        data["room"] = room_data(live, code=fixed.code) if live else None
    return data


def _owner_hash(request) -> str | Response:
    """``X-Owner-Key`` の鍵のハッシュ値。ヘッダーが無い · 鍵の形をしていなければ、返す応答（401）。"""
    owner_hash = fixed_rooms.hash_owner_key(request.headers.get(OWNER_KEY_HEADER))
    if owner_hash is None:
        return _message(
            f"{OWNER_KEY_HEADER} ヘッダーが無いか、形が違います",
            status.HTTP_401_UNAUTHORIZED,
        )
    return owner_hash


def _owned(request, code: str) -> FixedRoom | Response:
    """オーナーの鍵で ``code`` の常設ルームを引く。引けなければ返す応答（401 · 403 · 404）。"""
    owner_hash = _owner_hash(request)
    if isinstance(owner_hash, Response):
        return owner_hash
    fixed = fixed_rooms.find(code)
    if fixed is None:
        return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
    if not fixed_rooms.is_owner(fixed, owner_hash):
        return _message(
            "この常設ルームのオーナーではありません", status.HTTP_403_FORBIDDEN
        )
    return fixed


def _body(request) -> dict:
    return request.data if isinstance(request.data, dict) else {}


_OWNER_ERRORS = {
    401: ApiMessageSerializer,
    403: ApiMessageSerializer,
    404: ApiMessageSerializer,
}


class FixedRoomCollectionAPI(APIView):
    """Fixed rooms: the ones with the given codes, or the ones the owner key owns; create one.

    With `code` (repeatable), the fixed rooms that exist among them, in the given
    order. Without it, the fixed rooms the key in `X-Owner-Key` owns, oldest first.
    """

    # docstring は OpenAPI の description になるので、実装の事情はコメントに書く。
    # コードで引くのは、拡張機能が覚えている「入ったことのある常設ルーム」の今の状態を出すため。
    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomList",
        parameters=[
            OpenApiParameter(
                name="code",
                type=str,
                many=True,
                required=False,
                description=FIXED_ROOM_LOOKUP_HELP,
            ),
            OpenApiParameter(
                name=OWNER_KEY_HEADER,
                location=OpenApiParameter.HEADER,
                required=False,
                type=str,
                description="オーナーの鍵。`code` を渡さないときに要る（その鍵の常設ルームを返す）。",
            ),
        ],
        responses={200: FixedRoomListResultSerializer, 401: ApiMessageSerializer},
    )
    def get(self, request, format=None) -> Response:
        codes = request.GET.getlist("code")
        if codes:
            found = fixed_rooms.find_many(codes)
        else:
            owner_hash = _owner_hash(request)
            if isinstance(owner_hash, Response):
                return owner_hash
            found = fixed_rooms.owned(owner_hash)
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
        if isinstance(owner_hash, Response):
            return owner_hash
        body = _body(request)
        name = fixed_rooms.clean_name(body.get("name"))
        if name is None:
            return _message(_NAME_ERROR, status.HTTP_400_BAD_REQUEST)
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
        return Response(
            fixed_room_data(fixed),
            status=status.HTTP_201_CREATED,
            headers={"Location": _path(fixed.code)},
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
        body = _body(request)
        name = None
        if "name" in body:
            name = fixed_rooms.clean_name(body["name"])
            if name is None:
                return _message(_NAME_ERROR, status.HTTP_400_BAD_REQUEST)
        icon = None
        if "icon" in body:
            icon = fixed_rooms.clean_icon(body["icon"])
            if icon is None:
                return _message(_ICON_ERROR, status.HTTP_400_BAD_REQUEST)
        owner_only = body.get("load_by_owner_only")
        if owner_only is not None and not isinstance(owner_only, bool):
            return _message(
                "load_by_owner_only は true か false で指定してください",
                status.HTTP_400_BAD_REQUEST,
            )
        fixed_rooms.update(fixed, name=name, icon=icon, load_by_owner_only=owner_only)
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
        delete_fixed_room(fixed)
        return Response(status=status.HTTP_204_NO_CONTENT)


class FixedRoomCodesAPI(APIView):
    """The codes (share URLs) of a fixed room.

    Issuing a new one retires the old one and ends the live session, if any (its bookmark stays, so
    the new URL can continue from it).
    """

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomCodeCreate",
        parameters=[_OWNER_KEY_PARAMETER],
        request=None,
        responses={201: FixedRoomSerializer, **_OWNER_ERRORS},
    )
    def post(self, request, code, format=None) -> Response:
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        # 続いていた集まりは閉じる（そこにいた人は、新しい URL の「続きから」で同じ所から再開できる）。
        fixed = rotate_fixed_room(fixed)
        return Response(
            fixed_room_data(fixed),
            status=status.HTTP_201_CREATED,
            headers={"Location": _path(fixed.code)},
        )


class FixedRoomBookmarkAPI(APIView):
    """The bookmark of a fixed room (the episode and position to continue from)."""

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomBookmarkDelete",
        parameters=[_OWNER_KEY_PARAMETER],
        responses={204: None, **_OWNER_ERRORS},
    )
    def delete(self, request, code, format=None) -> Response:
        """Forget the bookmark: the fixed room goes back to having nothing loaded. The history stays."""
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        fixed_rooms.clear_bookmark(fixed)
        return Response(status=status.HTTP_204_NO_CONTENT)


class FixedRoomHistoryAPI(APIView):
    """The watch history of a fixed room."""

    throttle_classes = [FixedRoomWriteThrottle]

    @extend_schema(
        operation_id="fixedRoomHistoryList",
        parameters=[
            OpenApiParameter(
                name="cursor",
                location=OpenApiParameter.QUERY,
                required=False,
                type=str,
                description=(
                    "続きを読むカーソル。前のページの `next_cursor` を渡す（2 ページ目は常設ルームの "
                    "`history_next_cursor`）。省略すると最初のページ。"
                ),
            )
        ],
        responses={
            200: FixedRoomHistoryPageSerializer,
            400: ApiMessageSerializer,
            404: ApiMessageSerializer,
        },
    )
    def get(self, request, code, format=None) -> Response:
        """Read the watch history, newest first, 100 entries at a time.

        Pass `next_cursor` as `cursor` for the next page. Anyone with the code can read
        it, like the fixed room itself.
        """
        # 1 ページの行数は fixed_rooms.HISTORY_PAGE_SIZE。docstring は OpenAPI の description になる。
        fixed = fixed_rooms.find(code)
        if fixed is None:
            return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
        try:
            page = fixed_rooms.history_page(fixed, request.query_params.get("cursor"))
        except InvalidCursorError:
            return _message(_CURSOR_ERROR, status.HTTP_400_BAD_REQUEST)
        return Response(
            {
                "entries": [_history_entry(entry) for entry in page.entries],
                "next_cursor": page.next_cursor,
            }
        )

    @extend_schema(
        operation_id="fixedRoomHistoryDelete",
        parameters=[_OWNER_KEY_PARAMETER],
        responses={204: None, **_OWNER_ERRORS},
    )
    def delete(self, request, code, format=None) -> Response:
        """Forget the watch history. The bookmark stays."""
        fixed = _owned(request, code)
        if isinstance(fixed, Response):
            return fixed
        fixed_rooms.clear_history(fixed)
        return Response(status=status.HTTP_204_NO_CONTENT)


class FixedRoomSessionAPI(APIView):
    """The current session (a room) of a fixed room."""

    throttle_classes = [FixedRoomSessionThrottle]

    @extend_schema(
        operation_id="fixedRoomSessionCreate",
        request=None,
        responses={
            200: RoomSerializer,
            201: RoomSerializer,
            404: ApiMessageSerializer,
            409: ApiMessageSerializer,
        },
    )
    def post(self, request, code, format=None) -> Response:
        """Start a session from the bookmark ("continue watching").

        201 with the new session: it starts paused at the bookmark's position,
        and the first person to join it becomes its host. 200 with the current
        session when one is already going on. 409 when nothing has been loaded yet.
        """
        try:
            resumed = fixed_rooms.resume(code)
        except NothingToResumeError:
            return _message("まだ何も読み込まれていません", status.HTTP_409_CONFLICT)
        if resumed is None:
            return _message(_NOT_FOUND, status.HTTP_404_NOT_FOUND)
        room, created = resumed
        if not created:
            return Response(room_data(room, code=code))
        return Response(
            room_data(room, code=code),
            status=status.HTTP_201_CREATED,
            # 始めた集まりは、ふつうのルームとして引ける。
            headers={"Location": f"/api/v1/rooms/{room.room_id}"},
        )
