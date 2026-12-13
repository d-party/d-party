"""入室数の集計。

入室（ルームの作成と参加）のたびに、そのサービスの日 × 時間帯の集計（``HourlyEntryStat``）へ
1 を足す。統計 API の利用者数はここから数える（在室者は Redis にしか持たないので、行としては
残らない。``presence.py``）。

ルームごとの延べ人数（管理画面に出す）は、ルームが続く間は Redis で数え、閉じるときに
``RoomEntryStat`` へ移す。

日付と時間帯は settings の TIME_ZONE で切る（統計 API の期間の切り方と同じ）。
"""

from collections import Counter
lazy import datetime
lazy import uuid

from django.db import IntegrityError, transaction
from django.db.models import F, Min, Sum
from django.utils import timezone

from .models import HourlyEntryStat, RoomEntryStat, Service


def record_entry(service: Service, at: datetime.datetime | None = None) -> None:
    """``at``（省略時は今）の入室を 1 件数える。"""
    local = timezone.localtime(at)
    slot = service.entry_stats.filter(date=local.date(), hour=local.hour)
    if slot.update(count=F("count") + 1):
        return
    try:
        # 行が無い時間帯の最初の入室。同時に入った別の接続が先に作ったら、一意制約で落ちる。
        with transaction.atomic():
            HourlyEntryStat.objects.create(
                service=service.key, date=local.date(), hour=local.hour, count=1
            )
    except IntegrityError:
        slot.update(count=F("count") + 1)


def add_room_entries(room_id: uuid.UUID, count: int) -> None:
    """閉じるルーム ``room_id`` に入った延べ人数 ``count`` を残す。

    ``count`` が 0（在室情報が消えていて分からない）なら何も残さない。管理画面で戻したルームを
    もう一度閉じたときは、前に残した分へ足す。
    """
    if not count:
        return
    stats = RoomEntryStat.objects.filter(room_id=room_id)
    if not stats.update(count=F("count") + count):
        RoomEntryStat.objects.create(room_id=room_id, count=count)


def entries_per_day(since: datetime.date | None = None) -> list[dict]:
    """``[{"day": date, "count": n}, ...]``。全サービスを合算した日ごとの入室数（日付順）。

    ``since`` 以降、省略時は全期間。入室の無い日は含まない。
    """
    rows = _since(since).values("date").annotate(total=Sum("count")).order_by("date")
    return [{"day": row["date"], "count": row["total"]} for row in rows]


def entries_total(since: datetime.date | None = None) -> int:
    """全サービスを合算した入室数。``since`` 以降、省略時は全期間。"""
    return _since(since).aggregate(total=Sum("count"))["total"] or 0


def entries_by_hour(since: datetime.date) -> tuple[Counter[int], datetime.date | None]:
    """``since`` 以降の時間帯（0〜23）ごとの入室数と、その期間で最初に入室があった日。

    全サービスの合算。入室が 1 件も無ければ日付は ``None``。
    """
    rows = _since(since)
    counts: Counter[int] = Counter()
    for row in rows.values("hour").annotate(total=Sum("count")):
        counts[row["hour"]] += row["total"]
    return counts, rows.aggregate(first=Min("date"))["first"]


def _since(since: datetime.date | None):
    rows = HourlyEntryStat.objects.all()
    return rows if since is None else rows.filter(date__gte=since)
