"""backend と拡張機能 · 公開サイトの間の契約が、両側で同じ値になっていることのテスト。

``format.py`` ⇔ ``extension/src/domain/protocol.ts`` などは手で書いて揃えている。backend のほかのテストは
backend の実装としか比べられないので、ここで TypeScript 側のソースを読んで比べる。再生状態の規則そのものの
突き合わせ（同じ場合の一覧）は ``test_playback.py`` と拡張機能の ``fakeServer.test.mjs``。
"""

import re
from pathlib import Path

import pytest
lazy from pydantic import BaseModel

from . import codes, consumers, fixed_rooms, notify, playback, repository
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .format import (
    CreateRequest,
    EffectRequest,
    FixedRoomRef,
    JoinRequest,
    OperationNotificationRequest,
    OpResult,
    Option,
    PingRequest,
    PlaybackState,
    ReactionRequest,
    ResponseBaseFormat,
    RoomSetting,
    User,
    VideoOperationRequest,
)
from .models import (
    DEFAULT_FIXED_ROOM_ICON,
    FIXED_ROOM_NAME_MAX_LENGTH,
    EffectType,
    ReactionType,
)
from .throttle import ACTION_RATES

REPO_ROOT = Path(__file__).resolve().parents[2]
PROTOCOL_TS = (REPO_ROOT / "extension/src/domain/protocol.ts").read_text()
OUTGOING_TS, INCOMING_TS = PROTOCOL_TS.split("// Incoming (server -> client).")

# タイマー画面（frontend）だけが使い、拡張機能の protocol.ts には無いアクション。
FRONTEND_ONLY_ACTIONS = {"spectate"}

# 拡張機能が送る action → backend がその中身を読むモデル。``None`` は中身を読まない action。
REQUEST_MODELS: dict[str, type[BaseModel] | None] = {
    "create": CreateRequest,
    "join": JoinRequest,
    "video_operation": VideoOperationRequest,
    "ping": PingRequest,
    "operation_notification": OperationNotificationRequest,
    "reaction": ReactionRequest,
    "effect": EffectRequest,
    "update_setting": RoomSetting,
    "sync_request": None,
    "leave": None,
    "user_list": None,
    "delete_room": None,
}


def _read(path: str) -> str:
    """リポジトリのルートからの ``path`` のファイルの中身。"""
    return (REPO_ROOT / path).read_text()


def _actions(typescript: str) -> set[str]:
    """TypeScript の型に書かれた ``action: "名前";`` の名前。"""
    return set(re.findall(r'^\s+action: "(\w+)";', typescript, flags=re.MULTILINE))


def _interfaces(typescript: str) -> dict[str, str]:
    """``export interface 名前 { … }`` の名前 → 中身。"""
    found = re.findall(
        r"^export interface (\w+) \{\n(.*?)^\}",
        typescript,
        flags=re.MULTILINE | re.DOTALL,
    )
    return dict(found)


def _fields(body: str) -> set[str]:
    """interface の項目名（省略できる ``?`` 付きも）。コメントの行は拾わない。"""
    return set(re.findall(r"^  (\w+)\??:", body, flags=re.MULTILINE))


def _messages(typescript: str) -> dict[str, set[str]]:
    """``action`` を持つ interface の action → 項目名。"""
    messages = {}
    for body in _interfaces(typescript).values():
        if found := re.search(r'^  action: "(\w+)";', body, flags=re.MULTILINE):
            messages[found[1]] = _fields(body)
    return messages


def _ts_number(source: str, name: str) -> float:
    """TypeScript の ``name = 数;`` の数（``_`` の区切りも読む）。"""
    (value,) = re.findall(rf"\b{name} = ([\d._]+);", source)
    return float(value.replace("_", ""))


def _ts_regex(source: str, name: str) -> re.Pattern:
    """``const NAME = /…/;`` の正規表現（ここで使う形は Python と JavaScript で同じ意味）。"""
    (pattern,) = re.findall(rf"\b{name} =\s*/(.+)/;", source)
    return re.compile(pattern)


