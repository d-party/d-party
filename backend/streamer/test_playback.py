"""再生状態へ操作を当てる規則（``playback.py``）のテスト。

I/O を持たない関数だけを確かめる。場合の一覧は ``testdata/playback_cases.json`` で、拡張機能のテスト用の
サーバー（``extension/tests/sync/fakeServer.mjs``）も同じ一覧で確かめるので、規則を変えたらここへ足す。
consumer を通した流れ（``op_result`` · 配信 · 保存）は ``test_playback_sync.py``、Redis への保存
（``update_playback`` の compare-and-swap）は ``test_presence.py`` が確かめる。
"""

import json
import pathlib
from dataclasses import asdict, fields

import pytest

from .playback import (
    MAX_RATE,
    MAX_TIME,
    Operation,
    Outcome,
    Playback,
    Status,
    clean_rate,
    clean_time,
    decide,
)

CASES = json.loads(
    (pathlib.Path(__file__).parent / "testdata" / "playback_cases.json").read_text(
        encoding="utf-8"
    )
)
CASE_IDS = [case["name"] for case in CASES]


def _decide(case: dict) -> tuple[Playback | None, Outcome]:
    """一覧の 1 件を ``decide`` に掛け、``(当てる前の状態, 結果)`` を返す。"""
    state = None if case["state"] is None else Playback(**case["state"])
    outcome = decide(
        state,
        Operation(**case["op"]),
        case["now"],
        is_host=case["is_host"],
        one_way=case["one_way"],
    )
    return state, outcome


def _names(dataclass_type: type) -> set[str]:
    """dataclass の項目名。"""
    return {field.name for field in fields(dataclass_type)}


class TestSharedCases:
    """拡張機能の偽のサーバーと共有する一覧どおりに決まり、結果の旗が状態の変化と食い違わない。"""

    def test_case_names_are_unique(self):
        """場合の名前は重ならない（両側のテストの名前になる）。"""
        assert len(CASE_IDS) == len(set(CASE_IDS))

    def test_cases_spell_out_every_field(self):
        """どの場合も項目を省かずに書く。

        省いた項目の既定は両側で違う（ここは ``Operation`` の既定、拡張機能のテストは ``undefined``）ので、
        省くと片側だけが通る場合ができる。
        """
        for case in CASES:
            name = case["name"]
            assert set(case) == {
                "name",
                "state",
                "op",
                "now",
                "is_host",
                "one_way",
                "expect",
            }, name
            assert set(case["op"]) == _names(Operation), name
            assert set(case["expect"]) == {
                "status",
                "reason",
                "state",
                "part_changed",
            }, name
            for state in (case["state"], case["expect"]["state"]):
                assert state is None or set(state) == _names(Playback), name

    @pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
    def test_decide_follows_the_shared_cases(self, case):
        """結果の種類 · 理由 · 話が移ったか · 当てた後の状態が一覧どおり。"""
        _, outcome = _decide(case)

        expected = case["expect"]
        assert outcome.status == expected["status"]
        assert outcome.reason == expected["reason"]
        assert outcome.part_changed == expected["part_changed"]
        if expected["state"] is None:
            assert outcome.state is None
        else:
            assert outcome.state is not None
            assert asdict(outcome.state) == pytest.approx(expected["state"])

    @pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
    def test_the_flags_agree_with_the_change(self, case):
        """保存は状態が変わったときだけ、``rev`` が進むのは ``applied`` だけ、話が移ったと言うのは話が変わったときだけ。

        一覧には ``store`` を書いていない（拡張機能のテストは見ない）ので、同じ一覧の全部の場合でここが
        確かめる。``noop`` · ``rejected`` が状態に触らないことも。
        """
        state, outcome = _decide(case)

        assert outcome.store == (outcome.state != state)
        before = state.rev if state else 0
        after = outcome.state.rev if outcome.state else 0
        assert after == before + (outcome.status is Status.APPLIED)
        moved = outcome.state is not None and (
            state is None or outcome.state.part_id != state.part_id
        )
        assert outcome.part_changed == (outcome.status is Status.APPLIED and moved)
        if outcome.status in (Status.NOOP, Status.REJECTED):
            assert outcome.state == state


# 反響を確かめる操作の起点。サーバー時刻 3000 ms の時点で、再生中なら 12 秒にいる。
NOW = 3000
PLAYING = Playback(rev=1, part_id="1", time=10.0, paused=False, rate=1.0, at=1000)
PAUSED = Playback(rev=1, part_id="1", time=10.0, paused=True, rate=1.0, at=1000)


