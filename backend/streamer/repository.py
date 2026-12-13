"""ルーム・参加者・設定の保存。consumer（イベントループ）から ``await`` で呼ぶ。

ルームの行（ルーム設定もこの行の列）・統計は PostgreSQL、在室情報（参加者・ホスト・再生中の話）は
Redis（``presence.py``）に持つ。再生操作のたびに読むのは Redis だけにする。

PostgreSQL に触る関数は ``database_sync_to_async``（DB 用の 1 本のスレッド）、Redis にしか
触らない関数は ``_redis_only``（スレッドプール）で包む。再生操作が DB のスレッドに並ばない。

テーブルは全サービス（dアニメストア / DMM TV）で共通。``service`` を受け取る関数は、
そのサービスのルームだけを扱う。
"""

import contextlib
import logging
import secrets
import time
import uuid
lazy from collections.abc import Callable

from asgiref.sync import sync_to_async
from channels.db import database_sync_to_async
from django.db import DatabaseError, transaction
from django.utils import timezone

from . import fixed_rooms, presence
from .entries import add_room_entries, record_entry
from .format import FixedRoomRef, RoomSetting, User
from .models import (
    EffectType,
    ReactionType,
    Room,
    Service,
    insert_room,
    service_of,
)
from .playback import Operation, Outcome, Playback, Status, decide
from .presence import Member
from .reactions import add_effect_counts, add_reaction_counts
from .util import is_valid_uuid

logger = logging.getLogger(__name__)

_SETTING_FIELDS = ("one_way", "owner_leave_delete", "disable_reaction")

# Redis のクライアントはスレッドをまたいで使える。DB の接続の後始末も要らない。
_redis_only = sync_to_async(thread_sensitive=False)


def _count_entry(service: Service) -> None:
    """入室を統計へ数える。数えられなくても入室は止めない。

    本番の migrate は新しい Pod が動き出した後に走る（Helm の post-upgrade hook）ので、
    集計のテーブルがまだ無い間にも入室は来る。
    """
    try:
        # 失敗しても、外側のトランザクション（テストなど）を壊さない。
        with transaction.atomic():
            record_entry(service)
    except DatabaseError:
        logger.exception(
            "failed to count an entry",
            extra={"event": "entry_count_failed", "service": service.key},
        )


@database_sync_to_async
def create_room(service: Service, *, part_id: str, title: str) -> Room:
    """ルームを作る（設定は既定値）。作った人は、続けて ``add_user(is_host=True)`` で入れる。"""
    room = insert_room(service, part_id, title)
    # ここで落ちると在室情報の無いルームが残るが、close_expired_rooms が閉じる。
    presence.open_room(room.room_id, part_id)
    return room


@database_sync_to_async
def load_fixed_room(
    code: str, owner_key: str, episode: fixed_rooms.Episode
) -> tuple[FixedRoomRef, Room, Room | None]:
    """常設ルームに作品を読み込む（新しい集まりを作って結び付ける）。

    ``(常設ルーム, 新しい集まり, 続いていた前の集まり)``。読み込めなければ
    ``fixed_rooms.LoadRefusedError``。作った人は、続けて ``add_user(is_host=True)`` で入れる。
    """
    fixed, room, previous = fixed_rooms.load(code, owner_key, episode)
    ref = FixedRoomRef(code=fixed.code, name=fixed.name, icon=fixed.icon)
    return ref, room, previous


@database_sync_to_async
def fixed_room_of(room: Room) -> FixedRoomRef | None:
    """``room`` を今の集まりにしている常設ルーム。無い · 引けない（migrate の前）なら ``None``。"""
    try:
        fixed = fixed_rooms.ref_of_session(room.room_id)
    except DatabaseError:
        logger.exception(
            "failed to look up the fixed room of a room",
            extra={
                "event": "fixed_room_lookup_failed",
                "service": room.service,
                "room_id": str(room.room_id),
            },
        )
        return None
    if fixed is None:
        return None
    code, name, icon = fixed
    return FixedRoomRef(code=code, name=name, icon=icon)


@database_sync_to_async
def get_alive_room(service: Service, room_id: object) -> Room | None:
    """入室・観覧できるルーム。在室情報が消えていたら ``presence.RoomLostError``。"""
    if not is_valid_uuid(room_id):
        return None
    room = service.rooms.alive().filter(room_id=room_id).first()
    if room is not None and not presence.room_exists(room.room_id):
        raise presence.RoomLostError(room)
    return room


