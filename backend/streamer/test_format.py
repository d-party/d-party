"""``format.py``（WebSocket の公開プロトコル）の読み方と送る形のテスト。

ここは pydantic のモデルだけを確かめる。consumer がその値で何をするか（``op_result`` を返すか · どう当てるか）は
``test_playback_sync.py``、長すぎる入力を接続越しに送ったときの扱いは ``test_input_limits.py``、拡張機能の
``protocol.ts`` との突き合わせは ``test_protocol_contract.py``。
"""

import uuid

import pytest
from pydantic import ValidationError

from .format import (
    OP_ID_MAX_LENGTH,
    OPTION_SRC_MAX_LENGTH,
    OPTION_VALUE_MAX_LENGTH,
    PART_ID_RECEIVE_MAX_LENGTH,
    Create,
    GroupSend,
    Join,
    Option,
    PingRequest,
    PlaybackState,
    SpectateAck,
    User,
    UserAdd,
    VideoOperation,
    VideoOperationRequest,
)
from .playback import MAX_TIME, Playback

USER = {"user_id": uuid.uuid4(), "user_name": "a"}
OPTION = {"time": 1.5, "src": None, "paused": "False", "rate": "1", "part_id": "1"}
STATE = Playback(rev=2, part_id="1", time=10.0, paused=False, rate=1.5, at=1000)


class TestOption:
    """再生状態（``option``）は拡張機能が読む文字列にそろえ、配るだけの値の長さを抑える。"""

    @pytest.mark.parametrize(
        ("value", "expected"),
        [(False, "False"), (True, "True"), (1.5, "1.5"), (2, "2"), ("False", "False")],
        ids=["false", "true", "float", "int", "text"],
    )
    def test_option_stringifies_paused_and_rate(self, value, expected):
        """真偽値と数は Python の ``str`` にする（拡張機能は ``option.paused === "False"`` で比べる）。"""
        option = Option(**{**OPTION, "paused": value, "rate": value})

        assert option.paused == expected
        assert option.rate == expected

    @pytest.mark.parametrize("field", ["paused", "rate", "part_id"])
    @pytest.mark.parametrize(
        "value", [[1], {"a": 1}, None], ids=["list", "dict", "none"]
    )
    def test_option_rejects_non_scalar_values(self, field, value):
        """真偽値と数だけを文字列にする。入れ物 · 無い値は文字列にせず検証で落とす。"""
        with pytest.raises(ValidationError):
            Option(**{**OPTION, field: value})

    @pytest.mark.parametrize(
        "time", [float("nan"), float("inf"), float("-inf")], ids=["nan", "inf", "-inf"]
    )
    def test_option_rejects_non_finite_time(self, time):
        """NaN · 無限大の位置は受け付けない（JSON に無いトークンになり、受け手がフレームごと捨てる）。"""
        with pytest.raises(ValidationError):
            Option(**{**OPTION, "time": time})

    def test_option_clips_relayed_strings(self):
        """配るだけの文字列は弾かずに上限へ切る（数の ``part_id`` は文字列にする）。"""
        option = Option(
            **{
                **OPTION,
                "src": "s" * 5000,
                "paused": "p" * 100,
                "rate": 1.5,
                "part_id": 12345,
            }
        )

        assert option.src == "s" * OPTION_SRC_MAX_LENGTH
        assert option.paused == "p" * OPTION_VALUE_MAX_LENGTH
        assert option.rate == "1.5"
        assert option.part_id == "12345"

    def test_option_keeps_a_missing_src(self):
        """``src`` は無くてよい（``null`` のまま）。"""
        assert Option(**OPTION).src is None

    @pytest.mark.parametrize(
        ("paused", "expected"),
        [
            ("True", True),
            ("true", True),
            (" TRUE ", True),
            ("1", True),
            (True, True),
            ("False", False),
            ("0", False),
            ("", False),
            ("yes", False),
            (False, False),
        ],
        ids=[
            "True",
            "lower",
            "padded",
            "one",
            "bool-true",
            "False",
            "zero",
            "empty",
            "other-word",
            "bool-false",
        ],
    )
    def test_is_paused_reads_the_stringified_bool(self, paused, expected):
        """停止中と読むのは ``True`` · ``1``（大文字小文字 · 前後の空白は問わない）だけ。"""
        assert Option(**{**OPTION, "paused": paused}).is_paused is expected

    @pytest.mark.parametrize(
        ("state", "expected"),
        [
            (STATE, {"time": 13.0, "paused": "False", "rate": "1.5"}),
            (
                Playback(2, "1", 10.0, paused=True, rate=1.0, at=1000),
                {"time": 10.0, "paused": "True", "rate": "1"},
            ),
        ],
        ids=["playing", "paused"],
    )
    def test_from_playback_writes_the_position_in_the_relayed_shape(
        self, state, expected
    ):
        """タイムラインを、その時点の位置と文字列の ``paused`` / ``rate`` にする（速度は ``1.0`` でなく ``1``）。"""
        option = Option.from_playback(state, 3000, "blob:x")

        assert option.model_dump() == {**expected, "src": "blob:x", "part_id": "1"}


