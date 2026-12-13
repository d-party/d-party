"""Pydantic models describing the WebSocket message protocol.

The wire format is part of the public contract shared with the Chrome extension
(``extension/src/domain/protocol.ts``) and the front-end, so field names,
``action`` values and nesting must not change.

Note: ``SerializeAsAny`` is required on the ``response`` field so that, under
pydantic v2, subclass-specific fields are kept when serializing a field typed
as the ``ResponseBaseFormat`` base class.
"""

import math
import re
from typing import Annotated, Any, Literal, overload
from uuid import UUID
lazy from collections.abc import Callable

from pydantic import (
    BaseModel,
    BeforeValidator,
    Field,
    FiniteFloat,
    SerializeAsAny,
    ValidationInfo,
    field_validator,
)
from pydantic_core import PydanticUseDefault

from .models import (
    DEFAULT_USER_ICON,
    DEFAULT_USER_NAME,
    DMM_PART_ID_MAX_LENGTH,
    PART_ID_MAX_LENGTH,
    TITLE_MAX_LENGTH,
    USER_ICON_MAX_LENGTH,
    USER_NAME_MAX_LENGTH,
)
from .playback import Operation as PlaybackOperation
from .playback import Playback, clean_rate, clean_time


class User(BaseModel):
    """A participant. ``user_icon`` is a react-icons (Font Awesome 6) key."""

    user_id: UUID
    user_name: str
    user_icon: str = DEFAULT_USER_ICON
    is_host: bool = False


# 再生状態（``Option``）の ``paused`` / ``rate`` と ``src`` の上限。配信するだけで保存はしない。
# 拡張機能が送るのは ``"True"`` / ``"1.25"`` 程度。``src`` は video 要素の src 属性で、
# どのクライアントも読まないが、URL として収まる長さを残す。
OPTION_VALUE_MAX_LENGTH = 64
OPTION_SRC_MAX_LENGTH = 2048
# 列の長さはサービスで違う。受信時は最も長いものへ切り、consumer がサービスの長さで判断する
# （DMM TV の ``season/content`` は ``OPTION_VALUE_MAX_LENGTH`` を超えうる）。
PART_ID_RECEIVE_MAX_LENGTH = max(PART_ID_MAX_LENGTH, DMM_PART_ID_MAX_LENGTH)


class Option(BaseModel):
    """再生状態。"""

    # NaN / Infinity は json.dumps で JSON に無いトークンになり、受け手の JSON.parse が
    # フレームごと捨てる。
    time: FiniteFloat
    src: str | None
    paused: str
    rate: str
    part_id: str

    @field_validator("paused", "rate", "part_id", mode="before")
    @classmethod
    def _coerce_to_str(cls, value, info: ValidationInfo):
        # The extension compares the Python repr (`option.paused === "False"`),
        # so bools and numbers are stringified with str(). Anything else (None,
        # lists, objects) is left for validation to reject.
        if isinstance(value, bool | int | float):
            value = str(value)
        max_length = (
            PART_ID_RECEIVE_MAX_LENGTH
            if info.field_name == "part_id"
            else OPTION_VALUE_MAX_LENGTH
        )
        return value[:max_length] if isinstance(value, str) else value

    @field_validator("src", mode="before")
    @classmethod
    def _clip_src(cls, value):
        return value[:OPTION_SRC_MAX_LENGTH] if isinstance(value, str) else value

    @property
    def is_paused(self) -> bool:
        """``paused`` は bool を文字列にしたもの（``"True"`` / ``"False"``）。"""
        return self.paused.strip().lower() in {"true", "1"}

    @classmethod
    def from_playback(
        cls, playback: Playback, now_ms: int, src: str | None = None
    ) -> Option:
        """``now_ms`` の時点のタイムラインを、これまでの形（文字列の ``paused`` / ``rate``）にする。

        タイムラインを読まない受け手（タイマー画面）は、届いた時点の位置として読む。
        """
        return cls(
            time=playback.position(now_ms),
            src=src,
            paused=str(playback.paused),
            rate=f"{playback.rate:g}",
            part_id=playback.part_id,
        )


