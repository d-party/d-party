"""リアクションの集計。

押されたリアクションは、ルームが続く間は Redis（``presence.py``）でルームごとに数え、ルームが
終わった時点でそのサービスの日次 × 種別の集計（``DailyReactionStat``）へ足す。
1 件ずつの行は持たない。統計が数えるのは足し終えた分だけで、続いているルームのリアクションは、
そのルームが終わってから（遅くとも作成の 48 時間後に）統計へ入る。
"""

from collections import Counter
lazy import datetime
lazy from collections.abc import Mapping

from django.db import IntegrityError, transaction
from django.db.models import F, Sum

from .models import DailyReactionStat, Service


def add_reaction_counts(
    service: Service, counts: Mapping[tuple[datetime.date, str], int]
) -> None:
    """``(日付, 種別)`` ごとの件数を、``service`` の集計へ足す。"""
    for (day, reaction_type), count in counts.items():
        slot = service.reaction_stats.filter(date=day, reaction_type=reaction_type)
        if slot.update(count=F("count") + count):
            continue
        try:
            # その日 × 種別の最初の分。別のルームの終了が先に作ったら、一意制約で落ちる。
            with transaction.atomic():
                DailyReactionStat.objects.create(
                    service=service.key,
                    date=day,
                    reaction_type=reaction_type,
                    count=count,
                )
        except IntegrityError:
            slot.update(count=F("count") + count)


def reaction_counts_by_type(since: datetime.date | None = None) -> Counter[str]:
    """全サービスを合算した、種別（保存値。例 ``"S"``）ごとのリアクション数。

    ``since`` 以降、省略時は全期間。終わったルームの分だけを数える。
    """
    folded = DailyReactionStat.objects.all()
    if since is not None:
        folded = folded.filter(date__gte=since)
    counts: Counter[str] = Counter()
    for row in folded.values("reaction_type").annotate(total=Sum("count")):
        counts[row["reaction_type"]] += row["total"]
    return counts