class TestEcho:
    """当てた状態に合わせたプレイヤーの報告（反響）は、何も変えない（操作がループしない保証）。"""

    @pytest.mark.parametrize(
        ("start", "op"),
        [
            (PLAYING, Operation("pause", "1", 12.0, True, 1.0, at=NOW, base_rev=1)),
            (PAUSED, Operation("playing", "1", 10.0, False, 1.0, at=NOW, base_rev=1)),
            (PLAYING, Operation("seek", "1", 100.0, False, 1.0, at=NOW, base_rev=1)),
            (
                PLAYING,
                Operation("ratechange", "1", 12.0, False, 1.5, at=NOW, base_rev=1),
            ),
            (PLAYING, Operation("ended", "1", 12.3, True, 1.0, at=NOW, base_rev=1)),
            (
                PLAYING,
                Operation(
                    "loaded", "2", 0.0, True, 1.0, at=NOW, base_rev=1, from_part_id="1"
                ),
            ),
        ],
        ids=["pause", "playing", "seek", "ratechange", "ended", "loaded"],
    )
    def test_an_echo_of_an_applied_operation_changes_nothing(self, start, op):
        """受け手は届いた状態に合わせ、同じ種類の操作として報告し返す。それは ``noop`` で、状態はそのまま。"""
        applied = decide(start, op, NOW, is_host=False)
        assert applied.status is Status.APPLIED
        state = applied.state
        # 受け手が届いた状態を当てて、0.4 秒後に今の再生を報告した。
        later = NOW + 400
        echo = Operation(
            op.kind,
            state.part_id,
            state.position(later),
            state.paused,
            state.rate,
            at=later,
            base_rev=state.rev,
            from_part_id=op.from_part_id,
        )

        outcome = decide(state, echo, later, is_host=False)

        assert outcome.status is Status.NOOP
        assert outcome.state == state


class TestPosition:
    """今の位置は、停止中は ``time``、再生中は ``time + 経過時間 × 速度``。基準時刻より前へは戻らない。"""

    @pytest.mark.parametrize(
        ("state", "now_ms", "expected"),
        [
            (Playback(1, "1", 10.0, paused=False, rate=1.0, at=5000), 7000, 12.0),
            (Playback(1, "1", 10.0, paused=False, rate=2.0, at=5000), 7000, 14.0),
            (Playback(1, "1", 10.0, paused=True, rate=1.0, at=5000), 7000, 10.0),
            # 基準時刻が少し未来（採取時刻の見積もりの誤差）。
            (Playback(1, "1", 10.0, paused=False, rate=1.0, at=5000), 4000, 10.0),
        ],
        ids=["playing", "double-speed", "paused", "before-the-anchor"],
    )
    def test_position_follows_the_clock_from_the_anchor(self, state, now_ms, expected):
        """位置は基準の時刻からの経過で決まる。"""
        assert state.position(now_ms) == expected


class TestStoredForm:
    """Redis に置く形（``dumps`` / ``loads``）。デプロイの途中に前後の版が書いた値も読む。"""

    def test_playback_survives_a_round_trip_through_json(self):
        """書いた状態は、そのまま読み戻せる。無ければ ``None``。"""
        state = Playback(
            rev=3, part_id="s/c", time=1.5, paused=True, rate=1.25, at=99, title="第1話"
        )

        assert Playback.loads(state.dumps()) == state
        assert Playback.loads(None) is None

    @pytest.mark.parametrize(
        ("raw", "title"),
        [
            ({"changed": 1000, "title": "第1話"}, "第1話"),
            ({}, ""),
        ],
        ids=["unknown-key", "no-title"],
    )
    def test_values_written_by_other_releases_are_read(self, raw, title):
        """知らないキー（前の版の ``changed``）は捨て、無い項目（``title`` を足す前の版）は既定で読む。"""
        stored = {"rev": 4, "part_id": "1", "time": 10.0, "paused": False}
        stored |= {"rate": 1.0, "at": 1000, **raw}

        state = Playback.loads(json.dumps(stored))

        assert state == Playback(4, "1", 10.0, False, 1.0, 1000, title=title)


class TestCleaning:
    """届いた速度 · 位置を、タイムラインに入れられる範囲へ寄せる。"""

    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("1.5", 1.5),
            (2, 2.0),
            (str(MAX_RATE), MAX_RATE),
            ("0", 1.0),
            ("-1", 1.0),
            (str(MAX_RATE + 1), 1.0),
            ("nan", 1.0),
            ("inf", 1.0),
            ("rrr", 1.0),
            (None, 1.0),
            ([1.5], 1.0),
        ],
        ids=[
            "text",
            "number",
            "max",
            "zero",
            "negative",
            "over-max",
            "nan",
            "inf",
            "not-a-number",
            "none",
            "list",
        ],
    )
    def test_clean_rate_falls_back_to_normal_speed(self, value, expected):
        """数として読めない · 0 以下 · Chrome の上限を超える速度は等速にする。"""
        assert clean_rate(value) == expected

    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            (-5.0, 0.0),
            (0.0, 0.0),
            (12.5, 12.5),
            (MAX_TIME, MAX_TIME),
            (MAX_TIME * 2, MAX_TIME),
        ],
        ids=["negative", "zero", "inside", "max", "over-max"],
    )
    def test_clean_time_stays_in_range(self, value, expected):
        """位置は 0 から ``MAX_TIME`` までに収める。"""
        assert clean_time(value) == expected
