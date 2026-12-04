"""ルーム・参加者・設定の保存。consumer（イベントループ）から ``await`` で呼ぶ。

ルームの行・ルーム設定・統計は PostgreSQL、在室情報（参加者・ホスト・再生中の話）は
Redis（``presence.py``）に持つ。再生操作のたびに読むのは Redis だけにする。

PostgreSQL に触る関数は ``database_sync_to_async``（DB 用の 1 本のスレッド）、Redis にしか
触らない関数は ``_redis_only``（スレッドプール）で包む。再生操作が DB のスレッドに並ばない。

サービス（dアニメストア / DMM TV）ごとにテーブルが分かれている。ルームを受け取る関数は
そのルームのサービスで、受け取らない関数は ``service`` 引数のサービスで動く。
"""

import logging
import uuid

from asgiref.sync import sync_to_async
from channels.db import database_sync_to_async
from django.db import DatabaseError, transaction
from django.utils import timezone

from . import presence
from .entries import record_entry
from .format import RoomSetting, User
from .models import SERVICES, BaseRoom, ReactionType, Service
from .presence import Member
from .reactions import add_reaction_counts
from .util import is_valid_uuid

logger = logging.getLogger(__name__)

_SETTING_FIELDS = ("one_way", "owner_leave_delete", "disable_reaction")

# Redis のクライアントはスレッドをまたいで使える。DB の接続の後始末も要らない。
_redis_only = sync_to_async(thread_sensitive=False)


def _service_of(room: BaseRoom) -> Service:
    return next(service for service in SERVICES if isinstance(room, service.room))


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
def create_room(
    service: Service, *, part_id: str, title: str, user_name: str, user_icon: str
) -> tuple[BaseRoom, Member]:
    """ルームと既定値の設定を作り、作った人をホストとして入室させる。"""
    with transaction.atomic():
        room = service.room.objects.create(part_id=part_id, title=title)
        service.setting.objects.create(room=room)  # type: ignore[misc]
    # ここで落ちると在室情報の無いルームが残るが、close_expired_rooms が閉じる。
    presence.open_room(room.room_id, part_id)
    host = _enter(room, user_name=user_name, user_icon=user_icon, is_host=True)
    _count_entry(service)
    return room, host


def _enter(
    room: BaseRoom, *, user_name: str, user_icon: str, is_host: bool = False
) -> Member:
    member = Member(
        room_id=room.room_id,
        user_id=uuid.uuid4(),
        user_name=user_name,
        user_icon=user_icon,
        is_host=is_host,
    )
    presence.add_member(member)
    return member


@database_sync_to_async
def get_alive_room(service: Service, room_id: object) -> BaseRoom | None:
    """入室・観覧できるルーム。在室情報が消えていたら ``presence.RoomLostError``。"""
    if not is_valid_uuid(room_id):
        return None
    room = service.room.objects.alive().filter(room_id=room_id).first()
    if room is not None and not presence.room_exists(room.room_id):
        raise presence.RoomLostError(room)
    return room


@database_sync_to_async
def add_user(room: BaseRoom, *, user_name: str, user_icon: str) -> Member:
    member = _enter(room, user_name=user_name, user_icon=user_icon)
    _count_entry(_service_of(room))
    return member


@_redis_only
def refresh(user: Member, room: BaseRoom | None = None) -> None:
    """他の接続が変えうる値（ホスト委譲・再生中の話）を読み直す。

    在室情報が消えていたら ``presence.RoomLostError``。
    """
    user.is_host, part_id = presence.state(user.room_id, user.user_id)
    if room is not None:
        room.part_id = part_id


@database_sync_to_async
def update_part_id(room: BaseRoom, part_id: str) -> None:
    """ホストが次の話へ進んだら更新する。新しく入る人はこの話へ飛ぶ。"""
    room.part_id = part_id
    # 接続ごとに持つ古い行で他のカラムを上書きしない。
    room.save(update_fields=["part_id", "updated_at"])
    presence.set_part_id(room.room_id, part_id)


@_redis_only
def list_users(room: BaseRoom) -> list[User]:
    """在室者を入室順に返す。"""
    return [
        User.model_validate(member) for member in presence.list_members(room.room_id)
    ]


@_redis_only
def remove_user(room: BaseRoom, user: Member) -> int:
    """退室させ、残った在室人数を返す。"""
    return presence.remove_member(room.room_id, user.user_id)


@_redis_only
def promote_next_host(room: BaseRoom) -> bool:
    """最も早く入室した在室者をホストにする。誰もいなければ ``False``。"""
    return presence.promote_next_host(room.room_id) is not None


def count_alive_users(service: Service) -> int:
    """``service`` の、続いているルームにいる参加者の数（spectate は含まない）。"""
    room_ids = list(service.room.objects.alive().values_list("room_id", flat=True))
    return sum(presence.count_members_of(room_ids))


def close_room_now(service: Service, room_id: object) -> bool:
    """ルームのリアクションを統計へ足し、ルームを論理削除して、在室情報を消す。

    もう閉じられていたら ``False``（ホストの削除と猶予後の削除が重なったときなど）。
    管理コマンドからも呼ぶ（同期）。ログは呼び出し側が残す。

    ルームの行をロックしてから数を読むので、終了が重なっても同じリアクションを 2 回足さない。
    途中で落ちたら統計への加算ごと巻き戻り、Redis の数は残る（次に閉じるときに足す）。
    """
    with transaction.atomic():
        rooms = service.room.objects.alive().filter(room_id=room_id)
        closed = bool(list(rooms.select_for_update()))
        if closed:
            add_reaction_counts(service, presence.reaction_counts(room_id))
            rooms.delete()
    presence.close_room(room_id)
    return closed


@database_sync_to_async
def close_room(room: BaseRoom) -> bool:
    """ルームを閉じる。もう閉じられていたら ``False``。"""
    return close_room_now(_service_of(room), room.room_id)


@database_sync_to_async
def close_room_if_empty(service: Service, room_id: str) -> bool:
    """誰もいないままのルームだけを閉じる。閉じたら ``True``。"""
    if presence.count_members(room_id):
        return False
    return close_room_now(service, room_id)


@_redis_only
def count_reaction(room: BaseRoom, reaction_type: ReactionType) -> None:
    """押されたリアクションを数える。統計へ入るのはルームが終わったとき。"""
    # 日付は統計 API の期間の切り方と同じ settings の TIME_ZONE で切る。
    presence.count_reaction(room.room_id, timezone.localdate(), reaction_type.value)


@database_sync_to_async
def load_setting(room: BaseRoom) -> RoomSetting:
    """設定の行が無いルーム（古いデータ）では既定値を返す。"""
    # ``room`` は具象の Setting / DmmSetting が宣言するので、抽象 BaseSetting 越しでは
    # django-stubs が解決できない。
    setting = _service_of(room).setting.objects.filter(room=room).first()  # type: ignore[misc]
    if setting is None:
        return RoomSetting()
    return RoomSetting.model_validate(setting, from_attributes=True)


@database_sync_to_async
def save_setting(room: BaseRoom, setting: RoomSetting) -> None:
    _service_of(room).setting.objects.update_or_create(  # type: ignore[misc]
        room=room, defaults=setting.model_dump(include=set(_SETTING_FIELDS))
    )
