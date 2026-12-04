"""入室数の集計。

入室（ルームの作成と参加）のたびに、そのサービスの日 × 時間帯の集計（``EntryStat`` /
``DmmEntryStat``）へ 1 を足す。統計 API の利用者数はここから数える（在室者は Redis にしか
持たないので、行としては残らない。``presence.py``）。

日付と時間帯は settings の TIME_ZONE で切る（統計 API の期間の切り方と同じ）。
"""

from collections import Counter
lazy import datetime

from django.db import IntegrityError, transaction
from django.db.models import F, Min, Sum
from django.utils import timezone

from .models import SERVICES, Service


def record_entry(service: Service, at: datetime.datetime | None = None) -> None:
    """``at``（省略時は今）の入室を 1 件数える。"""
    local = timezone.localtime(at)
    slot = service.entry_stat.objects.filter(date=local.date(), hour=local.hour)
    if slot.update(count=F("count") + 1):
        return
    try:
        # 行が無い時間帯の最初の入室。同時に入った別の接続が先に作ったら、一意制約で落ちる。
        with transaction.atomic():
            service.entry_stat.objects.create(
                date=local.date(), hour=local.hour, count=1
            )
    except IntegrityError:
        slot.update(count=F("count") + 1)


def entries_per_day(since: datetime.date | None = None) -> list[dict]:
    """``[{"day": date, "count": n}, ...]``。全サービスを合算した日ごとの入室数（日付順）。

    ``since`` 以降、省略時は全期間。入室の無い日は含まない。
    """
    merged: Counter[datetime.date] = Counter()
    for service in SERVICES:
        for row in _since(service, since).values("date").annotate(total=Sum("count")):
            merged[row["date"]] += row["total"]
    return [{"day": day, "count": merged[day]} for day in sorted(merged)]


def entries_total(since: datetime.date | None = None) -> int:
    """全サービスを合算した入室数。``since`` 以降、省略時は全期間。"""
    return sum(
        _since(service, since).aggregate(total=Sum("count"))["total"] or 0
        for service in SERVICES
    )


def entries_by_hour(since: datetime.date) -> tuple[Counter[int], datetime.date | None]:
    """``since`` 以降の時間帯（0〜23）ごとの入室数と、その期間で最初に入室があった日。

    全サービスの合算。入室が 1 件も無ければ日付は ``None``。
    """
    counts: Counter[int] = Counter()
    firsts = []
    for service in SERVICES:
        rows = _since(service, since)
        first = rows.aggregate(first=Min("date"))["first"]
        if first is None:
            continue
        firsts.append(first)
        for row in rows.values("hour").annotate(total=Sum("count")):
            counts[row["hour"]] += row["total"]
    return counts, min(firsts, default=None)


def _since(service: Service, since: datetime.date | None):
    rows = service.entry_stat.objects.all()
    return rows if since is None else rows.filter(date__gte=since)
