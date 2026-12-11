"""WebSocket の action の流量制限（接続ごとのトークンバケット）。

ルームへ配る action は、1 人の送信が在室者の数だけ増える（N 人のルームなら N-1 接続へ
配られ、``host_send`` なら受け取る側が 1 回ずつ Redis を読む）。拡張機能が普通に送る量
（ハートビートは 5 秒に 1 回、リアクションは押した分だけ）より十分に大きい上限を付け、
超えた分は黙って捨てる（接続は切らない。正規のクライアントが一瞬超えても入り直しにならない）。
"""

import time
from dataclasses import dataclass
lazy from collections.abc import Callable


@dataclass(frozen=True)
class Rate:
    """``burst`` 回まで続けて受け付け、その後は 1 秒に ``per_second`` 回まで。"""

    burst: int
    per_second: float


# action ごとの上限。ここに無い action（create / join / leave / delete_room など、
# 1 接続で 1 回しか意味を持たないもの）は制限しない。
ACTION_RATES: dict[str, Rate] = {
    # シーク中は seeked が続けて出る。ハートビート（5 秒ごと）を足しても余る。
    "video_operation": Rate(burst=20, per_second=5),
    "operation_notification": Rate(burst=20, per_second=5),
    # ボタンを連打しても、他の人の画面に流れる量はこれで頭打ちにする。
    "reaction": Rate(burst=10, per_second=5),
    # 全員の画面を数秒おおうので、リアクションよりずっと絞る。拡張機能は送った後 5 秒は
    # 押せなくしている（``EFFECT_COOLDOWN_MS``）ので、普通に使えば超えない。
    "effect": Rate(burst=2, per_second=0.2),
    # 新しい版の拡張機能は、配信の取りこぼしに気付いたとき（5 秒に 1 回まで）と DMM TV でミュートを
    # 戻したときに送る。旧版は入室 · シンクのボタン · 一方通行で操作を弾かれたときに送る。
    "sync_request": Rate(burst=5, per_second=0.5),
    # ホストが各ゲストの sync_request に 1 回ずつ答える（ゲスト側の上限で抑えられる）。
    "sync_response": Rate(burst=30, per_second=5),
    "user_list": Rate(burst=5, per_second=1),
    # 入室直後に続けて数回、その後は 30 秒に 1 回（時計の差の見積もり）。
    "ping": Rate(burst=10, per_second=1),
    "update_setting": Rate(burst=10, per_second=2),
}


class TokenBucket:
    """``Rate`` を守るトークンバケット。1 つの接続（イベントループ）からだけ使う。"""

    def __init__(self, rate: Rate, clock: Callable[[], float] = time.monotonic) -> None:
        self._rate = rate
        self._clock = clock
        self._tokens = float(rate.burst)
        self._updated = clock()

    def take(self) -> bool:
        """1 回分を使えれば ``True``。足りなければ ``False``（減らさない）。"""
        now = self._clock()
        self._tokens = min(
            float(self._rate.burst),
            self._tokens + (now - self._updated) * self._rate.per_second,
        )
        self._updated = now
        if self._tokens < 1:
            return False
        self._tokens -= 1
        return True


class ActionThrottle:
    """1 接続ぶんの、action ごとのバケット。"""

    def __init__(
        self,
        rates: dict[str, Rate] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._buckets = {
            name: TokenBucket(rate, clock)
            for name, rate in (ACTION_RATES if rates is None else rates).items()
        }

    def allow(self, action: str) -> bool:
        bucket = self._buckets.get(action)
        return bucket is None or bucket.take()
