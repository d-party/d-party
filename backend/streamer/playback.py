"""ルームの再生状態（タイムライン）と、操作をそこへ当てる規則。

同期の基準は、ホストのプレイヤーではなくサーバーが持つタイムライン。状態は
``(位置, 停止中か, 速度, 話, 基準時刻)`` で、再生中の位置は ``位置 + 経過時間 × 速度`` で決まる。
状態が変わるたびに ``rev`` を 1 増やし、クライアントは ``rev`` が大きい状態だけを当てる
（届く順が入れ替わっても、重複しても、全員が同じ状態に落ち着く）。

ここは Redis も Django も触らない（``presence.update_playback`` が WATCH の中で呼ぶ）。
同じ規則を拡張機能のテストが写して使うので（``extension/tests/sync/fakeServer.mjs``）、
変えたら ``testdata/playback_cases.json`` に場合を足して両側で確かめる。
"""

import json
import math
from dataclasses import asdict, dataclass, replace
from enum import StrEnum

# 再生・停止の切り替えで、操作した人の位置をルームの位置にする範囲（秒）。これより離れた人
# （同期が外れている人）が押しても、ルームの位置は動かさない。
ADOPT_TOLERANCE = 1.0
# シークが今の位置と変わらないとみなす範囲（秒）。操作を当てた反響として届いたシークは、ここで捨てる。
# 拡張機能が「自分のシーク」とみなす閾値（``SEEK_DETECT_*``）より小さくする。
SEEK_NOOP_PLAYING = 0.5
SEEK_NOOP_PAUSED = 0.05
# 動画を最後まで再生し終えた報告（``ended``）で、タイムラインをその終わりで止める範囲（秒）。
# タイムラインが終わりのここまで手前に来ていれば止める。先に行きすぎた人の報告では止めない
# （ほかの人が見終える前に止めてしまう）。
END_TOLERANCE = 1.0
# 旧版のホストのハートビートが、タイムラインからこれ以上ずれていたら合わせ直す（秒）。
LEGACY_SYNC_TOLERANCE = 0.5
# 状態が変わった直後の旧版のハートビートは、変わる前に送られたものかもしれないので捨てる（ms）。
LEGACY_SYNC_QUIET_MS = 2000
# クライアントが付けてくる採取時刻（``at``）を信じる範囲（ms）。サーバーの処理が遅れても
# タイムラインがずれないよう、過去には広く取る。未来は時計の見積もりの誤差の分だけ。
MAX_SAMPLE_AGE_MS = 10_000
MAX_SAMPLE_AHEAD_MS = 500
# Chrome が受け付ける playbackRate の上限。
MAX_RATE = 16.0
# 位置の上限（秒）。有限でも桁外れの値をタイムラインに入れない。
MAX_TIME = 7 * 24 * 60 * 60.0

# 話を移す操作（dアニメストアの「次の話」など）。状態は変えず、同じ話にいる人へ配るだけ。
# 移った先は、移り終えた人の ``loaded`` で決まる。
NAV_HINTS = frozenset({"next", "prev", "next_thumbnail", "prev_thumbnail"})


class Status(StrEnum):
    """操作の結果。"""

    # 状態を変えた（``rev`` が増えた）。
    APPLIED = "applied"
    # 状態は変えないが、ほかの参加者へ配る（話を移す操作 · ハートビート · 旧版の知らない操作）。
    RELAY = "relay"
    # 今の状態と同じ。配らない。
    NOOP = "noop"
    # 受け付けない。配らない。
    REJECTED = "rejected"


@dataclass(frozen=True)
class Playback:
    """ルームの再生状態。``at``（サーバー時刻 ms）の時点で ``time``（秒）にいる。"""

    rev: int
    part_id: str
    time: float
    paused: bool
    rate: float
    at: int
    title: str = ""
    # ``rev`` が最後に進んだサーバー時刻（ms）。``at`` は操作した人が状態を採った時刻の見積もりで、
    # 届くのが遅れた操作では何秒も前になる。配信には載せない。
    changed: int = 0

    def position(self, now_ms: int) -> float:
        """``now_ms`` の時点の位置（秒）。``at`` より前なら ``time`` のまま。"""
        if self.paused:
            return self.time
        return self.time + max(0, now_ms - self.at) / 1000 * self.rate

    def dumps(self) -> str:
        return json.dumps(asdict(self), ensure_ascii=False)

    @classmethod
    def loads(cls, raw: str | None) -> Playback | None:
        return None if raw is None else cls(**json.loads(raw))


