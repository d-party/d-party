"""接続の外（REST API · 管理画面 · 管理コマンド）からルームを閉じる。

接続の中（consumer）で閉じるときは、consumer が自分で ``room_deleted`` を配る。接続の外からは
チャンネルレイヤ越しに配る（``notify.py``）。
"""

import logging

from . import fixed_rooms
from .notify import notify_room_deleted
from .repository import close_room_now
lazy from .models import FixedRoom

logger = logging.getLogger(__name__)


def close_and_notify(room_id, *, service: str, reason: str) -> bool:
    """ホストの削除と同じようにルームを閉じ、まだつながっている人へ ``room_deleted`` を配る。

    ``room_closed``（``reason``）を記録する。もう閉じられていたら（ホストの削除や、別の実行と
    重なった）何もせず ``False``。
    """
    if not close_room_now(room_id):
        return False
    logger.info(
        "room closed",
        extra={
            "event": "room_closed",
            "service": service,
            "room_id": str(room_id),
            "reason": reason,
        },
    )
    notify_room_deleted(room_id, service=service)
    return True


def delete_fixed_room(fixed: FixedRoom) -> None:
    """常設ルームを履歴ごと消し、続いていた集まりを閉じて、そこにいた全員へ ``room_deleted`` を配る。

    オーナーの削除（REST API）と管理画面の削除の両方から呼ぶ。行を消すだけだと、集まりがふつうの
    ルームとして残り、いた人は常設ルームが消えたことを知らないまま見続ける。
    """
    live = fixed_rooms.delete(fixed)
    if live is not None:
        close_and_notify(
            live.room_id, service=live.service, reason="fixed_room_deleted"
        )
