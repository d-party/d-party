"""クライアントが送る文字列の長さの上限。長すぎるものは弾かずに切り詰める。

拡張機能の入力制限は WebSocket を直に叩けば迂回できる。保存する値（ユーザー名 · アイコン · 話 · 題名）の
上限は ``models.py``、配信するだけの値（操作名 · 再生状態 · 操作の id など）の上限は ``format.py`` の定数で、
配信するだけの値にも上限を付ける（ルームの全接続へ渡るので）。

壊れたフレームと JSON に無い数は ``test_malformed_frames.py``、``option`` の値の文字列への直し方は
``test_format.py`` が受け持つ。サービスごとの ``part_id`` の上限で切った話が ``Room.meta`` へどう入るか
（DMM TV の ``season/content`` の形）は ``test_dmm_consumer.py`` が受け持つ。
"""

import secrets
import uuid
from typing import get_args

import pytest
lazy from pydantic import BaseModel

from . import fixed_rooms, presence
from .codes import is_fixed_room_code, new_fixed_room_code
from .consumers import AnimePartyConsumer, DmmPartyConsumer
from .factories import CREATE_OPTION, stored_room
from .format import (
    EFFECT_TYPE_MAX_LENGTH,
    FIXED_CODE_MAX_LENGTH,
    OP_ID_MAX_LENGTH,
    OPERATION_MAX_LENGTH,
    OPTION_SRC_MAX_LENGTH,
    OPTION_VALUE_MAX_LENGTH,
    OWNER_KEY_MAX_LENGTH,
    PART_ID_RECEIVE_MAX_LENGTH,
    REACTION_TYPE_MAX_LENGTH,
    RESUME_TOKEN_MAX_LENGTH,
    CreateRequest,
    EffectRequest,
    JoinRequest,
    OperationNotificationRequest,
    Option,
    PingRequest,
    ReactionRequest,
    SpectateRequest,
    VideoOperationRequest,
)
from .models import (
    DEFAULT_USER_ICON,
    DEFAULT_USER_NAME,
    DMM_PART_ID_MAX_LENGTH,
    PART_ID_MAX_LENGTH,
    SERVICES,
    TITLE_MAX_LENGTH,
    USER_ICON_MAX_LENGTH,
    USER_NAME_MAX_LENGTH,
)
from .testing import (
    connect,
    create,
    recv_until,
    room_with_guests,
    round_trip,
    send_action,
)

# 検証を通る最小の入力（ここへ 1 つの項目だけを差し替える）。
REQUIRED: dict[type[BaseModel], dict] = {
    CreateRequest: {"part_id": "1", "user_name": "host"},
    JoinRequest: {"room_id": str(uuid.uuid4()), "user_name": "guest"},
    VideoOperationRequest: {"operation": "seeked", "option": CREATE_OPTION},
    OperationNotificationRequest: {"operation": "seeked"},
    Option: CREATE_OPTION,
}
# クライアントが送る文字列の項目と、その上限。
TEXT_LIMITS = [
    (CreateRequest, "part_id", PART_ID_RECEIVE_MAX_LENGTH),
    (CreateRequest, "user_name", USER_NAME_MAX_LENGTH),
    (CreateRequest, "user_icon", USER_ICON_MAX_LENGTH),
    (CreateRequest, "title", TITLE_MAX_LENGTH),
    (CreateRequest, "fixed_code", FIXED_CODE_MAX_LENGTH),
    (CreateRequest, "owner_key", OWNER_KEY_MAX_LENGTH),
    (JoinRequest, "user_name", USER_NAME_MAX_LENGTH),
    (JoinRequest, "user_icon", USER_ICON_MAX_LENGTH),
    (JoinRequest, "resume_token", RESUME_TOKEN_MAX_LENGTH),
    (VideoOperationRequest, "operation", OPERATION_MAX_LENGTH),
    (VideoOperationRequest, "title", TITLE_MAX_LENGTH),
    (VideoOperationRequest, "op_id", OP_ID_MAX_LENGTH),
    (VideoOperationRequest, "from_part_id", PART_ID_RECEIVE_MAX_LENGTH),
    (OperationNotificationRequest, "operation", OPERATION_MAX_LENGTH),
    (Option, "src", OPTION_SRC_MAX_LENGTH),
    (Option, "paused", OPTION_VALUE_MAX_LENGTH),
    (Option, "rate", OPTION_VALUE_MAX_LENGTH),
    (Option, "part_id", PART_ID_RECEIVE_MAX_LENGTH),
]
# 文字列でない値と、その代わりに使う値。
NOT_TEXT = [
    (CreateRequest, "part_id", 123, ""),
    (CreateRequest, "user_name", {"nested": True}, DEFAULT_USER_NAME),
    (CreateRequest, "user_icon", 123, DEFAULT_USER_ICON),
    (CreateRequest, "title", ["t"], ""),
    (CreateRequest, "fixed_code", 123, ""),
    (CreateRequest, "owner_key", None, ""),
    (JoinRequest, "user_name", None, DEFAULT_USER_NAME),
    (JoinRequest, "user_icon", ["i"], DEFAULT_USER_ICON),
    (JoinRequest, "resume_token", 123, ""),
    (VideoOperationRequest, "operation", 1, ""),
    (VideoOperationRequest, "op_id", 1, None),
    (VideoOperationRequest, "from_part_id", 1, None),
    (OperationNotificationRequest, "operation", None, ""),
]