def _ts_strings(source: str, pattern: str) -> set[str]:
    """``pattern`` の 1 つ目のグループ（配列 · Set の中身）にある文字列。"""
    (listed,) = re.findall(pattern, source, flags=re.DOTALL)
    return set(re.findall(r'"(\w+)"', listed))


class TestActions:
    """action の名前と ``server_message`` の種類が、拡張機能と backend で同じ。"""

    def test_client_actions_match_the_consumer(self):
        """拡張機能が送る action は、両サービスの consumer が受け付ける action と同じ。"""
        assert (
            AnimePartyConsumer.available_actions == DmmPartyConsumer.available_actions
        )
        assert (
            _actions(OUTGOING_TS) | FRONTEND_ONLY_ACTIONS
            == AnimePartyConsumer.available_actions
        )

    def test_server_actions_match_format(self):
        """拡張機能が受け取る action は、``format.py`` の送るメッセージと同じ。"""
        server_actions = {
            message.model_fields["action"].default
            for message in ResponseBaseFormat.__subclasses__()
        }

        assert _actions(INCOMING_TS) | FRONTEND_ONLY_ACTIONS == server_actions

    def test_server_message_types_match_the_ones_the_backend_sends(self):
        """``server_message`` の種類は、backend が送るものと同じ。"""
        # prettier が型を折り返しても読めるよう、":" の後の空白（改行を含む）を許す。
        (union,) = re.findall(r"message_type:\s*([^;]+);", INCOMING_TS)
        sent = set()
        for module in (consumers, notify):
            source = Path(module.__file__).read_text()
            sent |= set(re.findall(r'message_type="(\w+)"', source))

        assert set(re.findall(r'"(\w+)"', union)) == sent


class TestMessageFields:
    """メッセージの項目名が両側で食い違わない（片側だけ消す · 名前を変えると落ちる）。"""

    def test_the_extension_reads_only_fields_the_server_sends(self):
        """拡張機能が受け取るメッセージの項目は、backend がすべて持っている。

        backend が多く持つのはよい（例: ``operation_notification`` の ``room_id`` は拡張機能が読まない）。
        """
        senders = {
            message.model_fields["action"].default: message
            for message in ResponseBaseFormat.__subclasses__()
        }

        incoming = _messages(INCOMING_TS)
        assert incoming
        for action, fields in incoming.items():
            assert fields <= set(senders[action].model_fields), action

    def test_the_server_reads_every_field_the_extension_sends(self):
        """拡張機能が送るメッセージの項目は、backend がすべて読む（黙って捨てられる項目が無い）。"""
        outgoing = _messages(OUTGOING_TS)
        # 対応表に無い action が増えたら、ここで気付く。
        assert set(outgoing) == set(REQUEST_MODELS)
        for action, fields in outgoing.items():
            model = REQUEST_MODELS[action]
            read = set(model.model_fields) if model else set()
            assert fields - {"action", "request_id"} <= read - {"action"}, action

    def test_shared_shapes_have_the_same_fields(self):
        """入れ子の形（参加者 · 再生状態 · プレイヤーの状態 · 常設ルーム）は項目が同じ。"""
        interfaces = _interfaces(PROTOCOL_TS)

        for name, model in (
            ("User", User),
            ("PlaybackState", PlaybackState),
            ("PlayerOption", Option),
            ("SyncOption", Option),
            ("FixedRoomRef", FixedRoomRef),
        ):
            assert _fields(interfaces[name]) == set(model.model_fields), name

    def test_op_result_statuses_match_the_extension(self):
        """``op_result`` の ``status`` は 3 つ（配っただけの操作も ``applied``）で、両側で同じ。"""
        (union,) = re.findall(r'status: ("\w+"(?:\s*\|\s*"\w+")*);', INCOMING_TS)
        allowed = set(OpResult.model_fields["status"].annotation.__args__)

        assert set(re.findall(r'"(\w+)"', union)) == allowed
        assert set(consumers._RESULT_STATUS) == set(playback.Status)
        assert set(consumers._RESULT_STATUS.values()) == allowed

    def test_the_reasons_the_extension_checks_are_ones_the_server_gives(self):
        """拡張機能が見分ける断りの理由（``one_way`` など）は、backend が返す理由にある。"""
        given = set()
        for module in (playback, repository):
            source = Path(module.__file__).read_text()
            given |= set(
                re.findall(r'Outcome\(Status\.REJECTED, \w+, "(\w+)"\)', source)
            )
        checked = set()
        for path in (REPO_ROOT / "extension/src").rglob("*.ts"):
            checked |= set(re.findall(r'reason === "(\w+)"', path.read_text()))

        assert checked
        assert checked <= given


