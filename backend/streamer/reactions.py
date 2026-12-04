"""リアクションの集計。

タップごとのリアクション（``AnimeReaction`` / ``DmmReaction``）は、ルームが終わった時点で
そのサービスの日次 × 種別の集計（``ReactionStat`` / ``DmmReactionStat``）へ畳み込み、
元の行は物理削除する。統計が数えるのは畳み込み済みの分だけで、続いているルームの
リアクションは、そのルームが終わってから（遅くとも作成の 48 時間後に）統計へ入る。
"""

from collections import Counter
lazy import datetime

from django.db import transaction
from django.db.models import Count, F, Sum
from django.db.models.functions import TruncDate

from .models import SERVICES, Service


def fold_room_reactions(room_id, *, service: Service) -> None:
    """ルームのリアクションを集計テーブルへ加算し、元の行を物理削除する。

    ``service`` はルームが属するサービス。既定を置かないのは、DMM TV のルームを
    dアニメストアの集計へ畳み込む呼び出しを型と実行時の両方で見つけるため。

    加算と削除を 1 トランザクションにして、途中で落ちても二重に数えない。ルームの行を
    ロックするので、同じルームの終了が重なっても（ホストの削除と猶予後の削除など）
    同じリアクションを 2 回数えない。
    """
    stat = service.reaction_stat
    with transaction.atomic():
        list(service.room.objects.select_for_update().filter(room_id=room_id))
        reactions = service.reaction.objects.filter(room_id=room_id)
        rows = (
            reactions.annotate(day=TruncDate("created_at"))
            .values("day", "reaction_type")
            .annotate(n=Count("reaction_id"))
        )
        for row in rows:
            _, created = stat.objects.get_or_create(
                date=row["day"],
                reaction_type=row["reaction_type"],
                defaults={"count": row["n"]},
            )
            if not created:
                stat.objects.filter(
                    date=row["day"], reaction_type=row["reaction_type"]
                ).update(count=F("count") + row["n"])
        reactions.delete(hard=True)


def reaction_counts_by_type(since: datetime.date | None = None) -> Counter[str]:
    """全サービスを合算した、種別（保存値。例 ``"S"``）ごとのリアクション数。

    ``since`` 以降、省略時は全期間。終わったルームの分（畳み込み済み）だけを数える。
    """
    counts: Counter[str] = Counter()
    for service in SERVICES:
        folded = service.reaction_stat.objects.all()
        if since is not None:
            folded = folded.filter(date__gte=since)
        for row in folded.values("reaction_type").annotate(total=Sum("count")):
            counts[row["reaction_type"]] += row["total"]
    return counts