def _takes_text(annotation: object) -> bool:
    """型注釈が文字列を受け取るか（``Annotated`` · ``| None`` の中も見る）。"""
    return annotation is str or any(_takes_text(arg) for arg in get_args(annotation))


def _ids(table) -> list[str]:
    """表の行の id（``モデル.項目``）。"""
    return [f"{row[0].__name__}.{row[1]}" for row in table]


class TestReceivedText:
    """受信の検証（``format.py`` の ``*Request``）は、文字列を上限まで切り詰め、弾かない。"""

    @pytest.mark.parametrize("over", [0, 1], ids=["at_the_limit", "one_over"])
    @pytest.mark.parametrize(
        ("model", "field", "limit"), TEXT_LIMITS, ids=_ids(TEXT_LIMITS)
    )
    def test_is_clipped_to_the_limit(self, model, field, limit, over):
        """上限ちょうどはそのまま、1 文字超えたら上限まで切る。"""
        validated = model.model_validate(
            {**REQUIRED[model], field: "x" * (limit + over)}
        )

        assert getattr(validated, field) == "x" * limit

    @pytest.mark.parametrize(
        ("model", "field", "value", "expected"), NOT_TEXT, ids=_ids(NOT_TEXT)
    )
    def test_a_value_that_is_not_text_falls_back(self, model, field, value, expected):
        """文字列でない値は検証エラーにせず、既定の値にする（接続を切らない）。"""
        validated = model.model_validate({**REQUIRED[model], field: value})

        assert getattr(validated, field) == expected

    @pytest.mark.parametrize(
        ("field", "valid", "accepted"),
        [
            ("fixed_code", new_fixed_room_code(), is_fixed_room_code),
            (
                "owner_key",
                secrets.token_urlsafe(32),
                lambda key: fixed_rooms.hash_owner_key(key) is not None,
            ),
        ],
        ids=["fixed_code", "owner_key"],
    )
    def test_a_clipped_code_or_key_does_not_become_a_valid_one(
        self, field, valid, accepted
    ):
        """常設ルームのコード · オーナーの鍵は、長すぎる値を切っても正しい値に化けない。

        上限は正しい値の長さより長く取ってあり、正しい値の後ろに何か付いたものは、切っても形が合わない。
        """
        assert accepted(valid), "正しい値は受け付ける（前提の確認）"

        validated = CreateRequest.model_validate(
            {**REQUIRED[CreateRequest], field: valid + "x" * 100}
        )

        assert not accepted(getattr(validated, field))

    def test_every_text_field_has_a_limit(self):
        """クライアントが送る文字列の項目には、どれも上限がある（項目を足したら上限も足す）。

        ``room_id`` · ``client_time`` · ``reaction_type`` · ``effect_type`` は文字列として持たない
        （UUID · 数として読むか、長さを見て捨てる）。
        """
        requests = (
            *REQUIRED,
            SpectateRequest,
            PingRequest,
            ReactionRequest,
            EffectRequest,
        )
        text_fields = {
            (model, name)
            for model in requests
            for name, field in model.model_fields.items()
            if _takes_text(field.annotation)
        }

        assert text_fields == {(model, field) for model, field, _ in TEXT_LIMITS}

    def test_a_part_id_is_received_up_to_the_longest_service(self):
        """どのサービスのルームかは検証の後で決まるので、受信ではどのサービスの話の id も収まる長さにする。"""
        longest = max(service.part_id_max_length for service in SERVICES)

        assert longest == PART_ID_RECEIVE_MAX_LENGTH