@dataclass(frozen=True)
class Operation:
    """クライアントから届いた操作。値は検証済み（``format.VideoOperationRequest``）。"""

    kind: str
    part_id: str
    time: float
    paused: bool
    rate: float
    # 状態を採った時刻の、クライアントによる見積もり（サーバー時刻 ms）。無ければ届いた時刻。
    at: int | None = None
    # クライアントが当て終えていた ``rev``。``None`` は旧版（タイムラインを知らない）。
    base_rev: int | None = None
    # ``loaded`` で話を移したとき、移る前にいた話。
    from_part_id: str | None = None
    title: str | None = None

    @property
    def legacy(self) -> bool:
        return self.base_rev is None


@dataclass(frozen=True)
class Outcome:
    status: Status
    # 操作を当てた後の状態（変えなかったら今の状態）。まだ無ければ ``None``。
    state: Playback | None
    reason: str = ""
    # ``state`` を保存するか（``rev`` を変えない題名だけの更新もある）。
    store: bool = False
    part_changed: bool = False


def clean_time(value: float) -> float:
    return min(max(value, 0.0), MAX_TIME)


def clean_rate(value: object) -> float:
    """再生速度。数として読めない・範囲外なら等速。"""
    try:
        rate = float(value)  # type: ignore[arg-type]
    except TypeError, ValueError:
        return 1.0
    return rate if math.isfinite(rate) and 0 < rate <= MAX_RATE else 1.0


def _sample_time(op: Operation, now_ms: int) -> int:
    if op.at is None:
        return now_ms
    return min(max(op.at, now_ms - MAX_SAMPLE_AGE_MS), now_ms + MAX_SAMPLE_AHEAD_MS)


def _catch_up(state: Playback | None, op: Operation, at: int) -> tuple[Operation, int]:
    """今の状態より前に採られた操作（届くのが遅れた）を、状態の時刻まで進める。

    基準の時刻を今の状態より前へ戻すと、その間に再生していなかった分だけ全員の位置が先へ飛ぶ。
    再生中に採った位置は、進めた時間の分だけ先にする。
    """
    if state is None or at >= state.at:
        return op, at
    if op.paused:
        return op, state.at
    elapsed = (state.at - at) / 1000 * op.rate
    return replace(op, time=clean_time(op.time + elapsed)), state.at


def _title(state: Playback | None, op: Operation) -> str:
    return op.title or (state.title if state else "")


def _full(state: Playback | None, op: Operation, at: int) -> Playback:
    """操作した人のプレイヤーの状態を、そのままルームの状態にする。"""
    return Playback(
        rev=(state.rev if state else 0) + 1,
        part_id=op.part_id,
        time=op.time,
        paused=op.paused,
        rate=op.rate,
        at=at,
        title=_title(state, op),
    )


def _applied(state: Playback, *, part_changed: bool = False) -> Outcome:
    return Outcome(Status.APPLIED, state, store=True, part_changed=part_changed)


def _relay(state: Playback | None, op: Operation) -> Outcome:
    """状態は変えずに配る。題名だけは新しくする（タイマー画面が話数名の描き直しに追い付く）。"""
    if state is None or not op.title or op.title == state.title:
        return Outcome(Status.RELAY, state)
    return Outcome(Status.RELAY, replace(state, title=op.title), store=True)


def decide(
    state: Playback | None,
    op: Operation,
    now_ms: int,
    *,
    is_host: bool,
    one_way: bool = False,
) -> Outcome:
    """``op`` を ``state`` へ当てた結果。``now_ms`` はサーバー時刻。"""
    outcome = _decide(state, op, now_ms, is_host=is_host, one_way=one_way)
    if outcome.status is Status.APPLIED and outcome.state is not None:
        return replace(outcome, state=replace(outcome.state, changed=now_ms))
    return outcome


