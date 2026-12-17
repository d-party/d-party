"""常設ルーム（``models.FixedRoom``）の操作。

REST API（``api/fixed_room_views.py``）と、consumer（``repository.py`` の async の包み）から呼ぶ同期の関数。
PostgreSQL（常設ルーム · 履歴 · ルームの行）と Redis（在室情報 · 再生状態。``presence.py``）に触る。

- 1 回ごとの集まりは今までどおりの ``Room``。常設ルームはそれを ``session`` に結び付ける。
- 作品を読み込むと（WebSocket の ``create`` に ``fixed_code``）、新しい ``Room`` を作って結び付け直す。
  前の集まりが続いていれば、呼び出し側が移動を知らせてから閉じる。
- 全員が抜けて ``Room`` が閉じると、その時点の話と位置をしおりに書く（``session_closed``）。
  「続きから」（``resume``）は、しおりから ``Room`` を作り、再生状態を停止で始めておく。
- オーナーは、拡張機能が作る匿名の鍵（32 バイトの乱数の base64url）を知っていること。DB には
  SHA-256 だけを持ち、鍵そのものはログにも出さない。
"""

import hashlib
import hmac
import logging
import re
import unicodedata
from dataclasses import dataclass
from typing import Literal
lazy import base64
lazy import binascii
lazy import datetime
lazy import uuid

from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone

from . import presence
from .codes import insert_with_unique_code, is_fixed_room_code, new_fixed_room_code
from .models import (
    DEFAULT_FIXED_ROOM_ICON,
    FIXED_ROOM_ICON_MAX_LENGTH,
    FIXED_ROOM_NAME_MAX_LENGTH,
    FixedRoom,
    FixedRoomHistory,
    Room,
    Service,
    insert_room,
    service_by_key,
    service_of,
)
from .playback import Playback

logger = logging.getLogger(__name__)

# 1 つの鍵（オーナー）が持てる常設ルームの数。
MAX_FIXED_ROOMS_PER_OWNER = 5
# 常設ルームごとに残す履歴の行数（新しい方から）。
HISTORY_LIMIT = 1000
# 履歴を 1 回に返す行数。ロビーは一番下までスクロールしたら、カーソルで次を読む。
HISTORY_PAGE_SIZE = 100
# 履歴のカーソルの長さの上限（`<ISO 8601 の時刻>|<id>` の base64url。読む前に断る）。
_HISTORY_CURSOR_MAX_LENGTH = 128
# 履歴の id（bigint）の上限。範囲外は、このモジュールが出したカーソルではない。
_HISTORY_ID_MAX = 2**63 - 1
# しおりの位置は、閉じたときの位置から少し戻す（続きを見るときに話の流れを思い出せるように）。
RESUME_REWIND_SECONDS = 10.0
# 一度に引ける常設ルームの数（拡張機能が覚えている、入ったことのある常設ルーム）。
MAX_LOOKUP_CODES = 20
# オーナーの鍵の形。32 バイトの base64url（パディング無し）。
_OWNER_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
# アイコンのキーの形（react-icons の名前。``FaCouch`` など）。
_ICON_PATTERN = re.compile(rf"[A-Za-z0-9]{{1,{FIXED_ROOM_ICON_MAX_LENGTH}}}")


@dataclass(frozen=True)
class Episode:
    """常設ルームに結び付ける話（しおり · 履歴に書くもの）。"""

    service: Service
    meta: dict
    title: str
    # 始める位置（秒）。
    position: float = 0.0


@dataclass(frozen=True)
class HistoryPage:
    """履歴の 1 ページ（新しい順）。``next_cursor`` は続きを読むカーソルで、続きが無ければ ``None``。"""

    entries: list[FixedRoomHistory]
    next_cursor: str | None


class InvalidCursorError(ValueError):
    """履歴のカーソルの形が違う（``history_page`` が返したものではない）。"""


class FixedRoomError(Exception):
    """常設ルームの操作を受け付けなかった。"""


class LoadRefusedError(FixedRoomError):
    """読み込めない（常設ルームが無い · オーナーだけが読み込める常設ルームで、鍵が合わない）。"""


class TooManyFixedRoomsError(FixedRoomError):
    """この鍵では、もう常設ルームを作れない（``MAX_FIXED_ROOMS_PER_OWNER``）。"""