class PlaybackState(BaseModel):
    """ルームの再生状態（タイムライン）。``at``（サーバー時刻 ms）の時点で ``time``（秒）にいる。

    受け手は ``rev`` が手元より大きいものだけを当て、再生中の位置は
    ``time + (サーバーの今 - at) × rate`` で求める。
    """

    rev: int
    part_id: str
    time: float
    paused: bool
    rate: float
    at: int

    @overload
    @classmethod
    def of(cls, playback: Playback) -> PlaybackState: ...

    @overload
    @classmethod
    def of(cls, playback: None) -> None: ...

    @overload
    @classmethod
    def of(cls, playback: Playback | None) -> PlaybackState | None: ...

    @classmethod
    def of(cls, playback: Playback | None) -> PlaybackState | None:
        if playback is None:
            return None
        return cls.model_validate(playback, from_attributes=True)


# --- クライアント → サーバ -------------------------------------------------------
# 余分なキー（``request_id`` や、古い拡張機能が送る ``user_id`` など）は無視する。
#
# 拡張機能側の入力制限は WebSocket を直接叩けば迂回できる。長すぎる文字列は弾かずに
# 切り詰め、DB の桁あふれ（接続断）と過大なブロードキャストを防ぐ。

# 保存できない文字。組の無いサロゲート（JSON の ``"\ud800"``）は UTF-8 にできず、PostgreSQL · 在室情報の Redis ·
# 本番の channel layer（channels_redis の msgpack）· ログ（stdout）のどこにも書けない。NUL（``"\u0000"``）は
# PostgreSQL の text · jsonb に書けない。正しい組は ``json.loads`` が 1 文字にまとめるので、読んだ後に残るのは
# 組になっていないものだけ。
_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")
# 保存できない文字のエスケープ（\u0000 · \ud800〜\udfff）。エスケープしたバックスラッシュの ``\\ud800`` にも
# 当たるが、たどるだけで済む。
_UNSTORABLE_ESCAPE = re.compile(r"\\u(?:0000|[dD][89a-fA-F])")
REPLACEMENT_CHARACTER = "\ufffd"


def _may_hold_unstorable(text: str) -> bool:
    """読んだ値に保存できない文字が出てきうるか。元の文字列にそのエスケープか、生のその文字があるときだけ。

    1 つの正規表現でまとめて探すより、部分文字列の検索で先に絞る方が速い（ふつうのフレームを重くしない）。
    生の NUL は JSON の文字列に書けない（``json.loads`` が弾く）ので、生で探すのは ASCII でない文字だけ。
    """
    if "\\u" in text and _UNSTORABLE_ESCAPE.search(text):
        return True
    return not text.isascii() and _UNSTORABLE.search(text) is not None


def replace_unstorable_characters(content: dict[str, Any], text: str) -> dict[str, Any]:
    """``text`` を読んだ ``content`` の文字列（値とキー）の保存できない文字を U+FFFD に置き換える（その場で書き換える）。

    項目ごとの検証より前に 1 か所で済ませ、後から足した項目でも漏れないようにする。弾かない（長すぎる
    文字列と同じ。壊れた文字が題名に混じっただけのホストを切らない）。

    ``text`` にもとになるものが無ければたどらない（ほとんどのフレーム）。入れ子は再帰でなく手元のスタックで
    たどる（64 KiB のフレームの深い入れ子で ``RecursionError`` にしない）。
    """
    if not _may_hold_unstorable(text):
        return content
    pending: list[dict[str, Any] | list[Any]] = [content]
    while pending:
        node = pending.pop()
        entries: Any
        if type(node) is dict:
            for key in [key for key in node if _UNSTORABLE.search(key)]:
                node[_UNSTORABLE.sub(REPLACEMENT_CHARACTER, key)] = node.pop(key)
            entries = node.items()
        else:
            entries = enumerate(node)
        # 既にあるキー · 位置へ書き戻すだけなので、回しながら書き換えてよい（大きさは変わらない）。
        for index, value in entries:
            kind = type(value)
            if kind is str:
                if _UNSTORABLE.search(value):
                    node[index] = _UNSTORABLE.sub(REPLACEMENT_CHARACTER, value)
            elif (kind is dict or kind is list) and value:
                pending.append(value)
    return content


# 永続化しない（配信するだけの）値の上限。
OPERATION_MAX_LENGTH = 32
# 再接続用の値（``repository._enter`` が作る。UUID + 乱数で 69 文字）。
RESUME_TOKEN_MAX_LENGTH = 128
# 操作の id（拡張機能が操作ごとに作る乱数。送り主が自分の操作の結果を見分ける）。
OP_ID_MAX_LENGTH = 64
REACTION_TYPE_MAX_LENGTH = 32
EFFECT_TYPE_MAX_LENGTH = 32


