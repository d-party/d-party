"""接続の外（管理コマンド · REST API）からルームの接続へ知らせる。"""

import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer

from .format import RoomSend, ServerMessage

logger = logging.getLogger(__name__)


def notify_room_deleted(room_id, *, service: str) -> None:
    """Tell the connections still in the room that it is gone (best effort).

    The database is already consistent at this point, so a channel layer
    failure (e.g. Redis unreachable) must not fail the run.
    """
    message = RoomSend(
        response=ServerMessage(message_type="room_deleted"),
        sender_channel_name="",
    )
    try:
        async_to_sync(get_channel_layer().group_send)(
            str(room_id), message.model_dump(mode="json")
        )
    except Exception:
        logger.exception(
            "failed to notify room %s of its deletion",
            room_id,
            extra={
                "event": "room_notify_failed",
                "service": service,
                "room_id": str(room_id),
            },
        )