class NothingToResumeError(FixedRoomError):
    """しおりが無い（何も読み込まれていない）ので、続きから始められない。"""


def hash_owner_key(key: object) -> str | None:
    """オーナーの鍵の SHA-256（16 進）。鍵の形をしていなければ ``None``。"""
    if not isinstance(key, str) or _OWNER_KEY_PATTERN.fullmatch(key) is None:
        return None
    return hashlib.sha256(key.encode()).hexdigest()


def is_owner(fixed: FixedRoom, owner_hash: str | None) -> bool:
    return owner_hash is not None and hmac.compare_digest(
        fixed.owner_key_hash, owner_hash
    )


def clean_name(value: object) -> str | None:
    """常設ルームの名前。前後の空白を除き、1〜30 文字で制御文字 · 書式文字 · 組の無いサロゲートを含まないもの。

    そうでなければ ``None``。
    """
    if not isinstance(value, str):
        return None
    name = unicodedata.normalize("NFC", value).strip()
    if not 0 < len(name) <= FIXED_ROOM_NAME_MAX_LENGTH:
        return None
    # 改行 · タブ · 書式文字（向きを変える文字など）は、一覧や OGP の表示を崩す。孤立したサロゲート
    # （JSON の "\ud800"）は UTF-8 にできず、DB に書けない。
    if any(unicodedata.category(char) in {"Cc", "Cf", "Cs"} for char in name):
        return None
    return name


def clean_icon(value: object) -> str | None:
    """アイコンのキー。react-icons の名前の形（英数字 64 文字まで）でなければ ``None``。

    選べる一覧（``packages/ui`` の ``roomIcons.tsx``）とは突き合わせない（ユーザーのアイコンと同じ）。
    一覧に無いキーは、表示する側が既定の絵にする。
    """
    if isinstance(value, str) and _ICON_PATTERN.fullmatch(value):
        return value
    return None


def find(code: object) -> FixedRoom | None:
    """``code`` の常設ルーム。コードの形をしていなければ DB を引かない。"""
    if not is_fixed_room_code(code):
        return None
    return FixedRoom.objects.select_related("session").filter(code=code).first()


def find_many(codes: list[str]) -> list[FixedRoom]:
    """``codes`` のうち、ある常設ルーム（渡した順）。"""
    wanted = [code for code in dict.fromkeys(codes) if is_fixed_room_code(code)]
    found = {
        fixed.code: fixed
        for fixed in FixedRoom.objects.select_related("session").filter(
            code__in=wanted[:MAX_LOOKUP_CODES]
        )
    }
    return [found[code] for code in wanted if code in found]


def owned(owner_hash: str) -> list[FixedRoom]:
    """``owner_hash`` の鍵の常設ルーム（作った順）。"""
    return list(
        FixedRoom.objects.select_related("session")
        .filter(owner_key_hash=owner_hash)
        .order_by("created_at")
    )


def live_session(fixed: FixedRoom) -> Room | None:
    """今の集まり。閉じた · 在室情報が消えた（Redis の再起動など）ルームは無いものとする。"""
    room = fixed.session
    if room is None or room.is_dead() or not presence.room_exists(room.room_id):
        return None
    return room


def bookmark_service(fixed: FixedRoom) -> Service | None:
    return service_by_key(fixed.bookmark_service) if fixed.has_bookmark else None


@dataclass(frozen=True)
class Status:
    """常設ルームの今の状態。列には持たず、集まりと在室情報としおりから決める。"""

    # ``live``: 集まりが続いている。``idle``: 誰もいない（しおりから続きを始められる）。
    # ``empty``: 何も読み込まれていない。
    state: Literal["live", "idle", "empty"]
    # 続いている集まり（``live`` のとき）。
    session: Room | None
    # 集まりにいる人数（``live`` でなければ 0）。
    members: int


def status(fixed: FixedRoom) -> Status:
    live = live_session(fixed)
    if live is not None:
        return Status("live", live, presence.count_members(live.room_id))
    return Status("idle" if fixed.has_bookmark else "empty", None, 0)


