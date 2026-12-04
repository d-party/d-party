"""Reap stale "alive" rooms left behind by an ungraceful shutdown.

Covers every streaming service in ``SERVICES`` (dアニメストア and DMM TV).

On a hard crash ``disconnect`` never runs, so room rows stay ``alive``.
``updated_at`` is not a heartbeat (it only moves when a row is saved), so the
command assumes sessions do not outlast ``STALE_AFTER`` and closes only rows
older than that, which leaves the live sessions of other replicas alone. Safe
to run on every start.

Stale rooms are closed the way a room normally ends: their reactions are folded
into their service's reaction stats first (otherwise they would drop out of the
statistics) and their presence in Redis is removed.

Each closed room is logged as ``room_closed`` (reason ``stale``) like the rooms
the consumer closes, and the run ends with a ``stale_sessions_closed`` summary.
"""

import datetime
import logging

from django.core.management.base import BaseCommand
from django.utils.timezone import now

from streamer.models import SERVICES
from streamer.repository import close_room_now

logger = logging.getLogger(__name__)

STALE_AFTER = datetime.timedelta(days=1)


class Command(BaseCommand):
    help = (
        "Logically delete the rooms of every service still marked alive whose "
        "updated_at is older than the staleness threshold (leftover ghosts)."
    )

    def handle(self, *args, **options):
        cutoff = now() - STALE_AFTER
        room_count = 0
        for service in SERVICES:
            room_ids = list(
                service.room.objects.alive()
                .filter(updated_at__lt=cutoff)
                .values_list("room_id", flat=True)
            )
            for room_id in room_ids:
                if not close_room_now(service, room_id):
                    continue
                room_count += 1
                logger.info(
                    "room closed",
                    extra={
                        "event": "room_closed",
                        "service": service.key,
                        "room_id": str(room_id),
                        "reason": "stale",
                    },
                )
        # stdout へ素のテキストを書かない（本番のログは 1 行 1 JSON）。
        logger.info(
            "closed %d stale room(s)",
            room_count,
            extra={"event": "stale_sessions_closed", "rooms": room_count},
        )