@database_sync_to_async
def add_user(
    room: Room, *, user_name: str, user_icon: str, conn: str, is_host: bool = False
) -> Member:
    """接続 ``conn`` を入室させ、入室数に数える。"""
    return _add_user(room, user_name, user_icon, conn, is_host=is_host)


@database_sync_to_async
def add_user_unless_full(
    room: Room, *, user_name: str, user_icon: str, conn: str, limit: int
) -> Member | None:
    """``add_user`` と同じく入室させる。在室者（離席中の人も数える）が ``limit`` 人いれば入れずに ``None``。

    数えてから入れるまでを DB 用の 1 本のスレッドで行うので、同じ worker の入室とは重ならない
    （別の worker と同時に入った分だけ、わずかに超えうる）。
    """
    if presence.count_members(room.room_id) >= limit:
        return None
    return _add_user(room, user_name, user_icon, conn)


def _add_user(
    room: Room, user_name: str, user_icon: str, conn: str, *, is_host: bool = False
) -> Member:
    user_id = uuid.uuid4()
    member = Member(
        room_id=room.room_id,
        user_id=user_id,
        user_name=user_name,
        user_icon=user_icon,
        is_host=is_host,
        # 先頭の user_id で持ち主を引く。当てられないのは後ろの乱数。
        token=f"{user_id}.{secrets.token_urlsafe(24)}",
    )
    try:
        presence.add_member(member, conn)
    except Exception:
        # 応答だけが切れて、書き込みは済んでいることがある（MULTI/EXEC は実行された）。接続はルームに
        # 結び付かないので、そのままでは離席にも退室にもならない在室者が残る。すぐに猶予の切れる離席に
        # して、掃除に通常の退室として片付けさせる（書かれていなければ何もしない）。
        with contextlib.suppress(Exception):
            presence.mark_away(room.room_id, user_id, conn, time.time())
        raise
    _count_entry(service_of(room))
    return member


@_redis_only
def forget_entries(room: Room) -> None:
    """入室順の採番を消す（閉じるときに延べ人数として残さない）。誰も入れなかったルームを閉じる前に使う。"""
    presence.forget_entries(room.room_id)


@database_sync_to_async
def restore_fixed_session(room: Room, previous: Room) -> None:
    """常設ルームの読み込みで作った ``room`` に読み込んだ人が入れなかった。前の集まりへ結び付け直す。"""
    fixed_rooms.restore_session(room, previous)


@_redis_only
def take_room_creation(client_key: str | None, limit: int, window_seconds: int) -> bool:
    """接続元 ``client_key`` がルームを作るのを 1 回数え、``window_seconds`` の間に ``limit`` 回までなら ``True``。

    接続元が分からない（``CF-Connecting-IP`` が無い。クラスタ内 · dev）なら数えずに ``True``。
    """
    if client_key is None:
        return True
    return presence.take_creation(client_key, limit, window_seconds)


@_redis_only
def resume_user(room: Room, token: str, conn: str) -> tuple[Member, str] | None:
    """再接続してきた ``token`` の持ち主を在室に戻す。``(戻した人, それまでの接続)``。

    戻せなければ ``None``（呼び出し側は新しい参加者として入室させる）。入室数には数えない。
    """
    return presence.resume(room.room_id, token, conn)


@_redis_only
def mark_away(room: Room, user: Member, conn: str, grace_seconds: float) -> bool:
    """切断された在室者を、``grace_seconds`` の間は戻りを待つ離席にする。

    その接続が再接続に取って代わられていたら ``False``。
    """
    return presence.mark_away(
        room.room_id, user.user_id, conn, time.time() + grace_seconds
    )


@_redis_only
def expired_away() -> list[tuple[str, str]]:
    """戻りを待つ期限が切れた離席者。``(room_id, user_id)``。"""
    return presence.expired_away(time.time())


@_redis_only
def expire_away(room_id: str, user_id: str) -> Member | None:
    """期限の切れた離席者を退室させて返す。もう片付いていたら ``None``。"""
    return presence.expire_away(room_id, user_id, time.time())


@database_sync_to_async
def find_alive_room(room_id: str) -> Room | None:
    """``room_id`` の続いているルーム（どのサービスのルームか分からないとき用）。"""
    return Room.objects.alive().filter(room_id=room_id).first()


