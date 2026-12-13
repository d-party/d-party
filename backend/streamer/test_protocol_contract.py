"""backend と拡張機能・フロントの間の契約が、両側で同じ値になっていることのテスト。

``format.py`` ⇔ ``extension/src/domain/protocol.ts`` は手で書いて揃えている。backend の
テストは backend の実装としか比べられないので、ここで TypeScript 側の定義を読んで比べる。
"""

import re
from pathlib import Path

from . import consumers, fixed_rooms, notify, playback
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .format import ResponseBaseFormat
from .models import DEFAULT_FIXED_ROOM_ICON, EffectType, ReactionType
from .throttle import ACTION_RATES

REPO_ROOT = Path(__file__).resolve().parents[2]
PROTOCOL_TS = (REPO_ROOT / "extension/src/domain/protocol.ts").read_text()
OUTGOING_TS, INCOMING_TS = PROTOCOL_TS.split("// Incoming (server -> client).")

# タイマー画面（frontend）だけが使い、拡張機能の protocol.ts には無いアクション。
FRONTEND_ONLY_ACTIONS = {"spectate"}


def _actions(typescript: str) -> set[str]:
    return set(re.findall(r'^\s+action: "(\w+)";', typescript, flags=re.MULTILINE))


def test_client_actions_match_the_consumer():
    # dアニメストアと DMM TV の consumer は同じ基底の action をそのまま使う。
    assert AnimePartyConsumer.available_actions == DmmPartyConsumer.available_actions
    assert (
        _actions(OUTGOING_TS) | FRONTEND_ONLY_ACTIONS
        == AnimePartyConsumer.available_actions
    )


def test_server_actions_match_format():
    server_actions = {
        message.model_fields["action"].default
        for message in ResponseBaseFormat.__subclasses__()
    }

    assert _actions(INCOMING_TS) | FRONTEND_ONLY_ACTIONS == server_actions


def test_server_message_types_match_the_ones_the_backend_sends():
    # prettier が型を折り返しても読めるよう、":" の後の空白（改行を含む）を許す。
    (union,) = re.findall(r"message_type:\s*([^;]+);", INCOMING_TS)
    sent = set()
    for module in (consumers, notify):
        source = Path(module.__file__).read_text()
        sent |= set(re.findall(r'message_type="(\w+)"', source))

    assert set(re.findall(r'"(\w+)"', union)) == sent


def test_reaction_names_match_the_extension():
    reactions_ts = (REPO_ROOT / "extension/src/domain/reactions.ts").read_text()
    (names,) = re.findall(r"REACTION_TYPES = \[(.*?)\]", reactions_ts, flags=re.DOTALL)

    assert set(re.findall(r'"(\w+)"', names)) == set(ReactionType.names)


def test_reaction_labels_match_the_stats_page():
    """統計 API は ``reaction_type`` に label を返し、フロントはそれをキーに引く。"""
    reactions = (REPO_ROOT / "frontend/src/components/stats/Reactions.tsx").read_text()
    (meta,) = re.findall(
        r"const REACTION_META.*?= \{(.*?)\n\};", reactions, flags=re.DOTALL
    )

    assert set(re.findall(r"^\s+(\w+): \{", meta, flags=re.MULTILINE)) == set(
        ReactionType.labels
    )


def test_effect_names_match_the_extension():
    """統計に数えるエフェクトの種類は、拡張機能の一覧（``EFFECT_TYPES``）と同じ。"""
    effects_ts = (REPO_ROOT / "extension/src/domain/effects.ts").read_text()
    (names,) = re.findall(r"EFFECT_TYPES = \[(.*?)\]", effects_ts, flags=re.DOTALL)

    assert set(re.findall(r'"(\w+)"', names)) == set(EffectType.values)


def test_effect_names_match_the_stats_page():
    """統計 API は ``effect_type`` に種類の値を返し、フロントはそれをキーに引く。"""
    effects = (REPO_ROOT / "frontend/src/components/stats/Effects.tsx").read_text()
    (meta,) = re.findall(
        r"const EFFECT_META.*?= \{(.*?)\n\};", effects, flags=re.DOTALL
    )

    assert set(re.findall(r"^\s+(\w+): \{", meta, flags=re.MULTILINE)) == set(
        EffectType.values
    )