def _clipped(max_length: int, default: str = ""):
    """``max_length`` へ切り詰める。文字列でなければ ``default``。"""

    def clip(value: object) -> str:
        return value[:max_length] if isinstance(value, str) else default

    return BeforeValidator(clip)


# consumer がサービスの列の長さへ切る。
PartId = Annotated[str, _clipped(PART_ID_RECEIVE_MAX_LENGTH)]
Title = Annotated[str, _clipped(TITLE_MAX_LENGTH)]
UserName = Annotated[str, _clipped(USER_NAME_MAX_LENGTH, DEFAULT_USER_NAME)]
UserIcon = Annotated[str, _clipped(USER_ICON_MAX_LENGTH, DEFAULT_USER_ICON)]
Operation = Annotated[str, _clipped(OPERATION_MAX_LENGTH)]


ResumeToken = Annotated[str, _clipped(RESUME_TOKEN_MAX_LENGTH)]


def _optional[T](read: Callable[[object], T]) -> BeforeValidator:
    """読めない値（型が違う · 範囲外）を、検証エラーにせず「無い」として扱う（項目の既定値になる）。"""

    def convert(value: object) -> T:
        try:
            return read(value)
        except TypeError, ValueError, OverflowError:
            raise PydanticUseDefault from None

    return BeforeValidator(convert)