@pytest.mark.django_db(transaction=True)
class TestStoredValues:
    """ルームを作るときに保存する値（在室情報 · ルームの行）は、上限まで切り詰めて保存する。"""

    @pytest.mark.parametrize(
        ("consumer", "part_id_limit"),
        [
            (AnimePartyConsumer, PART_ID_MAX_LENGTH),
            (DmmPartyConsumer, DMM_PART_ID_MAX_LENGTH),
        ],
        ids=["anime", "dmm"],
    )
    @pytest.mark.parametrize("over", [0, 1], ids=["at_the_limit", "one_over"])
    async def test_create_keeps_values_up_to_the_limit(
        self, consumer, part_id_limit, over
    ):
        """名前 · アイコン · 題名と、そのサービスの話の id の長さまでを保存し、応答にも同じ値を返す。"""
        communicator = await connect(consumer)

        created = await create(
            communicator,
            user_name="n" * (USER_NAME_MAX_LENGTH + over),
            user_icon="i" * (USER_ICON_MAX_LENGTH + over),
            title="t" * (TITLE_MAX_LENGTH + over),
            part_id="1" * (part_id_limit + over),
        )

        expected = {
            "user_name": "n" * USER_NAME_MAX_LENGTH,
            "user_icon": "i" * USER_ICON_MAX_LENGTH,
        }
        assert {k: created["user"][k] for k in expected} == expected
        (member,) = presence.list_members(created["room_id"])
        assert {k: member[k] for k in expected} == expected
        room = await stored_room(created["room_id"])
        assert (room.title, room.part_id) == (
            "t" * TITLE_MAX_LENGTH,
            "1" * part_id_limit,
        )
        assert created["state"]["part_id"] == "1" * part_id_limit
        await communicator.disconnect()