@_redis_only
def refresh(user: Member) -> str:
    """他の接続が変えうる値を読み直す。ホストかどうかを ``user`` へ入れ、再生中の話を返す。

    在室情報が消えていたら ``presence.RoomLostError``。
    """
    user.is_host, part_id = presence.state(user.room_id, user.user_id)
    return part_id


@_redis_only
def apply_operation(
    room: Room, user: Member, operation: Operation, *, one_way: bool
) -> tuple[Outcome, int]:
    """再生操作をルームの再生状態へ当てる。``(結果, サーバー時刻 ms)``。

    ホストかどうかも同じ読み出しで確かめ、``user`` へ入れる。在室情報が消えていたら
    ``presence.RoomLostError``。

    このサービスの話の id として長すぎる ``part_id``（受信では、どのサービスでも収まる長さに
    切り詰めるだけ）は、ルームの話にも配る値にもしない。``Room.meta`` に保存できず、タイムライン
    だけが移ってしまう。
    """
    max_length = service_of(room).part_id_max_length

    def step(state: Playback | None, now_ms: int, is_host: bool) -> Outcome:
        if len(operation.part_id) > max_length:
            return Outcome(Status.REJECTED, state, "part_mismatch")
        return decide(state, operation, now_ms, is_host=is_host, one_way=one_way)

    outcome, now_ms, user.is_host = presence.update_playback(
        room.room_id, user.user_id, step
    )
    return outcome, now_ms


@_redis_only
def server_time() -> int:
    """サーバー時刻（ms）。タイムラインと同じ時計。"""
    return presence.server_time()


@_redis_only
def read_playback(room: Room) -> tuple[Playback | None, int]:
    """``(再生状態, サーバー時刻 ms)``。状態の無いルームでは ``None``。"""
    return presence.read_playback(room.room_id)


@_redis_only
def read_live_playback(room: Room) -> tuple[Playback | None, int]:
    """``read_playback`` と同じ。ルームが閉じていたら（在室情報が無い）``presence.RoomLostError``。"""
    return presence.read_playback(room.room_id, alive_required=True)


@database_sync_to_async
def follow_part(room: Room) -> None:
    """ルームの行の話（``Room.meta``。新しく入る人が飛ぶ先）を、今の再生状態の話に合わせる。

    話を移す操作は、別々の接続から続けて届く。行をロックしてから今の状態を読むので、書き込みの
    順が入れ替わっても、最後に残るのは最新の話になる。
    """
    with transaction.atomic():
        # 評価して初めてロックが掛かる。
        list(Room.objects.select_for_update().filter(pk=room.pk).values("pk"))
        state, _ = presence.read_playback(room.room_id)
        if state is None:
            return
        # 長すぎる話の id は、状態へ入る前に断っている（``apply_operation``）。
        room.meta = service_of(room).to_meta(state.part_id)
        # 接続ごとに持つ古い行で他のカラムを上書きしない。
        room.save(update_fields=["meta", "updated_at"])
        presence.set_part_id(room.room_id, state.part_id)
        _guarded(
            service_of(room),
            room.room_id,
            "fixed_room_follow_failed",
            lambda: fixed_rooms.follow_part(room, state),
        )


@_redis_only
def list_users(room: Room) -> list[User]:
    """在室者を入室順に返す。"""
    return [
        User.model_validate(member) for member in presence.list_members(room.room_id)
    ]


@_redis_only
def remove_user(room: Room, user: Member, conn: str) -> int | None:
    """退室させ、残った在室人数を返す。接続が再接続に取って代わられていたら ``None``。"""
    return presence.remove_member(room.room_id, user.user_id, conn)


@_redis_only
def room_exists(room: Room) -> bool:
    """ルームの在室情報がまだある（閉じていない · Redis から消えていない）か。"""
    return presence.room_exists(room.room_id)


@_redis_only
def count_users(room: Room) -> int:
    return presence.count_members(room.room_id)


@_redis_only
def ensure_host(room: Room) -> uuid.UUID | None:
    """ホストが在室していなければ決めて、その ``user_id`` を返す。いれば ``None``。"""
    return presence.ensure_host(room.room_id)


@_redis_only
def promote_next_host(room: Room) -> bool:
    """最も早く入室した（離席していない）在室者をホストにする。誰もいなければ ``False``。"""
    return presence.promote_next_host(room.room_id) is not None


