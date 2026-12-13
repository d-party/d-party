"""接続の外（REST API · 管理画面 · 管理コマンド）からルームを閉じる。

接続の中（consumer）で閉じるときは、consumer が自分で ``room_deleted`` を配る。接続の外からは
チャンネルレイヤ越しに配る（``notify.py``）。
"""

import logging

from django.db import transaction

from . import fixed_rooms, presence
from .models import FixedRoom
from .notify import notify_room_deleted
from .repository import close_room_now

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


def rotate_fixed_room(fixed: FixedRoom) -> FixedRoom:
    """常設ルームの URL（コード）を再発行し、続いていた集まりを閉じて、そこにいた全員へ ``room_deleted`` を配る。

    集まりを続けると、集まりの ``room_id`` を控えていた人（締め出したい、前の URL を知っている人）が
    ``room_id`` で入り直し、入室の応答で新しいコードを受け取れてしまう。

    2 段で行う。

    1. 常設ルームの行をロックし、コードを変え、集まりとの結び付きを外す（しおりにその時点の話と位置を書く。
       閉じるときと同じ ``session_closed``）。1 つのトランザクションなので、前の URL で「続きから」· 読み込みは
       させず（どちらも行のロックを待つ）、外した後の集まりからは新しいコードを引けない。ルームの行はロックしない
       （ルームを閉じる処理は ルーム → 常設ルーム の順にロックするので、逆の順で待ち合わない）。
    2. 集まりを、ほかの経路と同じく閉じて知らせる（``close_and_notify``。自分のトランザクションで閉じてから
       Redis を消す）。もう結び付いていないので、しおりは 1 で書いたもののまま。

    返すのは読み直した常設ルーム（しおり · 状態が新しい）。
    """
    with transaction.atomic():
        locked = (
            FixedRoom.objects.select_for_update(of=("self",))
            .select_related("session")
            .get(pk=fixed.pk)
        )
        live = fixed_rooms.live_session(locked)
        if live is not None:
            # ``locked`` とは別に行を読み直して書く（同じトランザクションなのでロックは持っている）。
            fixed_rooms.session_closed(live, *presence.read_playback(live.room_id))
        # コードだけを書く（``update_fields``）ので、上で書いたしおり · 結び付きは上書きしない。
        fixed_rooms.rotate(locked)
    if live is not None:
        close_and_notify(
            live.room_id, service=live.service, reason="fixed_room_rotated"
        )
    return FixedRoom.objects.select_related("session").get(pk=fixed.pk)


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