class TestPlaybackState:
    """配る再生状態（``state``）は、タイムラインの項目だけを載せる。"""

    def test_state_carries_the_timeline_without_the_title(self):
        """題名は ``state`` に載せない（``video_operation`` の ``title`` で配る）。状態が無ければ ``None``。"""
        state = PlaybackState.of(Playback(2, "1", 10.0, False, 1.5, 1000, "第1話"))

        assert state.model_dump() == {
            "rev": 2,
            "part_id": "1",
            "time": 10.0,
            "paused": False,
            "rate": 1.5,
            "at": 1000,
        }
        assert PlaybackState.of(None) is None


class TestVideoOperationRequest:
    """操作に付く同期の項目は、読めない値を検証エラーにせず「無い」として読む。"""

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("base_rev", "one"),
            ("base_rev", -1),
            ("base_rev", True),
            ("base_rev", 1.5),
            ("base_rev", None),
            ("at", "now"),
            ("at", float("inf")),
            ("at", True),
            ("at", None),
            ("op_id", 12),
            ("op_id", ""),
            ("op_id", None),
            ("from_part_id", 3),
            ("from_part_id", ["1"]),
            ("from_part_id", None),
        ],
        ids=str,
    )
    def test_unreadable_sync_fields_are_read_as_absent(self, field, value):
        """読めない値は、送らなかったときと同じ既定（``base_rev`` は 0、ほかは ``None``）になる。"""
        request = VideoOperationRequest(
            operation="pause", option=OPTION, **{field: value}
        )

        assert (
            getattr(request, field) == VideoOperationRequest.model_fields[field].default
        )

    def test_readable_sync_fields_are_kept(self):
        """読める値はそのまま使う（時刻は ms の整数へ、長すぎる id は上限へ切る）。"""
        request = VideoOperationRequest(
            operation="pause",
            option=OPTION,
            base_rev=3,
            at=1234.9,
            op_id="x" * 1000,
            from_part_id="9" * 1000,
        )

        assert request.base_rev == 3
        assert request.at == 1234
        assert request.op_id == "x" * OP_ID_MAX_LENGTH
        assert request.from_part_id == "9" * PART_ID_RECEIVE_MAX_LENGTH

    def test_the_operation_carries_a_cleaned_player_state(self):
        """再生状態へ当てる操作は、位置 · 速度をタイムラインの範囲へ寄せ、停止を真偽値で持つ。"""
        request = VideoOperationRequest(
            operation="seek",
            option={**OPTION, "time": MAX_TIME * 2, "paused": "True", "rate": "fast"},
            title="第1話",
            base_rev=3,
            at=1000,
            from_part_id="0",
        )

        op = request.to_playback_operation()

        assert (op.kind, op.part_id, op.time, op.paused, op.rate) == (
            "seek",
            "1",
            MAX_TIME,
            True,
            1.0,
        )
        assert (op.at, op.base_rev, op.from_part_id, op.title) == (
            1000,
            3,
            "0",
            "第1話",
        )


