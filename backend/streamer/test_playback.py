"""再生状態へ操作を当てる規則（``playback.py``）のテスト。

場合の一覧は ``testdata/playback_cases.json``。拡張機能のテスト用のサーバー
（``extension/tests/sync/fakeServer.mjs``）も同じ一覧で確かめるので、規則を変えたらここへ足す。
"""

import json
import pathlib
from dataclasses import asdict

import pytest

from .playback import (
    MAX_RATE,
    MAX_SAMPLE_AHEAD_MS,
    MAX_TIME,
    Operation,
    Playback,
    Status,
    begin,
    clean_rate,
    clean_time,
    decide,
)

CASES = json.loads(
    (pathlib.Path(__file__).parent / "testdata" / "playback_cases.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_decide_follows_the_shared_cases(case):
    state = None if case["state"] is None else Playback(**case["state"])

    outcome = decide(
        state,
        Operation(**case["op"]),
        case["now"],
        is_host=case["is_host"],
        one_way=case["one_way"],
    )

    expected = case["expect"]
    assert outcome.status == expected["status"]
    assert outcome.reason == expected["reason"]
    assert outcome.part_changed == expected["part_changed"]
    if expected["state"] is None:
        assert outcome.state is None
    else:
        assert outcome.state is not None
        assert asdict(outcome.state) == pytest.approx(expected["state"])


def test_case_names_are_unique():
    names = [case["name"] for case in CASES]
    assert len(names) == len(set(names))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_only_a_changed_state_is_stored(case):
    """保存するのは状態が変わったときだけ。``rev`` が増えるのは ``applied`` のときだけ。"""
    state = None if case["state"] is None else Playback(**case["state"])

    outcome = decide(
        state,
        Operation(**case["op"]),
        case["now"],
        is_host=case["is_host"],
        one_way=case["one_way"],
    )

    assert outcome.store == (outcome.state != state)
    before = state.rev if state else 0
    after = outcome.state.rev if outcome.state else 0
    assert after == before + (outcome.status is Status.APPLIED)


def test_the_same_operation_twice_changes_the_state_once():
    """当てた操作が反響して戻ってきても、2 回目は何も変えない（ループの止まる所）。"""
    state = Playback(rev=1, part_id="1", time=10.0, paused=False, rate=1.0, at=1000)
    pause = Operation("pause", "1", 12.0, paused=True, rate=1.0, at=3000, base_rev=1)

    first = decide(state, pause, 3000, is_host=False)
    echo = decide(first.state, pause, 3400, is_host=False)

    assert first.status is Status.APPLIED
    assert echo.status is Status.NOOP
    assert echo.state == first.state


def test_position_does_not_run_backwards_before_the_anchor():
    """基準時刻が少し未来（採取時刻の見積もり誤差）でも、位置は基準より前へ戻らない。"""
    state = Playback(rev=1, part_id="1", time=10.0, paused=False, rate=1.0, at=5000)

    assert state.position(4000) == 10.0
    assert state.position(7000) == 12.0


def test_playback_survives_a_round_trip_through_json():
    state = Playback(
        rev=3, part_id="s/c", time=1.5, paused=True, rate=1.25, at=99, title="第1話"
    )

    assert Playback.loads(state.dumps()) == state
    assert Playback.loads(None) is None


def test_playback_written_by_the_previous_release_is_still_read():
    """デプロイの途中は新旧の Pod が並ぶ。前の版が書いた ``changed`` が残っていても読める。"""
    raw = json.dumps(
        {
            "rev": 3,
            "part_id": "1",
            "time": 1.5,
            "paused": False,
            "rate": 1.0,
            "at": 99,
            "title": "第1話",
            "changed": 120,
        }
    )

    assert Playback.loads(raw) == Playback(
        rev=3, part_id="1", time=1.5, paused=False, rate=1.0, at=99, title="第1話"
    )


def test_create_starts_the_timeline_from_the_player_of_its_creator():
    """タイムラインは ``create`` で始める。状態の無いルームでは、ホストの操作から始める。"""
    created = Operation(
        "create", "1", 12.5, paused=False, rate=1.25, at=2000, title="第1話"
    )

    outcome = begin(created, 1000)

    assert outcome.status is Status.APPLIED
    assert outcome.store
    assert outcome.state == Playback(
        rev=1,
        part_id="1",
        time=12.5,
        paused=False,
        rate=1.25,
        at=1000 + MAX_SAMPLE_AHEAD_MS,
        title="第1話",
    )
    from_host = decide(None, created, 1000, is_host=True)
    assert from_host.status is Status.APPLIED
    assert from_host.state == outcome.state
    # ルームの行の話も、ホストのいる話に合わせる。
    assert from_host.part_changed
    assert decide(None, created, 1000, is_host=False).reason == "no_state"


def test_create_without_a_sample_time_starts_when_it_arrived():
    created = Operation("create", "1", 0.0, paused=True, rate=1.0)

    outcome = begin(created, 5000)

    assert outcome.state is not None
    assert (outcome.state.at, outcome.state.title) == (5000, "")


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1.5", 1.5),
        (2, 2.0),
        ("0", 1.0),
        ("-1", 1.0),
        ("nan", 1.0),
        ("inf", 1.0),
        ("rrr", 1.0),
        (None, 1.0),
        (str(MAX_RATE), MAX_RATE),
        (str(MAX_RATE + 1), 1.0),
    ],
)
def test_clean_rate_falls_back_to_normal_speed(value, expected):
    assert clean_rate(value) == expected


def test_clean_time_stays_in_range():
    assert clean_time(-5.0) == 0.0
    assert clean_time(12.5) == 12.5
    assert clean_time(MAX_TIME * 2) == MAX_TIME