def _decide(
    state: Playback | None, op: Operation, now_ms: int, *, is_host: bool, one_way: bool
) -> Outcome:
    if one_way and not is_host:
        return Outcome(Status.REJECTED, state, "one_way")
    op, at = _catch_up(state, op, _sample_time(op, now_ms))
    if op.kind in NAV_HINTS:
        return _hint(state)
    if op.kind == "sync":
        return _heartbeat(state, op, at, now_ms, is_host=is_host)
    if state is None:
        return _begin(op, at, is_host=is_host)
    if op.part_id != state.part_id:
        return _change_part(state, op, at, is_host=is_host)
    return _within_part(state, op, at, now_ms)


def _begin(op: Operation, at: int, *, is_host: bool) -> Outcome:
    """まだ状態が無いルームへの操作。タイムラインを始めるのはホストだけ。

    新しい版のホストは ``create`` で始めるので、ここへ来るのは旧版のホストが作ったルーム。
    ゲストの操作は、これまでどおり配るだけにする（別の話にいるゲストがルームの話を決めない）。
    """
    if not is_host:
        return Outcome(Status.RELAY, None)
    return _applied(_full(None, op, at), part_changed=True)


def _hint(state: Playback | None) -> Outcome:
    """話を移す操作。ルームの話と違う話からのものも配る。

    受け手は、自分が同じ話（``option.part_id``）にいるときだけ当てる。「次の話」を続けて押した人の
    2 回目は、ルームがまだ移り終えていない話から届く。ここで捨てると、ほかの人が付いていけない。
    題名は変えない（送り主はルームと別の話にいるかもしれない）。
    """
    return Outcome(Status.RELAY, state)


def _heartbeat(
    state: Playback | None, op: Operation, at: int, now_ms: int, *, is_host: bool
) -> Outcome:
    """ホストの定期報告。新しい版では状態を変えない（基準はタイムライン）。"""
    if not is_host:
        return Outcome(Status.REJECTED, state, "not_host")
    if state is None:
        return _begin(op, at, is_host=True)
    if op.legacy:
        return _legacy_heartbeat(state, op, at, now_ms)
    # 話の切り替えの途中（ページの題名や URL が先に変わった）の報告。題名を別の話のものにしない。
    if op.part_id != state.part_id:
        return Outcome(Status.REJECTED, state, "part_mismatch")
    # 見ていた rev が古いなら、行き違った操作より前の状態の報告。
    if (op.base_rev or 0) < state.rev:
        return Outcome(Status.REJECTED, state, "stale")
    return _relay(state, op)


def _legacy_heartbeat(state: Playback, op: Operation, at: int, now_ms: int) -> Outcome:
    """旧版のホストの定期報告。ずれていたらホストに合わせる。

    旧版のホストはタイムラインに合わせ直さず、旧版のゲストはハートビートの値へ合わせる。
    タイムラインもホストに合わせておけば、新しい版のゲストもそちらと揃う。
    """
    same = (
        op.part_id == state.part_id
        and op.paused == state.paused
        and math.isclose(op.rate, state.rate)
        and abs(op.time - state.position(at)) <= LEGACY_SYNC_TOLERANCE
    )
    if op.part_id != state.part_id:
        # 別の話からの報告ではルームを移さない（旧版のホストが話を移すのは ``loaded`` だけ。下の
        # ``_change_part``）。新しい版の人の ``loaded`` で先に移ったルームを、まだ前の話にいる
        # 旧版のホストが引き戻さない。旧版のゲストは、これまでどおり送り主の値に合わせる。
        return Outcome(Status.RELAY, state)
    if same:
        return _relay(state, op)
    if now_ms - state.changed < LEGACY_SYNC_QUIET_MS:
        return Outcome(Status.REJECTED, state, "stale")
    # 話は同じ（別の話からの報告は上で配るだけにしている）。
    return _applied(_full(state, op, at))