class TestPingRequest:
    """``ping`` の ``client_time`` は、数として読めるものだけをそのまま返す。"""

    @pytest.mark.parametrize(
        "client_time",
        ["soon", None, True, [1], float("inf"), float("nan"), 10**400],
        ids=["text", "none", "bool", "list", "inf", "nan", "huge-int"],
    )
    def test_an_unreadable_client_time_is_echoed_as_zero(self, client_time):
        """読めない時刻は 0 として返す（検証エラーで接続を切らない）。"""
        assert PingRequest(client_time=client_time).echoed == 0.0

    @pytest.mark.parametrize(
        ("client_time", "expected"),
        [(1234.5, 1234.5), (7, 7.0), (-1, -1.0)],
        ids=["float", "int", "negative"],
    )
    def test_a_readable_client_time_is_echoed_as_is(self, client_time, expected):
        """読める時刻は、そのまま返す。"""
        assert PingRequest(client_time=client_time).echoed == expected


def _join(**fields) -> Join:
    """``fields`` のほかは決まった値の ``join`` の応答。"""
    return Join(room_id=uuid.uuid4(), room_code="c", user=USER, **fields)


def _create(**fields) -> Create:
    """``fields`` のほかは決まった値の ``create`` の応答。"""
    return Create(room_id=uuid.uuid4(), room_code="c", user=USER, **fields)


def _video_operation(**fields) -> VideoOperation:
    """``fields`` のほかは決まった値の、配る ``video_operation``。"""
    return VideoOperation(
        room_id=uuid.uuid4(), operation="pause", user=USER, option=OPTION, **fields
    )


def _spectate_ack(**fields) -> SpectateAck:
    """``fields`` のほかは決まった値の ``spectate`` の応答。"""
    return SpectateAck(room_id=uuid.uuid4(), part_id="1", **fields)


class TestOutgoingShape:
    """送る形。基底型の ``response`` もサブクラスの項目ごと送り、無い値はキーごと送らない。"""

    def test_user_defaults(self):
        """アイコンを持たない参加者は既定のアイコン、ホストでないことは ``false`` で送る。"""
        user = User(**USER)

        assert user.user_icon == "FaRegUser"
        assert user.is_host is False

    def test_group_send_keeps_subclass_fields_of_response(self):
        """``response`` は基底型で宣言しているが、サブクラスのフィールドも直列化する。"""
        message = GroupSend(response=UserAdd(user=USER), sender_channel_name="ch")

        dumped = message.model_dump(mode="json")

        assert dumped["type"] == "group_send"
        assert dumped["response"] == {
            "action": "user_add",
            "user": {
                "user_id": str(USER["user_id"]),
                "user_name": "a",
                "user_icon": "FaRegUser",
                "is_host": False,
            },
        }

    @pytest.mark.parametrize(
        ("build", "field", "value"),
        [
            (_join, "state", PlaybackState.of(STATE)),
            (_join, "server_time", 1000),
            (_join, "fixed_room", {"code": "c", "name": "n", "icon": "FaCouch"}),
            (_create, "state", PlaybackState.of(STATE)),
            (_create, "server_time", 1000),
            (_create, "fixed_room", {"code": "c", "name": "n", "icon": "FaCouch"}),
            (_video_operation, "op_id", "o1"),
            (_video_operation, "state", PlaybackState.of(STATE)),
            (_spectate_ack, "option", OPTION),
        ],
        ids=[
            "join-state",
            "join-server_time",
            "join-fixed_room",
            "create-state",
            "create-server_time",
            "create-fixed_room",
            "video_operation-op_id",
            "video_operation-state",
            "spectate-option",
        ],
    )
    def test_absent_values_are_left_out(self, build, field, value):
        """値が無ければキーごと送らない（状態の無いルーム · 常設ルームでない集まり · ``op_id`` の無い操作）。"""
        assert field not in build().model_dump(mode="json")
        assert field in build(**{field: value}).model_dump(mode="json")

    def test_a_video_operation_without_a_title_sends_null(self):
        """題名の無い操作も ``title`` は ``null`` で載せる（キーは消さない）。"""
        dumped = _video_operation().model_dump(mode="json")

        assert dumped["action"] == "video_operation"
        assert dumped["title"] is None
        assert dumped["option"]["src"] is None
