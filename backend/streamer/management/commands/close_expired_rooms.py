"""Force-close rooms that have outlived the maximum room lifetime.

A room normally ends when its host deletes it or when it stays empty past the
grace period. Rooms that miss both paths stay ``alive`` and keep counting as
active in the statistics, so this command closes every room created more than
``--hours`` ago (48 by default), whether or not anyone is still connected,
for every streaming service in ``SERVICES`` (dアニメストア and DMM TV).

It also closes the rooms whose presence (participants, host: Redis, see
``streamer/presence.py``) is gone, e.g. after Redis restarted: nobody can sync
in them any more. Rooms younger than ``PRESENCE_GRACE`` are left alone.

Closing a room is the same as a host delete: the room's reactions are folded
into its service's reaction stats, the room is logically deleted, its presence
is removed, and ``room_deleted`` is pushed to whoever is still connected. Meant
to run from cron; safe to run repeatedly and concurrently.

Each closed room is logged as ``room_closed`` (reason ``expired`` or
``presence_lost``) like the rooms the consumer closes, and the run ends with an
``expired_rooms_closed`` summary.
"""

import datetime
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.core.management.base import BaseCommand, CommandError
from django.utils.timezone import now

from streamer import presence
from streamer.format import RoomSend, ServerMessage
from streamer.models import SERVICES, Service
from streamer.repository import close_room_now

logger = logging.getLogger(__name__)

DEFAULT_MAX_AGE_HOURS = 48
# 在室情報（Redis）は、ルームの行を作った直後に書く。作ったばかりのルームを、その合間に
# 「在室情報が無い」と見誤って閉じない。
PRESENCE_GRACE = datetime.timedelta(minutes=5)


def close_room(room_id, *, service: Service) -> bool:
    """Fold reactions, logically delete the room of ``service`` and drop its presence.

    Returns ``False`` if the room was already closed by someone else (a host
    delete or another run of this command racing this one).
    """
    return close_room_now(service, room_id)


def notify_room_deleted(room_id, *, service: Service) -> None:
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
                "service": service.key,
                "room_id": str(room_id),
            },
        )


class Command(BaseCommand):
    help = (
        "Force-close (logically delete) the rooms of every service still alive "
        "after the maximum room lifetime, and the rooms whose presence is gone."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--hours",
            type=int,
            default=DEFAULT_MAX_AGE_HOURS,
            help="Close rooms created more than this many hours ago "
            f"(default: {DEFAULT_MAX_AGE_HOURS}).",
        )

    def handle(self, *args, **options):
        hours = options["hours"]
        if hours < 1:
            raise CommandError("--hours must be 1 or greater")
        cutoff = now() - datetime.timedelta(hours=hours)
        settled = now() - PRESENCE_GRACE
        closed = lost = 0
        for service in SERVICES:
            rooms = service.room.objects.alive()
            expired = list(
                rooms.filter(created_at__lt=cutoff).values_list("room_id", flat=True)
            )
            closed += sum(
                _close_and_notify(room_id, service=service, reason="expired")
                for room_id in expired
            )
            # 在室情報が Redis から消えたルーム（Redis の再起動など）。もう誰も同期できない。
            candidates = rooms.filter(created_at__gte=cutoff, created_at__lt=settled)
            lost += sum(
                _close_and_notify(room_id, service=service, reason="presence_lost")
                for room_id in candidates.values_list("room_id", flat=True)
                if not presence.room_exists(room_id)
            )
        # stdout へ素のテキストを書かない（本番のログは 1 行 1 JSON）。
        logger.info(
            "closed %d room(s) older than %d hour(s) and %d room(s) without presence",
            closed,
            hours,
            lost,
            extra={
                "event": "expired_rooms_closed",
                "rooms": closed,
                "hours": hours,
                "presence_lost": lost,
            },
        )


def _close_and_notify(room_id, *, service: Service, reason: str) -> bool:
    if not close_room(room_id, service=service):
        return False
    logger.info(
        "room closed",
        extra={
            "event": "room_closed",
            "service": service.key,
            "room_id": str(room_id),
            "reason": reason,
        },
    )
    notify_room_deleted(room_id, service=service)
    return True