class TestReactionsAndEffects:
    """リアクション · エフェクトの種類が、拡張機能 · 統計のページと同じ。"""

    def test_reaction_names_match_the_extension(self):
        """既定のリアクションの名前は、拡張機能の ``REACTION_TYPES`` と同じ。"""
        reactions_ts = _read("extension/src/domain/reactions.ts")

        assert _ts_strings(reactions_ts, r"REACTION_TYPES = \[(.*?)\]") == set(
            ReactionType.names
        )

    def test_reaction_labels_match_the_stats_page(self):
        """統計 API は ``reaction_type`` に label を返し、フロントはそれをキーに引く。"""
        reactions = _read("frontend/src/components/stats/Reactions.tsx")
        (meta,) = re.findall(
            r"const REACTION_META.*?= \{(.*?)\n\};", reactions, flags=re.DOTALL
        )

        assert set(re.findall(r"^\s+(\w+): \{", meta, flags=re.MULTILINE)) == set(
            ReactionType.labels
        )

    def test_effect_names_match_the_extension(self):
        """統計に数えるエフェクトの種類は、拡張機能の一覧（``EFFECT_TYPES``）と同じ。"""
        effects_ts = _read("extension/src/domain/effects.ts")

        assert _ts_strings(effects_ts, r"EFFECT_TYPES = \[(.*?)\]") == set(
            EffectType.values
        )

    def test_effect_names_match_the_stats_page(self):
        """統計 API は ``effect_type`` に種類の値を返し、フロントはそれをキーに引く。"""
        effects = _read("frontend/src/components/stats/Effects.tsx")
        (meta,) = re.findall(
            r"const EFFECT_META.*?= \{(.*?)\n\};", effects, flags=re.DOTALL
        )

        assert set(re.findall(r"^\s+(\w+): \{", meta, flags=re.MULTILINE)) == set(
            EffectType.values
        )