def _history_cursor(entry: FixedRoomHistory) -> str:
    """``entry`` の次（より古い行）から読むカーソル。並びの列（時刻 · id）をそのまま持つ。"""
    raw = f"{entry.watched_at.isoformat()}|{entry.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _read_history_cursor(cursor: str) -> tuple[datetime.datetime, int]:
    """カーソルを ``(時刻, id)`` に読む。時刻は UTC に揃える（``_history_cursor`` が出すのは UTC だが、
    PostgreSQL が受け付けない時差（``+20:00`` · 秒の端数）のまま問い合わせに渡すと、400 でなく 500 になる）。"""
    if len(cursor) > _HISTORY_CURSOR_MAX_LENGTH:
        raise InvalidCursorError
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        at, _, pk = raw.partition("|")
        watched_at = datetime.datetime.fromisoformat(at)
        entry_id = int(pk)  # 区切りが無ければ空文字で ValueError
    except (ValueError, UnicodeDecodeError, binascii.Error) as error:
        raise InvalidCursorError from error
    if watched_at.tzinfo is None or not 0 < entry_id <= _HISTORY_ID_MAX:
        raise InvalidCursorError
    try:
        return watched_at.astimezone(datetime.UTC), entry_id
    except OverflowError as error:  # UTC に揃えると 1 年より前 · 9999 年より後
        raise InvalidCursorError from error


def history_page(fixed: FixedRoom, cursor: str | None = None) -> HistoryPage:
    """視聴履歴の 1 ページ（新しい順に ``HISTORY_PAGE_SIZE`` 行）。``cursor`` を渡すと、その続きから。

    カーソルは並びの列の値なので、読む間に新しい行が足されても、続きのページで行がずれたり重なったりしない
    （直前と同じ話で時刻だけが新しくなった行は、前のページへ移るので続きには出ない）。形が違えば
    ``InvalidCursorError``。
    """
    rows = fixed.history.order_by("-watched_at", "-id")
    if cursor is not None:
        watched_at, entry_id = _read_history_cursor(cursor)
        rows = rows.filter(
            Q(watched_at__lt=watched_at) | Q(watched_at=watched_at, id__lt=entry_id)
        )
    page = list(rows[: HISTORY_PAGE_SIZE + 1])
    if len(page) <= HISTORY_PAGE_SIZE:
        return HistoryPage(page, None)
    page = page[:HISTORY_PAGE_SIZE]
    return HistoryPage(page, _history_cursor(page[-1]))


def ref_of_session(room_id: uuid.UUID) -> tuple[str, str, str] | None:
    """``room_id`` のルームを今の集まりにしている常設ルームの ``(code, name, icon)``。"""
    return (
        FixedRoom.objects.filter(session_id=room_id)
        .values_list("code", "name", "icon")
        .first()
    )


def session_ids() -> set:
    """常設ルームが今の集まりにしているルームの ``room_id``（閉じたルームを指したままのものも含む）。"""
    return set(
        FixedRoom.objects.exclude(session=None).values_list("session_id", flat=True)
    )


# --- オーナーの操作（REST） -----------------------------------------------------


def _lock_owner(owner_hash: str) -> None:
    """同じ鍵の作成が重なっても上限を超えないよう、鍵ごとにトランザクションの間だけ待ち合わせる。"""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [int(owner_hash[:15], 16)])


def create(
    owner_hash: str, name: str, icon: str = DEFAULT_FIXED_ROOM_ICON
) -> FixedRoom:
    """常設ルームを作る。``name`` は ``clean_name``、``icon`` は ``clean_icon`` を通したもの。"""
    with transaction.atomic():
        _lock_owner(owner_hash)
        if (
            FixedRoom.objects.filter(owner_key_hash=owner_hash).count()
            >= MAX_FIXED_ROOMS_PER_OWNER
        ):
            raise TooManyFixedRoomsError
        fixed = insert_with_unique_code(
            lambda: FixedRoom.objects.create(
                code=new_fixed_room_code(),
                name=name,
                icon=icon,
                owner_key_hash=owner_hash,
            )
        )
    logger.info(
        "fixed room created",
        extra={"event": "fixed_room_created", "fixed_room_id": str(fixed.id)},
    )
    return fixed


def update(
    fixed: FixedRoom,
    *,
    name: str | None = None,
    icon: str | None = None,
    load_by_owner_only: bool | None = None,
) -> FixedRoom:
    """名前 · アイコン · 読み込みの制限のうち、渡したものを変える。"""
    fields = ["updated_at"]
    if name is not None:
        fixed.name = name
        fields.append("name")
    if icon is not None:
        fixed.icon = icon
        fields.append("icon")
    if load_by_owner_only is not None:
        fixed.load_by_owner_only = load_by_owner_only
        fields.append("load_by_owner_only")
    fixed.save(update_fields=fields)
    return fixed


