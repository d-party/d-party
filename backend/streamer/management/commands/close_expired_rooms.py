"""Force-close rooms that have outlived the maximum room lifetime.

A room normally ends when its host deletes it or when it stays empty past the
grace period. Rooms that miss both paths stay ``alive`` and keep counting as
active in the statistics, so this command closes every room created more than
``--hours`` ago (24 by default), whether or not anyone is still connected,
for every streaming service (dアニメストア and DMM TV).

It also closes the rooms whose presence (participants, host: Redis, see
``streamer/presence.py``) is gone, e.g. after Redis restarted: nobody can sync
in them any more, and the sessions a fixed room started from its bookmark
(``fixed_rooms.resume``) that nobody ever entered. Rooms younger than
``PRESENCE_GRACE`` are left alone.

Closing a room is the same as a host delete: the room's reactions and effects are
folded into its service's stats, the room is logically deleted, its presence
is removed, and ``room_deleted`` is pushed to whoever is still connected. Meant
to run from cron; safe to run repeatedly and concurrently.

Each closed room is logged as ``room_closed`` (reason ``expired``,
``presence_lost`` or ``unused``) like the rooms the consumer closes, and the run
ends with an ``expired_rooms_closed`` summary.
"""

import datetime
import logging

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError
from django.utils.timezone import now

from streamer import presence
from streamer.models import FixedRoom, Room
from streamer.notify import notify_room_deleted
from streamer.repository import close_room_now

logger = logging.getLogger(__name__)

DEFAULT_MAX_AGE_HOURS = 24
# 在室情報（Redis）は、ルームの行を作った直後に書く。作ったばかりのルームを、その合間に
# 「在室情報が無い」と見誤って閉じない。
PRESENCE_GRACE = datetime.timedelta(minutes=5)


class Command(BaseCommand):
    help = (
        "Force-close (logically delete) the rooms still alive "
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
        rooms = Room.objects.alive()
        expired = rooms.filter(created_at__lt=cutoff)
        closed = sum(
            _close_and_notify(room_id, service=service, reason="expired")
            for room_id, service in list(expired.values_list("room_id", "service"))
        )
        candidates = list(
            rooms.filter(created_at__gte=cutoff, created_at__lt=settled).values_list(
                "room_id", "service"
            )
        )
        # 在室情報が Redis から消えたルーム（Redis の再起動など）。もう誰も同期できない。
        lost = sum(
            _close_and_notify(room_id, service=service, reason="presence_lost")
            for room_id, service in candidates
            if not presence.room_exists(room_id)
        )
        # 固定ルームの「続きから」で作ったのに、誰も入らなかった集まり。
        sessions = _fixed_room_sessions()
        unused = sum(
            _close_and_notify(room_id, service=service, reason="unused")
            for room_id, service in candidates
            if room_id in sessions
            and presence.room_exists(room_id)
            and presence.count_entries(room_id) == 0
        )
        # stdout へ素のテキストを書かない（本番のログは 1 行 1 JSON）。
        logger.info(
            "closed %d room(s) older than %d hour(s), %d room(s) without presence "
            "and %d unused fixed room session(s)",
            closed,
            hours,
            lost,
            unused,
            extra={
                "event": "expired_rooms_closed",
                "rooms": closed,
                "hours": hours,
                "presence_lost": lost,
                "unused": unused,
            },
        )


def _fixed_room_sessions() -> set:
    """固定ルームの今の集まりの ``room_id``。固定ルームの表がまだ無い（migrate の前）なら空。"""
    try:
        return set(
            FixedRoom.objects.exclude(session=None).values_list("session_id", flat=True)
        )
    except DatabaseError:
        logger.exception(
            "failed to list the sessions of fixed rooms",
            extra={"event": "fixed_room_lookup_failed"},
        )
        return set()


def _close_and_notify(room_id, *, service: str, reason: str) -> bool:
    """Close the room like a host delete does. ``False`` if someone else closed it first
    (a host delete or another run of this command racing this one)."""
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