class TestFixedRooms:
    """常設ルームのコード · 鍵の形と数の上限が、backend · 拡張機能 · 公開サイトで同じ。"""

    def test_room_icons_match_the_shared_list(self):
        """常設ルームのアイコンの一覧（``packages/ui``）の既定は backend の既定と同じで、どのキーも保存できる。"""
        icons = _read("packages/ui/src/roomIcons.tsx")
        (default,) = re.findall(r'DEFAULT_ROOM_ICON = "(\w+)";', icons)
        (listed,) = re.findall(
            r"ROOM_ICONS: Record<string, IconType> = \{(.*?)\n\};",
            icons,
            flags=re.DOTALL,
        )
        keys = re.findall(r"^\s+(\w+),", listed, flags=re.MULTILINE)

        assert default == DEFAULT_FIXED_ROOM_ICON
        assert default in keys
        assert len(keys) == len(set(keys)) > 1
        assert all(fixed_rooms.clean_icon(key) == key for key in keys)

    def test_code_shapes_tell_rooms_and_fixed_rooms_apart_the_same_way(self):
        """共有 URL のコードを、どちらの側も長さで同じように見分ける（ルーム 11 文字 · 常設ルーム 12 文字）。"""
        lobby = _read("frontend/src/infrastructure/lobby.ts")
        extension = _read("extension/src/domain/fixedRooms.ts")
        any_code = _ts_regex(lobby, "ROOM_CODE_PATTERN")
        fixed_codes = [
            _ts_regex(lobby, "FIXED_ROOM_CODE_PATTERN"),
            _ts_regex(extension, "FIXED_ROOM_CODE_PATTERN"),
        ]
        room, fixed = codes.new_room_code(), codes.new_fixed_room_code()
        samples = [
            room,
            fixed,
            room[:-1],
            fixed + "a",
            room[:-1] + "-",
            fixed[:-1] + "_",
        ]

        for sample in samples:
            is_fixed = codes.is_fixed_room_code(sample)
            assert bool(any_code.fullmatch(sample)) == (
                codes.is_room_code(sample) or is_fixed
            ), sample
            for pattern in fixed_codes:
                assert bool(pattern.fullmatch(sample)) == is_fixed, sample

    def test_owner_keys_have_the_same_shape(self):
        """拡張機能が持つオーナーの鍵の形（32 バイトの base64url）は、backend が受け付ける形と同じ。"""
        storage = _read("extension/src/infrastructure/storage/fixedRoomStorage.ts")
        pattern = _ts_regex(storage, "OWNER_KEY_PATTERN")
        key = "A" * 41 + "-_"

        for sample in (key, key[:-1], key + "A", key[:-1] + "+", key[:-1] + "="):
            accepted = fixed_rooms.hash_owner_key(sample) is not None
            assert bool(pattern.fullmatch(sample)) == accepted, sample

    @pytest.mark.parametrize(
        "path",
        ["extension/PRIVACY.md", "frontend/src/app/privacy/page.tsx"],
        ids=["source", "site"],
    )
    def test_history_limit_matches_the_privacy_policy(self, path):
        """視聴履歴を残す行数は、プライバシーポリシー（正本の PRIVACY.md と公開サイトの写し）に書いた数と同じ
        （利用者への約束）。"""
        privacy = _read(path)

        counts = re.findall(r"新しい方から\s*(\d+)\s*件", privacy)
        counts += re.findall(r"the latest (\d+)", privacy)

        assert len(counts) >= 2
        assert {int(count) for count in counts} == {fixed_rooms.HISTORY_LIMIT}

    def test_privacy_policy_copies_have_the_same_date(self):
        """公開サイトのプライバシーポリシーは正本の写し。最終更新日も揃える（片方だけ直すと食い違う）。"""
        (source,) = re.findall(
            r"最終更新日: (\d{4}-\d{2}-\d{2})", _read("extension/PRIVACY.md")
        )
        (site,) = re.findall(
            r'UPDATED_AT = "(\d{4}-\d{2}-\d{2})"',
            _read("frontend/src/app/privacy/page.tsx"),
        )

        assert site == source

    def test_limits_match_the_extension(self):
        """名前の長さと、1 つの鍵で持てる数の上限は、拡張機能の画面の上限と同じ。"""
        extension = _read("extension/src/domain/fixedRooms.ts")

        assert (
            _ts_number(extension, "FIXED_ROOM_NAME_MAX_LENGTH")
            == FIXED_ROOM_NAME_MAX_LENGTH
        )
        assert (
            _ts_number(extension, "MAX_OWNED_FIXED_ROOMS")
            == fixed_rooms.MAX_FIXED_ROOMS_PER_OWNER
        )


class TestReconnect:
    """拡張機能が入り直すかどうかを、サーバーの閉じ方で正しく決める。"""

    def test_the_extension_gives_up_only_on_the_close_codes_meant_for_it(self):
        """入り直さないのは、検証エラー（1008）と取って代わられた接続（4001）だけ。

        離席になる閉じ方（こちらの不具合の 1011 · Pod の入れ替えの 1012）で諦めると、戻ってこられない。
        """
        session = _read("extension/src/application/RoomSession.ts")
        (listed,) = re.findall(r"NO_RECONNECT_CLOSE_CODES.*?\[(.*?)\]", session)

        assert {int(code) for code in re.findall(r"\d+", listed)} == {
            consumers.CLOSE_POLICY_VIOLATION,
            consumers.CLOSE_SUPERSEDED,
        }