def test_room_icons_match_the_shared_list():
    """常設ルームのアイコンの一覧（``packages/ui``）の既定は backend の既定と同じで、どのキーも保存できる。"""
    icons = (REPO_ROOT / "packages/ui/src/roomIcons.tsx").read_text()
    (default,) = re.findall(r'DEFAULT_ROOM_ICON = "(\w+)";', icons)
    (listed,) = re.findall(
        r"ROOM_ICONS: Record<string, IconType> = \{(.*?)\n\};", icons, flags=re.DOTALL
    )
    keys = re.findall(r"^\s+(\w+),", listed, flags=re.MULTILINE)

    assert default == DEFAULT_FIXED_ROOM_ICON
    assert default in keys
    assert len(keys) == len(set(keys)) > 1
    assert all(fixed_rooms.clean_icon(key) == key for key in keys)


def _ts_number(source: str, name: str) -> float:
    (value,) = re.findall(rf"\b{name} = ([\d._]+);", source)
    return float(value.replace("_", ""))


def test_nav_hints_match_the_extension():
    (names,) = re.findall(r"NAV_HINTS = \[(.*?)\]", PROTOCOL_TS, flags=re.DOTALL)

    assert set(re.findall(r'"(\w+)"', names)) == playback.NAV_HINTS


def test_the_timer_skips_the_same_nav_hints():
    """タイマー画面は、話を移す操作の配信を再生状態として読まない（押した人の値のまま配られる）。"""
    timer = (REPO_ROOT / "frontend/src/infrastructure/ws/timerClient.ts").read_text()
    (names,) = re.findall(r"NAV_HINTS[^=]*= new Set\(\[(.*?)\]", timer, flags=re.DOTALL)

    assert set(re.findall(r'"(\w+)"', names)) == playback.NAV_HINTS


def test_the_extension_sends_only_seeks_the_server_would_not_drop():
    """手元の操作とみなす幅が、サーバーが「同じ」として捨てる幅より狭いと、捨てられる操作を送り続ける。"""
    playback_ts = (REPO_ROOT / "extension/src/domain/playback.ts").read_text()

    assert _ts_number(playback_ts, "SEEK_DETECT_PLAYING") > playback.SEEK_NOOP_PLAYING
    assert _ts_number(playback_ts, "SEEK_DETECT_PAUSED") > playback.SEEK_NOOP_PAUSED


def test_the_extension_expects_the_same_adopt_tolerance():
    """拡張機能は、再生 / 停止の操作でサーバーが位置を採るかどうかを、同じ幅で見込む。"""
    playback_ts = (REPO_ROOT / "extension/src/domain/playback.ts").read_text()

    assert _ts_number(playback_ts, "ADOPT_TOLERANCE") == playback.ADOPT_TOLERANCE


def test_an_in_sync_viewer_finishing_the_video_stops_the_timeline():
    """合っている人（ずれは合わせ直しの幅まで）が見終えた知らせを、サーバーが「まだ早い」と捨てない。"""
    playback_ts = (REPO_ROOT / "extension/src/domain/playback.ts").read_text()

    assert _ts_number(playback_ts, "DRIFT_TOLERANCE_PLAYING") < playback.END_TOLERANCE


def test_the_fake_server_of_the_extension_tests_uses_the_same_numbers():
    """拡張機能のテストは、サーバーの規則を写した偽のサーバーで動く。数字がずれたら意味が無い。"""
    fake = (REPO_ROOT / "extension/tests/sync/fakeServer.mjs").read_text()

    for name in (
        "ADOPT_TOLERANCE",
        "END_TOLERANCE",
        "MAX_TIME",
        "SEEK_NOOP_PLAYING",
        "SEEK_NOOP_PAUSED",
        "MAX_SAMPLE_AGE_MS",
        "MAX_SAMPLE_AHEAD_MS",
    ):
        assert _ts_number(fake, name) == getattr(playback, name), name

    (rates,) = re.findall(r"const ACTION_RATES = \{(.*?)\n\};", fake, flags=re.DOTALL)
    found = re.findall(
        r"(\w+):\s*\{\s*burst:\s*([\d.]+),\s*perSecond:\s*([\d.]+),?\s*\}", rates
    )
    # 読めない書き方の項目（数に ``_`` を入れた · キーの順が違う）を、比べずに飛ばさない。
    assert len(found) == rates.count("burst:") >= 4
    for action, burst, per_second in found:
        rate = ACTION_RATES[action]
        assert (float(burst), float(per_second)) == (rate.burst, rate.per_second)
