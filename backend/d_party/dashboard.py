"""管理画面トップのコールバック（``settings.UNFOLD`` から参照）。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from django.conf import settings
from django.db import DatabaseError
from django.utils.timezone import localdate

from streamer import repository
from streamer.models import SERVICES, EffectType, FixedRoom, ReactionType, Room
from streamer.reactions import effect_counts_by_type, reaction_counts_by_type

if TYPE_CHECKING:
    from collections import Counter
    from collections.abc import Callable, Iterable

    from streamer.models import Service


def environment_callback(request):
    """右上に表示する環境バッジ ``[ラベル, 色]`` を返す。

    ラベルには動いている版（``settings.APP_VERSION``）を添える。
    色は unfold のラベル種別（``success`` / ``warning`` / ``danger`` / ``info``）。
    """
    version = f"v{settings.APP_VERSION}"
    if settings.DEBUG:
        return [f"Development · {version}", "warning"]
    return [f"Production · {version}", "danger"]


def _breakdown(counts: Counter[str], choices: Iterable[tuple[str, str]]):
    """``(保存値, 表示名)`` ごとの件数を、多い順の内訳と合計にして返す。

    ``choices`` に無い値（一覧から外した種類の過去の分）は、内訳にも合計にも入れない
    （割合の合計を 100% にする）。
    """
    rows = [(label, counts[value]) for value, label in choices]
    total = sum(count for _, count in rows)
    breakdown = [
        {
            "label": label,
            "count": count,
            "percent": round(count / total * 100) if total else 0,
        }
        for label, count in sorted(rows, key=lambda row: row[1], reverse=True)
    ]
    return breakdown, total


def _reaction_breakdown():
    """種別ごとの累計リアクション数を、多い順の内訳と合計にして返す。"""
    return _breakdown(reaction_counts_by_type(), ReactionType.choices)


def _effect_breakdown():
    """種類ごとの累計エフェクト数を、多い順の内訳と合計にして返す。

    表示名はリアクションの内訳に揃えて、保存値（``"fireworks"`` など）のまま出す。
    """
    return _breakdown(
        effect_counts_by_type(), [(value, value) for value in EffectType.values]
    )


def _count_services(count: Callable[[Service], int]) -> tuple[int, str]:
    """全サービスの合計と、``"dアニメストア 3 · DMM TV 1"`` の形のサービス別の内訳を返す。"""
    counts = [(service.label, count(service)) for service in SERVICES]
    total = sum(n for _, n in counts)
    breakdown = " · ".join(f"{label} {n:,}" for label, n in counts)
    return total, breakdown


def _fixed_room_sessions() -> int | None:
    """続いているルームのうち、常設ルームの集まりの数。表がまだ無い（migrate の前）なら ``None``。

    本番の migrate は新しい Pod が動き出した後に走るので、その間もトップページを開けるようにする。
    """
    try:
        return FixedRoom.objects.filter(session__in=Room.objects.alive()).count()
    except DatabaseError:
        return None


def dashboard_callback(request, context):
    """トップページへ KPI カードと、リアクション · エフェクトの種類ごとの累計を追加する。

    ルーム・ユーザーの数は全サービス（``SERVICES``）の合計で、説明にサービス別の内訳を出す。
    """
    today = localdate()

    alive_rooms, alive_rooms_by_service = _count_services(
        lambda service: service.rooms.alive().count()
    )
    fixed_sessions = _fixed_room_sessions()
    if fixed_sessions is not None:
        alive_rooms_by_service += f" · うち常設ルーム {fixed_sessions:,}"
    alive_users, alive_users_by_service = _count_services(repository.count_alive_users)
    rooms_today, rooms_today_by_service = _count_services(
        lambda service: service.rooms.filter(created_at__date=today).count()
    )

    reaction_breakdown, total_reactions = _reaction_breakdown()
    effect_breakdown, _ = _effect_breakdown()

    context.update(
        {
            "dp_cards": [
                {
                    "title": "アクティブなルーム",
                    "value": alive_rooms,
                    "icon": "meeting_room",
                    "description": f"現在 alive な視聴ルーム（{alive_rooms_by_service}）",
                },
                {
                    "title": "接続中ユーザー",
                    "value": alive_users,
                    "icon": "group",
                    "description": f"続いているルームの在室者（{alive_users_by_service}）",
                },
                {
                    "title": "本日作成ルーム",
                    "value": rooms_today,
                    "icon": "today",
                    "description": (
                        f"論理削除済みを含む本日の作成数（{rooms_today_by_service}）"
                    ),
                },
                {
                    "title": "累計リアクション",
                    "value": f"{total_reactions:,}",
                    "icon": "favorite",
                    "description": "全サービスの、終了したルームの集計",
                },
            ],
            "dp_breakdowns": [
                {"title": "リアクション（累計）", "rows": reaction_breakdown},
                {"title": "エフェクト（累計）", "rows": effect_breakdown},
            ],
        }
    )
    return context
