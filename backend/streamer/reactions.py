"""リアクションとエフェクトの集計。

押されたリアクション（既定の 5 種）とエフェクトは、ルームが続く間は Redis（``presence.py``）で
ルームごとに数え、ルームが終わった時点でそのサービスの日次 × 種別の集計（``DailyReactionStat`` ·
``DailyEffectStat``）へ足す。1 件ずつの行は持たない。統計が数えるのは足し終えた分だけで、続いている
ルームの分は、そのルームが終わってから（遅くとも作成の 48 時間後に）統計へ入る。
"""

from collections import Counter
lazy import datetime
lazy from collections.abc import Mapping

from django.db import IntegrityError, models, transaction
from django.db.models import F, Sum

from .models import DailyEffectStat, DailyReactionStat, Service


def _add_counts(
    model: type[models.Model],
    type_field: str,
    service: Service,
    counts: Mapping[tuple[datetime.date, str], int],
) -> None:
    """``(日付, 種別)`` ごとの件数を、``model`` の ``service`` の集計へ足す。"""
    stats = model._default_manager.filter(service=service.key)
    for (day, kind), count in counts.items():
        slot = stats.filter(date=day, **{type_field: kind})
        if slot.update(count=F("count") + count):
            continue
        try:
            # その日 × 種別の最初の分。別のルームの終了が先に作ったら、一意制約で落ちる。
            with transaction.atomic():
                model._default_manager.create(
                    service=service.key, date=day, count=count, **{type_field: kind}
                )
        except IntegrityError:
            slot.update(count=F("count") + count)


def _counts_by_type(
    model: type[models.Model], type_field: str, since: datetime.date | None
) -> Counter[str]:
    folded = model._default_manager.all()
    if since is not None:
        folded = folded.filter(date__gte=since)
    counts: Counter[str] = Counter()
    for row in folded.values(type_field).annotate(total=Sum("count")):
        counts[row[type_field]] += row["total"]
    return counts


def add_reaction_counts(
    service: Service, counts: Mapping[tuple[datetime.date, str], int]
) -> None:
    """``(日付, 種別)`` ごとのリアクションの件数を、``service`` の集計へ足す。"""
    _add_counts(DailyReactionStat, "reaction_type", service, counts)


def add_effect_counts(
    service: Service, counts: Mapping[tuple[datetime.date, str], int]
) -> None:
    """``(日付, 種類)`` ごとのエフェクトの件数を、``service`` の集計へ足す。"""
    _add_counts(DailyEffectStat, "effect_type", service, counts)


def reaction_counts_by_type(since: datetime.date | None = None) -> Counter[str]:
    """全サービスを合算した、種別（保存値。例 ``"S"``）ごとのリアクション数。

    ``since`` 以降、省略時は全期間。終わったルームの分だけを数える。
    """
    return _counts_by_type(DailyReactionStat, "reaction_type", since)


def effect_counts_by_type(since: datetime.date | None = None) -> Counter[str]:
    """全サービスを合算した、種類（例 ``"fireworks"``）ごとのエフェクト数。

    ``since`` 以降、省略時は全期間。終わったルームの分だけを数える。
    """
    return _counts_by_type(DailyEffectStat, "effect_type", since)