def clear_bookmark(fixed: FixedRoom) -> None:
    """しおりを外す（何も読み込まれていない状態へ戻す。履歴は残る）。"""
    fixed.bookmark_service = ""
    fixed.bookmark_meta = {}
    fixed.bookmark_title = ""
    fixed.bookmark_position = 0.0
    fixed.bookmarked_at = None
    fixed.save(
        update_fields=[
            "bookmark_service",
            "bookmark_meta",
            "bookmark_title",
            "bookmark_position",
            "bookmarked_at",
            "updated_at",
        ]
    )


def rotate(fixed: FixedRoom) -> FixedRoom:
    """URL（コード）を再発行する。前の URL では入れなくなる。

    続いている集まりは閉じない。閉じるのは呼び出し側（``closing.rotate_fixed_room``）。
    """

    def assign() -> FixedRoom:
        fixed.code = new_fixed_room_code()
        fixed.save(update_fields=["code", "updated_at"])
        return fixed

    return insert_with_unique_code(assign)


def clear_history(fixed: FixedRoom) -> None:
    FixedRoomHistory.objects.filter(fixed_room=fixed).delete()


def delete(fixed: FixedRoom) -> Room | None:
    """常設ルームを履歴ごと消す。続いていた集まり（呼び出し側が閉じる）を返す。"""
    session = fixed.session
    fixed_room_id = fixed.id
    fixed.delete()
    logger.info(
        "fixed room deleted",
        extra={"event": "fixed_room_deleted", "fixed_room_id": str(fixed_room_id)},
    )
    return session if session is not None and session.is_alive() else None


# --- 集まりの始まりと終わり ---------------------------------------------------------


def load(
    code: str, owner_key: str, episode: Episode
) -> tuple[FixedRoom, Room, Room | None]:
    """作品を読み込む（WebSocket の ``create``）。新しい集まり（``Room``）を作って結び付ける。

    ``(常設ルーム, 新しい集まり, 続いていた前の集まり)`` を返す。前の集まりは、呼び出し側が
    移動を知らせてから閉じる（閉じてもしおりは書かない。もう結び付いていないので）。
    """
    if not is_fixed_room_code(code):
        raise LoadRefusedError
    with transaction.atomic():
        fixed = FixedRoom.objects.select_for_update().filter(code=code).first()
        if fixed is None:
            raise LoadRefusedError
        if fixed.load_by_owner_only and not is_owner(fixed, hash_owner_key(owner_key)):
            raise LoadRefusedError
        previous = live_session(fixed)
        part_id = episode.service.to_part_id(episode.meta)
        room = insert_room(episode.service, part_id, episode.title)
        presence.open_room(room.room_id)
        _start(fixed, room, episode)
    return fixed, room, previous


def resume(code: object) -> tuple[Room, bool] | None:
    """「続きから」。しおりから集まりを作り、停止した再生状態で始めておく。

    ``(集まり, 新しく作ったか)``。続いている集まりがあればそれを返す（同時に押されても 1 つしか
    作らない）。常設ルームが無ければ ``None``、しおりが無ければ ``NothingToResumeError``。最初に
    入った人がホストになる。
    """
    if not is_fixed_room_code(code):
        return None
    with transaction.atomic():
        fixed = FixedRoom.objects.select_for_update().filter(code=code).first()
        if fixed is None:
            return None
        live = live_session(fixed)
        if live is not None:
            return live, False
        service = bookmark_service(fixed)
        if service is None:
            raise NothingToResumeError
        part_id = service.to_part_id(fixed.bookmark_meta)
        room = insert_room(service, part_id, fixed.bookmark_title)
        presence.open_room(room.room_id)
        now_ms = presence.server_time()
        presence.start_playback(
            room.room_id,
            Playback(
                rev=1,
                part_id=part_id,
                time=fixed.bookmark_position,
                paused=True,
                rate=1.0,
                at=now_ms,
                title=fixed.bookmark_title,
            ),
        )
        _start(
            fixed,
            room,
            Episode(
                service,
                fixed.bookmark_meta,
                fixed.bookmark_title,
                fixed.bookmark_position,
            ),
        )
    logger.info(
        "fixed room resumed",
        extra={
            "event": "fixed_room_resumed",
            "service": service.key,
            "room_id": str(room.room_id),
            "fixed_room_id": str(fixed.id),
        },
    )
    return room, True