def count_alive_users(service: Service | None = None) -> int:
    """続いているルームにいる参加者の数（spectate は含まない）。

    ``service`` のルームだけを数える。省略すると全サービスの合算。
    """
    rooms = Room.objects if service is None else service.rooms
    room_ids = list(rooms.alive().values_list("room_id", flat=True))
    return sum(presence.count_members_of(room_ids))


def close_room_now(room_id: object) -> bool:
    """ルームのリアクション · エフェクトを統計へ足し、ルームを論理削除して、在室情報を消す。

    もう閉じられていたら ``False``（ホストの削除と猶予後の削除が重なったときなど）。
    管理コマンドからも呼ぶ（同期）。ログは呼び出し側が残す。

    ルームの行をロックしてから数を読むので、終了が重なっても同じ分を 2 回足さない。
    途中で落ちたら統計への加算ごと巻き戻り、Redis の数は残る（次に閉じるときに足す）。
    """
    with transaction.atomic():
        rooms = Room.objects.alive().filter(room_id=room_id)
        locked = rooms.select_for_update().first()
        if locked is not None:
            service = service_of(locked)
            add_reaction_counts(service, presence.reaction_counts(room_id))
            _guarded(
                service,
                room_id,
                "effect_fold_failed",
                lambda: add_effect_counts(service, presence.effect_counts(room_id)),
            )
            _guarded(
                service,
                room_id,
                "entry_fold_failed",
                lambda: add_room_entries(
                    locked.room_id, presence.count_entries(room_id)
                ),
            )
            # 常設ルームの集まりなら、閉じる時点の話と位置をしおりに書く。
            _guarded(
                service,
                room_id,
                "fixed_room_fold_failed",
                lambda: fixed_rooms.session_closed(
                    locked, *presence.read_playback(room_id)
                ),
            )
            rooms.delete()
    presence.close_room(room_id)
    return locked is not None


def _guarded(
    service: Service, room_id: object, event: str, write: Callable[[], None]
) -> None:
    """ルームを閉じる · 話を移すのに付いてくる書き込み（``write``）をする。

    ルームで数えた分（エフェクト · 延べ人数）を DB へ移す · 常設ルームのしおりを書く、など。
    書けなくてもルームの処理は続ける（その分は捨てて ``event`` で記録する）。本番の migrate は
    新しい Pod が動き出した後に走る（Helm の post-upgrade hook）ので、書く先のテーブル
    （``DailyEffectStat`` · ``RoomEntryStat`` · ``FixedRoom``）がまだ無い間にも閉じるルームはある
    （``_count_entry`` と同じ）。
    """
    try:
        # 失敗しても、ルームを閉じる外側のトランザクションを壊さない。
        with transaction.atomic():
            write()
    except DatabaseError:
        logger.exception(
            "failed to write alongside closing a room or moving its episode",
            extra={"event": event, "service": service.key, "room_id": str(room_id)},
        )


@database_sync_to_async
def close_room(room: Room) -> bool:
    """ルームを閉じる。もう閉じられていたら ``False``。"""
    return close_room_now(room.room_id)


@database_sync_to_async
def close_room_if_empty(room_id: str) -> bool:
    """誰もいないままのルームだけを閉じる。閉じたら ``True``。"""
    if presence.count_members(room_id):
        return False
    return close_room_now(room_id)


@_redis_only
def count_reaction(room: Room, reaction_type: ReactionType) -> None:
    """押されたリアクションを数える。統計へ入るのはルームが終わったとき。"""
    # 日付は統計 API の期間の切り方と同じ settings の TIME_ZONE で切る。
    presence.count_reaction(room.room_id, timezone.localdate(), reaction_type.value)


@_redis_only
def count_effect(room: Room, effect_type: EffectType) -> None:
    """送られたエフェクトを数える。統計へ入るのはルームが終わったとき。"""
    presence.count_effect(room.room_id, timezone.localdate(), effect_type.value)


@database_sync_to_async
def load_setting(room: Room) -> RoomSetting:
    """ルーム設定を読み直す（接続ごとに持つ行は古いことがある）。行が消えていたら既定値。"""
    fields = Room.objects.filter(pk=room.pk).values(*_SETTING_FIELDS).first()
    return RoomSetting(**(fields or {}))


@database_sync_to_async
def save_setting(room: Room, setting: RoomSetting) -> None:
    # 接続ごとに持つ古い行で他のカラムを上書きしないよう、設定の列だけを更新する。
    Room.objects.filter(pk=room.pk).update(
        **setting.model_dump(include=set(_SETTING_FIELDS))
    )