def _change_part(state: Playback, op: Operation, at: int, *, is_host: bool) -> Outcome:
    """別の話からの操作。話を移すのは、ルームの話から移った人の ``loaded`` だけ。

    ``from_part_id`` がルームの話と同じときだけ成立させる（compare-and-swap）。同時に別々の話へ
    移った · 遅れて前の話から自動で進んだ、といった操作でルームを引き戻さない。
    """
    if op.legacy:
        # 旧版は移る前の話を送らないので、ルームを移すのはこれまでどおりホストだけで、それも
        # 話を読み込んだ知らせ（``loaded``）だけ。旧版のホストは話が変わると必ず ``loaded`` を送る。
        # それ以外（まだ前の話にいるホストの操作 · 定期報告）で移すと、新しい版の人の ``loaded`` で
        # 先に移ったルームを引き戻す。それ以外の操作は状態を変えずに配る（旧版の DMM TV は
        # ``loaded`` を見て追従し、話を変えた本人が続けて送る位置にも合わせる）。新しい版は
        # ``rev`` の進まない配信では動かない。題名は変えない（ルームはまだ前の話にいる）。
        if is_host and op.kind == "loaded":
            return _applied(_full(state, op, at), part_changed=True)
        return Outcome(Status.RELAY, state)
    if op.kind != "loaded" or op.from_part_id != state.part_id:
        return Outcome(Status.REJECTED, state, "part_mismatch")
    return _applied(_full(state, op, at), part_changed=True)


def _within_part(state: Playback, op: Operation, at: int, now_ms: int) -> Outcome:
    """ルームと同じ話での操作。操作の種類が表す項目だけを変える。

    変わらなければ ``NOOP``（当てた操作の反響として届いたものは、ここで止まる）。

    止まっていたルームを再生へ戻すときだけは、操作した人が状態を採った時刻ではなく、届いた時刻から
    タイムラインを進める。採った時刻から進めると、送り主の回線やサーバーの処理が遅れた分だけ、
    ほかの全員がまだ見ていない所を飛ばす（届いた時刻からなら、遅れた本人が少し戻るだけで済む）。
    """
    change = _CHANGES.get(op.kind)
    if change is None:
        # ``loaded`` は、もうその話にいる（ほかの人が先に移した）。
        if op.kind == "loaded":
            return Outcome(Status.NOOP, state)
        if op.legacy:
            return _relay(state, op)
        return Outcome(Status.REJECTED, state, "unknown_operation")
    fields = change(state, op, state.position(at))
    if fields is None:
        return Outcome(Status.NOOP, state)
    resumed = state.paused and fields.get("paused") is False
    return _applied(
        replace(
            state,
            rev=state.rev + 1,
            at=now_ms if resumed else at,
            title=_title(state, op),
            **fields,
        )
    )


def _toggle(state: Playback, op: Operation, position: float) -> dict | None:
    paused = op.kind == "pause"
    if paused == state.paused:
        return None
    near = abs(op.time - position) <= ADOPT_TOLERANCE
    return {"paused": paused, "time": op.time if near else position}


def _seek(state: Playback, op: Operation, position: float) -> dict | None:
    tolerance = SEEK_NOOP_PAUSED if state.paused else SEEK_NOOP_PLAYING
    if abs(op.time - position) <= tolerance:
        return None
    return {"time": op.time}


def _ended(state: Playback, op: Operation, position: float) -> dict | None:
    """動画を最後まで再生し終えた。タイムラインも終わり（``op.time``）に来ていたら、そこで止める。

    サーバーは動画の長さを知らない。止めないと、タイムラインは再生中のまま終わりを越えて進み、
    後から入った人が 1 人だけ再生を始める · タイマー画面が数え続ける。
    """
    if state.paused or position < op.time - END_TOLERANCE:
        return None
    return {"paused": True, "time": op.time}


def _rate(state: Playback, op: Operation, position: float) -> dict | None:
    if math.isclose(op.rate, state.rate):
        return None
    # 速度が変わる時点の位置を基準に取り直す。
    return {"rate": op.rate, "time": position}


# 操作の種類 → 変える項目（変わらなければ None）。
_CHANGES = {
    "playing": _toggle,
    "pause": _toggle,
    "seek": _seek,
    "ratechange": _rate,
    "ended": _ended,
}