def _read_count(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError
    return value


def _read_millis(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise TypeError
    if not math.isfinite(value):
        raise ValueError
    return int(value)


def _read_op_id(value: object) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError
    return value[:OP_ID_MAX_LENGTH]


def _read_part_id(value: object) -> str:
    if not isinstance(value, str):
        raise TypeError
    return value[:PART_ID_RECEIVE_MAX_LENGTH]


# 当て終えていた rev（0 以上の整数）。
Revision = Annotated[int, _optional(_read_count)]
# サーバー時刻（ms）。
Millis = Annotated[int | None, _optional(_read_millis)]
OpId = Annotated[str | None, _optional(_read_op_id)]
OptionalPartId = Annotated[str | None, _optional(_read_part_id)]


# 常設ルームのコードとオーナーの鍵。形は ``fixed_rooms`` が確かめるので、ここでは長さだけを抑える
# （ちょうどの長さへ切ると、長すぎる値が別の正しい値に化ける）。
FIXED_CODE_MAX_LENGTH = 32
OWNER_KEY_MAX_LENGTH = 64
FixedCode = Annotated[str, _clipped(FIXED_CODE_MAX_LENGTH)]
OwnerKey = Annotated[str, _clipped(OWNER_KEY_MAX_LENGTH)]


class CreateRequest(BaseModel):
    part_id: PartId
    user_name: UserName
    user_icon: UserIcon = DEFAULT_USER_ICON
    title: Title = ""
    # 作った人のプレイヤーの状態。ルームのタイムラインをここから始める。無ければ（更新していない
    # 拡張機能）、ホストの次の操作か定期報告から始める（``playback.decide``）。
    option: Option | None = None
    at: Millis = None
    # 常設ルームに読み込むときだけ付ける（共有 URL のコード）。そのときのルームは常設ルームの集まりになり、
    # 続いていた前の集まりは閉じる（そこにいた人へは ``room_moved``）。
    fixed_code: FixedCode = ""
    # オーナーだけが読み込める常設ルームへ読み込むときの、オーナーの鍵。
    owner_key: OwnerKey = ""


class JoinRequest(BaseModel):
    # UUID でない値は検証エラーにせず、存在しないルームとして扱う。
    room_id: Any = None
    user_name: UserName
    user_icon: UserIcon = DEFAULT_USER_ICON
    # 切断から戻るときに付ける（create / join の応答で渡した値）。合わなければ、新しい参加者
    # として入室させる。文字列でない値は無いものとして扱う。
    resume_token: ResumeToken = ""


class SpectateRequest(BaseModel):
    room_id: Any = None


class VideoOperationRequest(BaseModel):
    operation: Operation
    option: Option
    title: Title | None = None
    # 送り主が操作の結果（``op_result``）を見分ける id。無ければ結果を返さない。
    op_id: OpId = None
    # 送った時点で当て終えていた再生状態の rev。無い · 読めなければ 0（どの状態よりも古い。
    # 定期報告なら、行き違ったものとして断られる）。
    base_rev: Revision = 0
    # ``option`` を採った時刻の見積もり（サーバー時刻 ms）。
    at: Millis = None
    # ``loaded`` で話を移したとき、移る前にいた話。
    from_part_id: OptionalPartId = None

    def to_playback_operation(self) -> PlaybackOperation:
        return playback_operation(
            self.operation,
            self.option,
            at=self.at,
            base_rev=self.base_rev,
            from_part_id=self.from_part_id,
            title=self.title,
        )


def playback_operation(kind: str, option: Option, **fields: Any) -> PlaybackOperation:
    """検証済みの ``option`` を再生操作にする。``fields`` は ``at`` · ``base_rev`` など。"""
    return PlaybackOperation(
        kind=kind,
        part_id=option.part_id,
        time=clean_time(option.time),
        paused=option.is_paused,
        rate=clean_rate(option.rate),
        **fields,
    )


class PingRequest(BaseModel):
    # 送った時刻（クライアントの時計）。そのまま返すだけ。
    client_time: Any = None

    @property
    def echoed(self) -> float:
        value = self.client_time
        if isinstance(value, bool) or not isinstance(value, int | float):
            return 0.0
        try:
            echoed = float(value)
        except OverflowError:
            # float に収まらない整数（JSON の整数は桁数に上限が無い）。
            return 0.0
        return echoed if math.isfinite(echoed) else 0.0


class OperationNotificationRequest(BaseModel):
    operation: Operation


class ReactionRequest(BaseModel):
    # 文字列でない・長すぎるものは配信しない（consumer が捨てる）。
    reaction_type: Any = None

    @property
    def is_valid(self) -> bool:
        return (
            isinstance(self.reaction_type, str)
            and len(self.reaction_type) <= REACTION_TYPE_MAX_LENGTH
        )


class EffectRequest(BaseModel):
    # 文字列でない・長すぎるものは配信しない（consumer が捨てる）。種類の一覧は拡張機能が持ち
    # （``extension/src/domain/effects.ts``）、知らない種類は受け手が捨てる。統計に数えるのは
    # ``models.EffectType`` にある種類だけ。
    effect_type: Any = None

    @property
    def is_valid(self) -> bool:
        return (
            isinstance(self.effect_type, str)
            and len(self.effect_type) <= EFFECT_TYPE_MAX_LENGTH
        )


# --- サーバ → クライアント -------------------------------------------------------


def _omitted_when_none() -> Any:
    """値が無ければ、キーごと送らない（タイムラインに対応する前と同じ形のメッセージになる）。"""
    return Field(default=None, exclude_if=lambda value: value is None)


class ResponseBaseFormat(BaseModel):
    """Base class for outgoing messages; the client dispatches on ``action``."""

    action: str


class FixedRoomRef(BaseModel):
    """ルームを今の集まりにしている常設ルーム。共有 URL は ``code`` で作る。"""

    code: str
    name: str
    # react-icons (Font Awesome 6) のキー。
    icon: str


class Join(ResponseBaseFormat):
    action: str = "join"
    room_id: UUID
    # 共有 URL（``/room?code=...``）に載せるコード。常設ルームの集まりでは常設ルームのコード。
    room_code: str
    user: User
    # 本人にだけ返す。切断から戻るときの join に付けると、同じ参加者として戻れる。
    resume_token: str = ""
    # 今の再生状態（状態の無いルームでは None）と、サーバー時刻（ms）。
    state: PlaybackState | None = _omitted_when_none()
    server_time: int | None = _omitted_when_none()
    # 常設ルームの集まりなら、その常設ルーム。
    fixed_room: FixedRoomRef | None = _omitted_when_none()


class Leave(ResponseBaseFormat):
    action: str = "leave"
    user: User


class Create(ResponseBaseFormat):
    action: str = "create"
    room_id: UUID
    room_code: str
    user: User
    resume_token: str = ""
    state: PlaybackState | None = _omitted_when_none()
    server_time: int | None = _omitted_when_none()
    fixed_room: FixedRoomRef | None = _omitted_when_none()


class RoomMoved(ResponseBaseFormat):
    """常設ルームに別の作品が読み込まれた。前の集まりにいた全員へ、閉じる直前に送る。

    受け手は新しい集まり（``service`` の再生ページの ``part_id`` の話 · ``room_id``）へ移る。
    URL は載せない（受け手がサービスの再生ページの URL を組む。外の URL へ飛ばす口を作らない）。
    続けて ``room_deleted`` も届く（これを知らない版の拡張機能のため）。
    """

    action: str = "room_moved"
    # ``Service.slug``（``anime-store`` / ``dmm-tv``）。
    service: str
    part_id: str
    room_id: UUID
    title: str = ""
    # 読み込んだ人。
    user: User


class VideoOperation(ResponseBaseFormat):
    action: str = "video_operation"
    room_id: UUID
    operation: str
    user: User
    # 届いた時点の位置（タイムラインを知らない受け手用）。
    option: Option
    # タイマー画面がエピソードの切り替えに追従するために使う。
    title: str | None = None
    # 送り主が付けた操作の id（付けていなければ無い）。
    op_id: str | None = _omitted_when_none()
    # 操作を当てた後の再生状態。拡張機能はこれだけを見る。
    state: PlaybackState | None = _omitted_when_none()


class OpResult(ResponseBaseFormat):
    """``op_id`` を付けた ``video_operation`` の結果。送り主にだけ返す。

    ``status`` は ``applied``（状態を変えた · 配った）/ ``noop``（今の状態と同じ）/
    ``rejected``（``reason``: ``one_way`` · ``part_mismatch`` · ``not_host`` · ``stale`` ·
    ``unknown_operation`` · ``no_state``）。``state`` は今の再生状態。
    """

    action: str = "op_result"
    op_id: str
    status: Literal["applied", "noop", "rejected"]
    reason: str = ""
    state: PlaybackState | None = None


class Pong(ResponseBaseFormat):
    """``ping`` への応答。時計の差の見積もりと、取りこぼしの検出（``rev``）に使う。"""

    action: str = "pong"
    client_time: float
    server_time: int
    # 今の再生状態の rev（状態の無いルームでは 0）。
    rev: int


class OperationNotification(ResponseBaseFormat):
    action: str = "operation_notification"
    room_id: UUID
    operation: str
    user: User


class Reaction(ResponseBaseFormat):
    action: str = "reaction"
    reaction_type: str
    # 拡張機能が「ユーザー名 : リアクション」を表示するために使う。
    user: User


class Effect(ResponseBaseFormat):
    """画面全体に出す演出（花火など）。配信するだけで、保存も集計もしない。"""

    action: str = "effect"
    effect_type: str
    # 拡張機能が「ユーザー名 が 〜 を送りました」を表示するために使う。
    user: User


class SyncResponse(ResponseBaseFormat):
    """``sync_request`` への答え。サーバーが持つ再生状態から、聞いた本人へ直接返す。"""

    action: str = "sync_response"
    state: PlaybackState


class UserAdd(ResponseBaseFormat):
    action: str = "user_add"
    user: User


class ServerMessage(ResponseBaseFormat):
    action: str = "server_message"
    # ``failed_load``: 常設ルームに読み込めなかった（常設ルームが無い · オーナーだけが読み込める）。
    # ``failed_create``: 接続元が作れるルームの数を超えた（``consumers.ROOM_CREATION_LIMIT``）。続けて 1008 で閉じる。
    message_type: Literal[
        "failed_join",
        "failed_spectate",
        "failed_load",
        "failed_create",
        "host_change",
        "room_deleted",
    ]


class UserList(ResponseBaseFormat):
    action: str = "user_list"
    user_list: list[User]


class SpectateAck(ResponseBaseFormat):
    """spectate への応答。最初の video_operation より前に現在の作品を伝える。"""

    action: str = "spectate"
    room_id: UUID
    part_id: str
    title: str = ""
    # 今の再生状態（届いた時点の位置）。状態の無いルームでは None。
    option: Option | None = _omitted_when_none()


class RoomSetting(ResponseBaseFormat):
    """ルーム設定。create / join のときは本人へ、更新されたら全員へ送る。

    ``update_setting`` の入力もこの形で、省いた項目は ``False`` になる。
    """

    action: str = "room_setting"
    one_way: bool = False
    owner_leave_delete: bool = False
    disable_reaction: bool = False


# --- channel layer の封筒 -------------------------------------------------------
# ``type`` が consumer のハンドラ名になる。サブクラスごとに決める。


class BaseGroupSend(BaseModel):
    sender_channel_name: str
    response: SerializeAsAny[ResponseBaseFormat]


class GroupSend(BaseGroupSend):
    """送信者以外へ。"""

    type: str = "group_send"


class RoomSend(BaseGroupSend):
    """送信者を含む全員へ。"""

    type: str = "room_send"


class HostSend(BaseGroupSend):
    """ホストだけへ。"""

    type: str = "host_send"


class SettingSend(BaseGroupSend):
    """全員へ。各 consumer が設定のキャッシュを更新できるよう専用ハンドラへ振り分ける。"""

    type: str = "setting_send"