def _start(fixed: FixedRoom, room: Room, episode: Episode) -> None:
    now = timezone.now()
    fixed.session = room
    fixed.last_used_at = now
    _set_bookmark(fixed, episode, now)
    fixed.save()
    _record(fixed, episode, now)


def restore_session(room: Room, previous: Room) -> None:
    """``load`` で作った集まり ``room`` に、読み込んだ人が入れなかった。常設ルームを前の集まりへ戻す。

    前の集まりにいた人には、まだ移動を知らせていないので、そのまま見続けられる。前の集まりがもう続いて
    いなければ（閉じた · 在室情報が消えた）戻さない（``room`` を閉じると、結び付きが外れる）。
    しおりと履歴は読み込んだ話へ進んだまま（前の集まりが閉じるときに、しおりはその話と位置に書き直される）。

    その間に同じ常設ルームへの別の読み込みが先へ進めていたら、何もしない。前の集まりは常設ルームから外れた
    まま、移動も知らされずに残る（Redis が応答しない数秒の間に、2 人が続けて読み込んだときだけ）。新しい
    集まりへ送ると、まだ誰も在室していない集まり（その読み込みも失敗するかもしれない）へ全員を移すことになる。
    """
    with transaction.atomic():
        fixed = FixedRoom.objects.select_for_update().filter(session=room).first()
        current = Room.objects.alive().filter(room_id=previous.room_id).first()
        if (
            fixed is None
            or current is None
            or not presence.room_exists(current.room_id)
        ):
            return
        fixed.session = current
        fixed.save()


def follow_part(room: Room, state: Playback) -> None:
    """集まりの話が移った（次の話へ進んだ）。しおりと履歴をその話にする。"""
    fixed = FixedRoom.objects.select_for_update().filter(session=room).first()
    if fixed is None:
        return
    service = service_of(room)
    episode = Episode(service, service.to_meta(state.part_id), state.title, state.time)
    now = timezone.now()
    _set_bookmark(fixed, episode, now)
    fixed.save()
    _record(fixed, episode, now)


def session_closed(room: Room, state: Playback | None, now_ms: int) -> None:
    """集まりが閉じる。その時点の話と位置をしおりに書き、結び付きを外す。

    再生状態が無い（Redis から消えた）ときは、しおりは最後に確かだった話のまま。
    """
    fixed = FixedRoom.objects.select_for_update().filter(session=room).first()
    if fixed is None:
        return
    if state is not None:
        service = service_of(room)
        position = max(0.0, state.position(now_ms) - RESUME_REWIND_SECONDS)
        title = state.title or fixed.bookmark_title
        _set_bookmark(
            fixed,
            Episode(service, service.to_meta(state.part_id), title, position),
            timezone.now(),
        )
    fixed.session = None
    fixed.save()


def _set_bookmark(fixed: FixedRoom, episode: Episode, at: datetime.datetime) -> None:
    fixed.bookmark_service = episode.service.key
    fixed.bookmark_meta = episode.meta
    fixed.bookmark_title = episode.title
    fixed.bookmark_position = max(0.0, episode.position)
    fixed.bookmarked_at = at


def _record(fixed: FixedRoom, episode: Episode, at: datetime.datetime) -> None:
    """履歴に足す。直前の行と同じ話なら、時刻（と題名）だけを新しくする。"""
    service = episode.service.key
    latest = fixed.history.order_by("-watched_at", "-id").first()
    if latest is not None and latest.service == service and latest.meta == episode.meta:
        latest.watched_at = at
        latest.title = episode.title or latest.title
        latest.save(update_fields=["watched_at", "title"])
        return
    FixedRoomHistory.objects.create(
        fixed_room=fixed,
        service=service,
        meta=episode.meta,
        title=episode.title,
        watched_at=at,
    )
    stale = fixed.history.order_by("-watched_at", "-id").values_list("id", flat=True)[
        HISTORY_LIMIT:
    ]
    FixedRoomHistory.objects.filter(id__in=list(stale)).delete()