@pytest.mark.django_db(transaction=True)
class TestRelayedValues:
    """配信するだけの値も、上限まで切り詰めてから配る（ルームの全接続へ渡るので）。"""

    async def test_an_applied_operation_relays_clipped_values(self):
        """状態を変えた操作の配信と送り主への結果は、切り詰めた題名 · 操作の id · ``src`` を載せる。"""
        party = await room_with_guests()

        await send_action(
            party.host,
            "video_operation",
            operation="loaded",
            option={
                **CREATE_OPTION,
                "part_id": "2",
                "src": "s" * (OPTION_SRC_MAX_LENGTH + 1),
            },
            from_part_id="1",
            base_rev=party.created["state"]["rev"],
            title="t" * (TITLE_MAX_LENGTH + 1),
            op_id="o" * (OP_ID_MAX_LENGTH + 1),
        )

        result = await recv_until(party.host, "op_result")
        assert (result["status"], result["op_id"]) == (
            "applied",
            "o" * OP_ID_MAX_LENGTH,
        )
        relayed = await recv_until(party.guests[0], "video_operation")
        assert relayed["title"] == "t" * TITLE_MAX_LENGTH
        assert relayed["op_id"] == "o" * OP_ID_MAX_LENGTH
        assert relayed["option"]["src"] == "s" * OPTION_SRC_MAX_LENGTH
        await party.close()

    async def test_values_relayed_as_sent_are_clipped(self):
        """送り主の値のまま配るもの（話を移す操作の ``option`` · 操作の通知）も、上限まで切ってから配る。"""
        party = await room_with_guests()
        guest = party.guests[0]

        # 「次の話」は状態を変えずに、送り主の ``option`` のまま配る。
        await send_action(
            party.host,
            "video_operation",
            operation="next",
            option={
                **CREATE_OPTION,
                "paused": "p" * (OPTION_VALUE_MAX_LENGTH + 1),
                "rate": "r" * (OPTION_VALUE_MAX_LENGTH + 1),
            },
        )
        await send_action(
            party.host,
            "operation_notification",
            operation="o" * (OPERATION_MAX_LENGTH + 1),
        )

        option = (await recv_until(guest, "video_operation"))["option"]
        assert (option["paused"], option["rate"]) == (
            "p" * OPTION_VALUE_MAX_LENGTH,
            "r" * OPTION_VALUE_MAX_LENGTH,
        )
        notified = await recv_until(guest, "operation_notification")
        assert notified["operation"] == "o" * OPERATION_MAX_LENGTH
        await party.close()

    @pytest.mark.parametrize(
        ("action", "field", "limit"),
        [
            ("reaction", "reaction_type", REACTION_TYPE_MAX_LENGTH),
            ("effect", "effect_type", EFFECT_TYPE_MAX_LENGTH),
        ],
    )
    async def test_a_type_longer_than_the_limit_is_dropped(self, action, field, limit):
        """リアクション · エフェクトの種類は切り詰めず、上限を超えたら配らない（上限ちょうどは配る）。

        切り詰めると別の種類に化けうるので、捨てる。
        """
        party = await room_with_guests()

        await send_action(party.host, action, **{field: "x" * (limit + 1)})
        await send_action(party.host, action, **{field: "x" * limit})

        # 同じ送り主からの配信は送った順に届く。最初に届いたのが上限ちょうどのものなら、長い方は配られていない。
        assert (await party.guests[0].receive_json_from())[field] == "x" * limit
        await party.close()


@pytest.mark.django_db(transaction=True)
class TestPartIdOfTheService:
    """話の id は、受信ではどのサービスでも収まる長さに切るだけ。このサービスの話の id として長すぎる操作は断る。

    ``Room.meta`` に保存できる長さを超えた話へ、タイムラインだけが移ってしまわないように。
    """

    @pytest.mark.parametrize(
        ("consumer", "part_id", "result", "first", "room_part_id"),
        [
            pytest.param(
                AnimePartyConsumer,
                "9" * PART_ID_MAX_LENGTH,
                ("applied", ""),
                "video_operation",
                "9" * PART_ID_MAX_LENGTH,
                id="anime-at_the_limit",
            ),
            pytest.param(
                AnimePartyConsumer,
                "9" * (PART_ID_MAX_LENGTH + 1),
                ("rejected", "part_mismatch"),
                "operation_notification",
                "1",
                id="anime-one_over",
            ),
            pytest.param(
                DmmPartyConsumer,
                "9" * DMM_PART_ID_MAX_LENGTH,
                ("applied", ""),
                "video_operation",
                "9" * DMM_PART_ID_MAX_LENGTH,
                id="dmm-at_the_limit",
            ),
        ],
    )
    async def test_a_part_id_too_long_for_the_service_neither_moves_nor_reaches_anyone(
        self, consumer, part_id, result, first, room_part_id
    ):
        """上限ちょうどの話へは移り、1 文字超えたら ``part_mismatch`` で断って、ルームの話も配信も変えない。"""
        party = await room_with_guests(consumer=consumer)

        await send_action(
            party.host,
            "video_operation",
            operation="loaded",
            option={**CREATE_OPTION, "part_id": part_id},
            from_part_id="1",
            base_rev=party.created["state"]["rev"],
            op_id="x1",
        )
        # 操作の後に送った通知が先に届けば、操作は配られていない（同じ送り主からの配信は送った順に届く）。
        await send_action(party.host, "operation_notification", operation="sentinel")

        replied = await recv_until(party.host, "op_result")
        assert (replied["status"], replied["reason"]) == result
        assert (await party.guests[0].receive_json_from())["action"] == first
        # 話が移ったときの ``Room.meta`` の書き換えまで済ませる。
        await round_trip(party.host)
        assert (await stored_room(party.room_id)).part_id == room_part_id
        await party.close()