class TestPlaybackRules:
    """再生状態の規則に関わる値を、拡張機能 · タイマー画面が同じに見込む。"""

    def test_nav_hints_match_the_extension(self):
        """話を移す操作（「次の話」など）の一覧は、拡張機能と同じ。"""
        assert _ts_strings(PROTOCOL_TS, r"NAV_HINTS = \[(.*?)\]") == playback.NAV_HINTS

    def test_the_timer_skips_the_same_nav_hints(self):
        """タイマー画面は、話を移す操作の配信を再生状態として読まない（押した人の値のまま配られる）。"""
        timer = _read("frontend/src/infrastructure/ws/timerClient.ts")

        assert (
            _ts_strings(timer, r"NAV_HINTS[^=]*= new Set\(\[(.*?)\]")
            == playback.NAV_HINTS
        )

    def test_the_extension_sends_only_seeks_the_server_would_not_drop(self):
        """手元の操作とみなす幅が、サーバーが「同じ」として捨てる幅より狭いと、捨てられる操作を送り続ける。"""
        playback_ts = _read("extension/src/domain/playback.ts")

        assert (
            _ts_number(playback_ts, "SEEK_DETECT_PLAYING") > playback.SEEK_NOOP_PLAYING
        )
        assert _ts_number(playback_ts, "SEEK_DETECT_PAUSED") > playback.SEEK_NOOP_PAUSED

    def test_the_extension_expects_the_same_adopt_tolerance(self):
        """拡張機能は、再生 / 停止の操作でサーバーが位置を採るかどうかを、同じ幅で見込む。"""
        playback_ts = _read("extension/src/domain/playback.ts")

        assert _ts_number(playback_ts, "ADOPT_TOLERANCE") == playback.ADOPT_TOLERANCE

    def test_an_in_sync_viewer_finishing_the_video_stops_the_timeline(self):
        """合っている人（ずれは合わせ直しの幅まで）が見終えた知らせを、サーバーが「まだ早い」と捨てない。"""
        playback_ts = _read("extension/src/domain/playback.ts")

        assert (
            _ts_number(playback_ts, "DRIFT_TOLERANCE_PLAYING") < playback.END_TOLERANCE
        )


class TestFakeServer:
    """拡張機能のテストの偽のサーバー（``fakeServer.mjs``）は、サーバーの規則を写している。数がずれたら意味が無い。"""

    FAKE = _read("extension/tests/sync/fakeServer.mjs")

    def test_the_fake_server_uses_the_same_numbers(self):
        """規則の閾値と、流量の上限が同じ。"""
        for name in (
            "ADOPT_TOLERANCE",
            "END_TOLERANCE",
            "MAX_TIME",
            "SEEK_NOOP_PLAYING",
            "SEEK_NOOP_PAUSED",
            "MAX_SAMPLE_AGE_MS",
            "MAX_SAMPLE_AHEAD_MS",
        ):
            assert _ts_number(self.FAKE, name) == getattr(playback, name), name

        (rates,) = re.findall(
            r"const ACTION_RATES = \{(.*?)\n\};", self.FAKE, flags=re.DOTALL
        )
        found = re.findall(
            r"(\w+):\s*\{\s*burst:\s*([\d.]+),\s*perSecond:\s*([\d.]+),?\s*\}", rates
        )
        # 読めない書き方の項目（数に ``_`` を入れた · キーの順が違う）を、比べずに飛ばさない。
        assert len(found) == rates.count("burst:") >= 4
        for action, burst, per_second in found:
            rate = ACTION_RATES[action]
            assert (float(burst), float(per_second)) == (rate.burst, rate.per_second)

    def test_the_fake_server_moves_on_the_same_nav_hints(self):
        """話を移す操作の一覧が同じ。"""
        assert (
            _ts_strings(self.FAKE, r"NAV_HINTS = new Set\(\[(.*?)\]")
            == playback.NAV_HINTS
        )

    def test_the_fake_server_tells_the_sender_the_same_status(self):
        """送り主へ返す ``op_result`` の ``status``（配っただけの操作は ``applied``）が同じ。"""
        (listed,) = re.findall(
            r"const RESULT_STATUS = \{(.*?)\n\};", self.FAKE, flags=re.DOTALL
        )

        assert dict(re.findall(r'(\w+): "(\w+)"', listed)) == {
            status.value: value for status, value in consumers._RESULT_STATUS.items()
        }
