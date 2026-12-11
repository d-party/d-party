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
    # 状態は変えないが、ほかの参加者へ配る（話を移す操作 · ハートビート）。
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

    def position(self, now_ms: int) -> float:
        """``now_ms`` の時点の位置（秒）。``at`` より前なら ``time`` のまま。"""
        if self.paused:
            return self.time
        return self.time + max(0, now_ms - self.at) / 1000 * self.rate

    def dumps(self) -> str:
        return json.dumps(asdict(self), ensure_ascii=False)

    @classmethod
    def loads(cls, raw: str | None) -> Playback | None:
        """``dumps`` した JSON を読む。知らないキーは捨てる。

        デプロイの途中は新旧の Pod が並び、前の版が書いた値（``changed`` など）が Redis に残る。
        """
        if raw is None:
            return None
        names = cls.__dataclass_fields__
        return cls(**{k: v for k, v in json.loads(raw).items() if k in names})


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
    # クライアントが当て終えていた ``rev``。無ければ 0（どの状態よりも古い）。
    base_rev: int = 0
    # ``loaded`` で話を移したとき、移る前にいた話。
    from_part_id: str | None = None
    title: str | None = None


@dataclass(frozen=True)
class Outcome:
    status: Status
    # 操作を当てた後の状態（変えなかったら今の状態）。状態の無いルームでは ``None``。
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


def _catch_up(state: Playback, op: Operation, at: int) -> tuple[Operation, int]:
    """今の状態より前に採られた操作（届くのが遅れた）を、状態の時刻まで進める。

    基準の時刻を今の状態より前へ戻すと、その間に再生していなかった分だけ全員の位置が先へ飛ぶ。
    再生中に採った位置は、進めた時間の分だけ先にする。
    """
    if at >= state.at:
        return op, at
    if op.paused:
        return op, state.at
    elapsed = (state.at - at) / 1000 * op.rate
    return replace(op, time=clean_time(op.time + elapsed)), state.at


def _title(state: Playback, op: Operation) -> str:
    return op.title or state.title


def _full(state: Playback, op: Operation, at: int) -> Playback:
    """操作した人のプレイヤーの状態を、そのままルームの状態にする。"""
    return Playback(
        rev=state.rev + 1,
        part_id=op.part_id,
        time=op.time,
        paused=op.paused,
        rate=op.rate,
        at=at,
        title=_title(state, op),
    )


def _applied(state: Playback, *, part_changed: bool = False) -> Outcome:
    return Outcome(Status.APPLIED, state, store=True, part_changed=part_changed)


def _relay(state: Playback, op: Operation) -> Outcome:
    """状態は変えずに配る。題名だけは新しくする（タイマー画面が話数名の描き直しに追い付く）。"""
    if not op.title or op.title == state.title:
        return Outcome(Status.RELAY, state)
    return Outcome(Status.RELAY, replace(state, title=op.title), store=True)


def begin(op: Operation, now_ms: int) -> Outcome:
    """ルームのタイムラインを、``op`` を送った人のプレイヤーの状態から始める。

    ふつうは ``create`` の ``option`` から始める。状態の無いルーム（``option`` を送らない、更新して
    いない拡張機能が作った · 前の版の backend が作った）では、``decide`` がホストの最初の操作か
    定期報告から始める。
    """
    return _applied(
        Playback(
            rev=1,
            part_id=op.part_id,
            time=op.time,
            paused=op.paused,
            rate=op.rate,
            at=_sample_time(op, now_ms),
            title=op.title or "",
        )
    )


def decide(
    state: Playback | None,
    op: Operation,
    now_ms: int,
    *,
    is_host: bool,
    one_way: bool = False,
) -> Outcome:
    """``op`` を ``state`` へ当てた結果。``now_ms`` はサーバー時刻。"""
    if one_way and not is_host:
        return Outcome(Status.REJECTED, state, "one_way")
    if op.kind in NAV_HINTS:
        return _hint(state)
    if state is None:
        return _without_state(op, now_ms, is_host=is_host)
    op, at = _catch_up(state, op, _sample_time(op, now_ms))
    if op.kind == "sync":
        return _heartbeat(state, op, is_host=is_host)
    if op.part_id != state.part_id:
        return _change_part(state, op, at)
    return _within_part(state, op, at, now_ms)


def _without_state(op: Operation, now_ms: int, *, is_host: bool) -> Outcome:
    """状態の無いルームへの操作。``create`` がタイムラインを始めるので、ふつうは無い。

    無ければホストのプレイヤー（最初の操作か定期報告）から始め、ルームの行の話もそれに合わせる。
    ゲストの操作は断る（別の話にいるゲストがルームの話を決めない）。
    """
    if not is_host:
        return Outcome(Status.REJECTED, None, "no_state")
    return replace(begin(op, now_ms), part_changed=True)


def _hint(state: Playback | None) -> Outcome:
    """話を移す操作。ルームの話と違う話からのものも配る。

    受け手は、自分が同じ話（``option.part_id``）にいるときだけ当てる。「次の話」を続けて押した人の
    2 回目は、ルームがまだ移り終えていない話から届く。ここで捨てると、ほかの人が付いていけない。
    題名は変えない（送り主はルームと別の話にいるかもしれない）。
    """
    return Outcome(Status.RELAY, state)


def _heartbeat(state: Playback, op: Operation, *, is_host: bool) -> Outcome:
    """ホストの定期報告。状態は変えない（基準はタイムライン）。"""
    if not is_host:
        return Outcome(Status.REJECTED, state, "not_host")
    # 話の切り替えの途中（ページの題名や URL が先に変わった）の報告。題名を別の話のものにしない。
    if op.part_id != state.part_id:
        return Outcome(Status.REJECTED, state, "part_mismatch")
    # 見ていた rev が古いなら、行き違った操作より前の状態の報告（``base_rev`` の無いものも）。
    if op.base_rev < state.rev:
        return Outcome(Status.REJECTED, state, "stale")
    return _relay(state, op)


def _change_part(state: Playback, op: Operation, at: int) -> Outcome:
    """別の話からの操作。話を移すのは、ルームの話から移った人の ``loaded`` だけ。

    ``from_part_id`` がルームの話と同じときだけ成立させる（compare-and-swap）。同時に別々の話へ
    移った · 遅れて前の話から自動で進んだ、といった操作でルームを引き戻さない。ホストでも同じ。
    """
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
