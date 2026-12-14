"""同時視聴の WebSocket consumer。メッセージの形は ``format.py``、永続化は ``repository.py``。"""

import asyncio
import functools
import json
import logging
import time
import uuid
import weakref
from typing import ClassVar, Literal

from channels.consumer import get_handler_name
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from channels.layers import get_channel_layer
from pydantic import BaseModel, ValidationError

from d_party.client_ip import client_key_from_headers

from . import repository
from .fixed_rooms import Episode, LoadRefusedError
from .format import (
    BaseGroupSend,
    Create,
    CreateRequest,
    Effect,
    EffectRequest,
    FixedRoomRef,
    GroupSend,
    HostSend,
    Join,
    JoinRequest,
    Leave,
    OperationNotification,
    OperationNotificationRequest,
    OpResult,
    Option,
    PingRequest,
    PlaybackState,
    Pong,
    Reaction,
    ReactionRequest,
    ResponseBaseFormat,
    RoomMoved,
    RoomSend,
    RoomSetting,
    ServerMessage,
    SettingSend,
    SpectateAck,
    SpectateRequest,
    SyncResponse,
    User,
    UserAdd,
    UserList,
    VideoOperation,
    VideoOperationRequest,
    playback_operation,
    replace_unstorable_characters,
)
from .models import ANIME_STORE, DMM_TV, EffectType, ReactionType, Room, Service
from .playback import NAV_HINTS, Outcome, Status
from .presence import Member, RoomLostError
from .throttle import ActionThrottle

logger = logging.getLogger(__name__)

# RFC 6455 の close code。
CLOSE_NORMAL = 1000
CLOSE_POLICY_VIOLATION = 1008
CLOSE_INTERNAL_ERROR = 1011
# 同じ参加者が別の接続で戻ってきたので、古いほうを閉じる。
CLOSE_SUPERSEDED = 4001
# 自分から去った切断（閉じる操作 · タブを閉じた · code なしの close）。これ以外の切断
# （サーバーの再起動 1012 · 回線の断 1006 など）は、戻ってくるかもしれないので離席にする。
DEPARTING_CLOSE_CODES = frozenset({1000, 1001, 1005})

# 1 フレームの文字数の上限。uvicorn の ws_max_size（d_party/workers.py の
# WS_MAX_SIZE。こちらはバイト数）が先に切るが、設定漏れでも json.loads に巨大な入力を
# 渡さない。
MAX_FRAME_LENGTH = 64 * 1024

# ログに載せる action 名の長さの上限（値はクライアントが決める）。
MAX_LOGGED_ACTION_LENGTH = 64

# 1 つの worker が受け付ける WebSocket の接続の数。接続 1 本ごとにメモリを使うので、上限が無いと
# 接続を張り続けるだけで Pod が OOM で落ち、全員のルームが切れる（Helm の values.yaml の django の
# resources を参照。worker 3 つで 1Gi なら約 2,000 接続まで）。uvicorn の ``limit_concurrency`` は
# WebSocket の upgrade を数えないので、ここで数える。超えた接続は受け付けずに閉じる（再接続の途中の
# 拡張機能は間を空けてつなぎ直す。最初の接続なら「接続に失敗」を出し、利用者がやり直す）。
MAX_CONNECTIONS_PER_WORKER = 500
# この worker で受け付けた接続（consumer）。数で持たず弱参照の集合にする。相手が切れた直後の送信で
# ``ClientDisconnected`` が上がるなどして ``disconnect`` を通らずに consumer が終わっても、consumer が
# 片付けば集合から消える（数だと戻らずに漏れ続け、いずれ全員を断る）。
_connections: weakref.WeakSet[BasePartyConsumer] = weakref.WeakSet()
# 上限で断ったことを記録した時刻（monotonic）。断るたびに書くとログがあふれるので、間を空ける。
CONNECTION_REFUSED_LOG_INTERVAL_SECONDS = 60.0
_connection_refused_logged_at: float | None = None

# ルームにいない接続（create / join / spectate を送らない · ルームが閉じた後も開いたまま）を閉じるまでの
# 秒数。拡張機能とタイマー画面は、つないだらすぐに送る（拡張機能の再接続は 1 回の試行を 10 秒で見切る）。
# 何もしない接続で worker の接続の枠を埋めさせない。
IDLE_TIMEOUT_SECONDS = 30.0

# 1 つのルームに入れる人数（離席中の人も数える）。入室のたびに全員へ一覧を配るので、上限が無いと
# 人数の 3 乗で増える配信で worker を止められる。満員なら ``failed_join`` を返す。worker をまたいで
# 同時に入った分だけ、わずかに超えることはある。
MAX_ROOM_MEMBERS = 200

# 1 つの接続元（``CF-Connecting-IP``。IPv6 は /56 でまとめる）が ``ROOM_CREATION_WINDOW_SECONDS`` の間に
# 作れるルームの数（常設ルームへの読み込みも 1 つ作る）。閉じたルームの行は統計（日ごとのルーム数）の
# ために残るので、作る回数に上限が無いと DB が際限なく増える。ヘッダーが無い接続（クラスタ内 · dev）は
# 数えない（nginx の訪問者ごとの上限と同じ）。
ROOM_CREATION_LIMIT = 30
ROOM_CREATION_WINDOW_SECONDS = 60 * 60


def action():
    """クライアントから呼べるハンドラの印。メッセージの ``action`` の値がメソッド名になる。"""

    def decorator(func):
        func.is_party_action = True
        return func

    return decorator


class ActionRejectedError(Exception):
    """受け付けない action（未知の action · action の無いメッセージ）。

    エラーを返すだけで接続は切らない。応答の形（``errors`` · ``response_status`` など）は
    以前使っていた djangochannelsrestframework のものを引き継いでいる。
    """

    status_code = 405

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def _loggable_action(action: object) -> str | None:
    return None if action is None else str(action)[:MAX_LOGGED_ACTION_LENGTH]


def _frame_content(text_data: str | None) -> dict | None:
    """フレームを action のメッセージとして読む。読めなければ ``None``。

    ``self`` キーはハンドラへ ``**content`` で展開したときに引数の束縛で TypeError になり、
    ``action`` が文字列でないと ``available_actions`` の検索で落ちる。ここで弾く。
    保存できない文字（組の無いサロゲート · NUL）は、弾かずに U+FFFD に置き換える
    （``format.replace_unstorable_characters``）。
    """
    if not text_data or len(text_data) > MAX_FRAME_LENGTH:
        return None
    try:
        content = json.loads(text_data)
    # JSONDecodeError と整数の桁数の上限は ValueError。閉じない深い入れ子は、スタックの大きさに
    # よっては上の文字数の内でも json の C 実装がスタックの上限に届き、RecursionError になる
    # （8 MiB のスタックで "[" が 5 万個ほど）。
    except ValueError, RecursionError:
        return None
    if not isinstance(content, dict) or "self" in content:
        return None
    if not isinstance(content.get("action", ""), str):
        return None
    return replace_unstorable_characters(content, text_data)


# 最後の 1 人が抜けてもこの秒数はルームを残す。ホストのリロードや瞬断で
# ゲストの共有リンクが failed_join にならないようにするため。予約はプロセスごとに
# 持つので、別ワーカーへの再参加は cancel できないが、削除直前の生存確認で守られる。
ROOM_GRACE_SECONDS = 60.0
_pending_room_deletes: dict[str, asyncio.Task] = {}


def _cancel_pending_room_delete(group: str) -> bool:
    """まだ閉じ始めていない猶予つきの削除の予約を取り消す。取り消したら ``True``。"""
    task = _pending_room_deletes.pop(group, None)
    if task and not task.done():
        task.cancel()
        return True
    return False


def _schedule_room_delete(room: Room, delay: float = ROOM_GRACE_SECONDS) -> None:
    group = _group_of(room)
    _cancel_pending_room_delete(group)

    async def delete_after() -> None:
        try:
            await asyncio.sleep(delay)
            # 閉じ始めたら取り消させない（DB のスレッドに入った処理は止まらず、取り消すと記録だけが抜ける）。
            # 入りかけの接続は、閉じた後の読み直しで RoomLostError に当たって知らされる。
            if _pending_room_deletes.get(group) is task:
                del _pending_room_deletes[group]
            fields = _room_fields(room)
            try:
                closed = await repository.close_room_if_empty(group)
            # このタスクは誰も await しないので、ここで記録しないと例外は GC のときにしか出ない。
            except Exception:
                logger.exception(
                    "failed to close empty room",
                    extra={"event": "room_close_failed", **fields},
                )
            else:
                if closed:
                    logger.info(
                        "room closed",
                        extra={"event": "room_closed", "reason": "empty", **fields},
                    )
                    # 在室者はいないが、観覧（タイマー画面）がいれば終わりを知らせる（知らせないと、
                    # 観覧は閉じたルームに結び付いたまま数え続け、接続も閉じない）。
                    await _notify_room_deleted(room)
        finally:
            # 後から予約し直されたタスクを消さない。
            if _pending_room_deletes.get(group) is task:
                del _pending_room_deletes[group]

    task = asyncio.create_task(delete_after())
    _pending_room_deletes[group] = task


def _group_of(room: Room) -> str:
    return str(room.room_id)


async def _notify_room_deleted(room: Room) -> None:
    """閉じたルームのグループへ ``room_deleted`` を配る（失敗しても記録するだけ）。"""
    try:
        await _group_send(room, ServerMessage(message_type="room_deleted"), RoomSend)
    except Exception:
        logger.exception(
            "failed to notify a closed room",
            extra=_room_fields(room, event="room_notify_failed"),
        )


async def _group_send(
    room: Room,
    response: ResponseBaseFormat,
    envelope: type[BaseGroupSend] = GroupSend,
    *,
    sender: str = "",
) -> None:
    """ルームへ配信する。``sender`` は送り主の接続（接続の外から配るなら空）。"""
    message = envelope(response=response, sender_channel_name=sender)
    await get_channel_layer().group_send(
        _group_of(room), message.model_dump(mode="json")
    )


def _room_fields(room: Room, **fields) -> dict:
    """節目のログの ``extra``。"""
    return {"service": room.service, "room_id": str(room.room_id), **fields}


async def _close_room(room: Room, *, reason: str) -> None:
    """ルームを閉じてから、全員へ ``room_deleted`` を送る。``reason`` はログ用。

    閉じてから知らせる。知らせを受けた接続はルームから外れる（``_detach``）ので、閉じるのに失敗した
    （DB の一時的な失敗など）ルームの接続を外すと、切断しても誰も退室させず、在室者が残る。
    """
    _cancel_pending_room_delete(_group_of(room))
    await repository.close_room(room)
    logger.info(
        "room closed",
        extra=_room_fields(room, event="room_closed", reason=reason),
    )
    # 閉じた後なので、配れなくても（チャンネルレイヤの失敗）呼び出し側を失敗にしない。
    await _notify_room_deleted(room)


async def _close_abandoned_room(room: Room, previous: Room | None) -> None:
    """作った人が在室者になれなかったルームを閉じる。呼び出し側の例外を優先する（ここでは投げない）。

    常設ルームの読み込みなら、常設ルームを前の集まり ``previous`` へ結び付け直してから閉じる（前の集まりに
    いた人には、まだ移動を知らせていない）。誰も入っていないので、入室順の採番も延べ人数に残さない。
    どの段が落ちても次へ進み、ルームを閉じることを先にする（戻せなければ、常設ルームの結び付きは閉じるときに外れる）。
    """
    fields = _room_fields(room, event="room_close_failed")
    if previous is not None:
        try:
            await repository.restore_fixed_session(room, previous)
        except Exception:
            logger.exception("failed to relink the previous session", extra=fields)
    try:
        await repository.forget_entries(room)
    except Exception:
        logger.exception("failed to forget the entries", extra=fields)
    try:
        await _close_room(room, reason="create_failed")
    except Exception:
        logger.exception("failed to close abandoned room", extra=fields)


async def _after_departure(
    room: Room,
    user: Member,
    *,
    owner_leave_delete: bool,
    sender: str = "",
) -> None:
    """``user`` が退室した後の、ルームの後始末（削除 · ホストの委譲 · 残った人への通知）。

    退室した接続（``sender``）からも、戻らなかった離席者の掃除からも呼ぶ。
    """
    if user.is_host and owner_leave_delete:
        await _close_room(room, reason="owner_left")
        return
    users = await repository.list_users(room)
    if not users:
        _schedule_room_delete(room)
    elif user.is_host and await repository.promote_next_host(room):
        logger.info("host changed", extra=_room_fields(room, event="host_changed"))
        await _group_send(
            room, ServerMessage(message_type="host_change"), HostSend, sender=sender
        )
        users = await repository.list_users(room)
    await _group_send(room, Leave(user=_wire_user(user)), sender=sender)
    await _group_send(room, UserList(user_list=users), RoomSend, sender=sender)


# 切断された在室者が戻ってくるのを待つ秒数。この間は在室のまま（一覧に残り、ホストなら
# 委譲しない）で、過ぎたら退室させる。
AWAY_GRACE_SECONDS = 60.0
AWAY_SWEEP_SECONDS = 10.0
# テストでは止める（conftest）。
SWEEPER_ENABLED = True
_sweeper: asyncio.Task | None = None


async def _expire_away(room_id: str, user_id: str) -> None:
    """期限が切れた離席者 1 人を退室させ、ルームの後始末をする。"""
    # 失敗しうる DB の読みは、退室させる前に済ませる（退室だけして後始末が抜けないように）。
    room = await repository.find_alive_room(room_id)
    if room is None:
        # ルームごと終わっていた。印だけ消す。
        await repository.expire_away(room_id, user_id)
        return
    setting = await repository.load_setting(room)
    # 退室させたら後始末まで終える（ワーカーの停止でタスクが取り消されても途中で止めない）。
    await asyncio.shield(_leave_expired(room, user_id, setting.owner_leave_delete))


async def _leave_expired(room: Room, user_id: str, owner_leave_delete: bool) -> None:
    user = await repository.expire_away(str(room.room_id), user_id)
    if not user:
        # もう片付いていた（別のワーカー · 戻ってきた）。
        return
    logger.info(
        "user left: did not come back",
        extra=_room_fields(
            room,
            event="user_left",
            user_id=str(user.user_id),
            is_host=user.is_host,
            remaining=await repository.count_users(room),
            reason="away_expired",
        ),
    )
    await _after_departure(room, user, owner_leave_delete=owner_leave_delete)


async def sweep_away() -> None:
    """戻りを待つ期限が切れた離席者を退室させる。

    期限は Redis に持つので、切断を受けたワーカーが止まっていても（Pod の入れ替え）、
    別のワーカーが片付ける。重なっても ``expire_away`` が 1 つにだけ返す。
    """
    for room_id, user_id in await repository.expired_away():
        try:
            await _expire_away(room_id, user_id)
        # 1 人の失敗で残りの離席者を止めない。
        except Exception:
            logger.exception(
                "failed to expire an away user",
                extra={"event": "away_sweep_failed", "room_id": room_id},
            )


async def _sweep_forever() -> None:
    while True:
        await asyncio.sleep(AWAY_SWEEP_SECONDS)
        try:
            await sweep_away()
        # このタスクは誰も await しない。1 回の失敗で掃除を止めない。
        except Exception:
            logger.exception(
                "failed to sweep away users", extra={"event": "away_sweep_failed"}
            )


def ensure_sweeper() -> None:
    """このワーカーで離席者の掃除を回す。

    ワーカーの起動時（``asgi.py`` の lifespan）に始める。接続が 1 つも来なくても、入れ替え前の
    Pod が残した離席者を片付けるため。lifespan を呼ばないサーバーでも止まらないよう、
    接続のたびにも呼ぶ。
    """
    global _sweeper  # noqa: PLW0603 - ワーカー（イベントループ）ごとに 1 つ
    if not SWEEPER_ENABLED:
        return
    loop = asyncio.get_running_loop()
    if _sweeper is None or _sweeper.done() or _sweeper.get_loop() is not loop:
        _sweeper = loop.create_task(_sweep_forever())


def stop_sweeper() -> None:
    """掃除を止める（ワーカーの停止時）。"""
    global _sweeper  # noqa: PLW0603
    if _sweeper is not None:
        _sweeper.cancel()
        _sweeper = None


def _wire_user(user: Member) -> User:
    return User.model_validate(user, from_attributes=True)


# 観覧（タイマー画面）へ渡す配信。タイマー画面が読むのは再生の操作（位置 · 題名）と終わりの知らせだけ。
# 観覧は在室者の一覧に出ないので、誰がいるか · 何をしたか（参加者の名前 · アイコン · user_id ·
# 入退室 · リアクション）を渡すと、在室者から見えないまま様子をうかがえてしまう。
_SPECTATOR_ACTIONS = frozenset({"video_operation", "server_message"})


def _spectator_view(response: dict) -> dict | None:
    """観覧の接続へ送る形。送らないものは ``None``。操作した人（``user``）は載せない。"""
    if response.get("action") not in _SPECTATOR_ACTIONS:
        return None
    return {key: value for key, value in response.items() if key != "user"}


def _is_room_deleted(response: dict) -> bool:
    return (
        response.get("action") == "server_message"
        and response.get("message_type") == "room_deleted"
    )


def _log_connection_refused(service: Service) -> None:
    """上限で接続を断ったことを、``CONNECTION_REFUSED_LOG_INTERVAL_SECONDS`` に 1 回だけ記録する。"""
    global _connection_refused_logged_at  # noqa: PLW0603
    now = time.monotonic()
    if (
        _connection_refused_logged_at is not None
        and now - _connection_refused_logged_at
        < CONNECTION_REFUSED_LOG_INTERVAL_SECONDS
    ):
        return
    _connection_refused_logged_at = now
    logger.warning(
        "refused a websocket connection: the worker is full (%d)",
        MAX_CONNECTIONS_PER_WORKER,
        extra={
            "event": "connection_refused",
            "service": service.key,
            "limit": MAX_CONNECTIONS_PER_WORKER,
        },
    )


# 送り主へ返す結果（``OpResult.status``）。配っただけの操作も、送り主から見れば受け付けられている。
_RESULT_STATUS: dict[Status, Literal["applied", "noop", "rejected"]] = {
    Status.APPLIED: "applied",
    Status.RELAY: "applied",
    Status.NOOP: "noop",
    Status.REJECTED: "rejected",
}


def _wire_option(
    request: VideoOperationRequest, outcome: Outcome, now_ms: int
) -> Option:
    """配信に載せる、これまでの形の再生状態（タイマー画面が読む）。

    状態を変えた操作とハートビートは、タイムラインの今の位置を載せる。話を移す操作（``NAV_HINTS``）は
    送り主の値のまま渡す（受け手は ``option.part_id`` で、自分のいる話のものかを決める）。
    """
    state = outcome.state
    if state is None or request.operation in NAV_HINTS:
        return request.option
    return Option.from_playback(state, now_ms, request.option.src)


# 入退室などの節目だけを INFO で記録する（``event`` で引ける）。video_operation / reaction /
# sync は 1 ルーム N 人で増幅するので記録しない。``extra`` に載せるのはサービス名・UUID・
# 件数だけで、ユーザー名などの入力は載せない。


def _requested_room_id(value: object) -> str | None:
    """失敗した join / spectate のログ用。UUID として読めた値だけを載せる（それ以外は入力なので出さない）。"""
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        return None


def _member_action(request_model: type[BaseModel] | None = None):
    """入室済みの参加者だけが呼べる action。未入室や spectate の接続からは無視する。

    ハンドラは ``(self, room, user)``、``request_model`` があれば検証済みの入力を加えた
    ``(self, room, user, request)`` で呼ばれる。流量の上限（``throttle.ACTION_RATES``）を
    超えた分は、検証もせずに捨てる。
    """

    def decorator(handler):
        name = handler.__name__

        @action()
        @functools.wraps(handler)
        async def wrapper(self: BasePartyConsumer, **payload) -> None:
            room, user = self._room, self._user
            if room is None or user is None:
                return
            if not self._throttle.allow(name):
                self._log_throttled(name)
                return
            # 基底クラスが足す ``action`` を、同名のフィールドを持つモデルへ流し込まない。
            payload.pop("action", None)
            args = (
                ()
                if request_model is None
                else (request_model.model_validate(payload),)
            )
            try:
                await handler(self, room, user, *args)
            except RoomLostError:
                await self._room_gone(room)

        return wrapper

    return decorator


class BasePartyConsumer(AsyncJsonWebsocketConsumer):
    """同時視聴の consumer の共通実装。

    dアニメストア（``AnimePartyConsumer``）と DMM TV（``DmmPartyConsumer``）は、``service``
    だけを差し替える。接続は自分のサービスのルームにしか入れない。``part_id`` / ``title`` /
    動画の ``option`` は不透明な文字列として中継するだけで、サービス固有のプレイヤーの知識は
    持たない（``part_id`` を DB の ``meta`` に直すのは ``Service``）。
    """

    service: ClassVar[Service]
    # ``@action()`` を付けたメソッドの名前（サブクラスを作るときに集める）。
    available_actions: ClassVar[frozenset[str]] = frozenset()

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        cls.available_actions = frozenset(
            name
            for name in dir(cls)
            if getattr(getattr(cls, name, None), "is_party_action", False)
        )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._room: Room | None = None
        # spectate の接続は参加ユーザーを持たない。
        self._user: Member | None = None
        # ルーム設定のキャッシュ。メッセージごとに DB を引かないため。setting_send で更新する。
        self._setting = RoomSetting()
        # 常設ルームの集まりなら、その常設ルーム（入室の応答に載せる）。
        self._fixed: FixedRoomRef | None = None
        # 閉じた後も、同じ読み込みで届いていたフレームは処理されうる。二重に閉じない。
        self._closing = False
        # 一度ルームに入った（create / join / spectate が通った）。1 つの接続で入れるルームは 1 つだけ。
        # ルームが閉じて外れた（``_detach``）後も、同じ接続で別のルームは作れない · 入れない。
        self._entered = False
        # ルームにいない接続を閉じるタイマー（``_watch_idle``）。
        self._idle_watch: asyncio.Task | None = None
        # 入っているルームが閉じていたことに気付き、知らせ（``room_deleted``）を待っている（``_room_gone``）。
        self._room_gone_noticed = False
        # 入室の応答（create · join）を返した。返す前の拡張機能は ``ping`` を送らない（``_room_gone``）。
        self._answered = False
        # 接続元（``CF-Connecting-IP`` の単位）。ルームを作る回数を数える。無ければ数えない。
        self._client_key: str | None = None
        # action ごとの流量の上限。超えたことは action ごとに 1 回だけ記録する。
        self._throttle = ActionThrottle()
        self._throttled_actions: set[str] = set()
        # 受け口の無い配信の型。型ごとに 1 回だけ記録する。
        self._unknown_envelopes: set[str] = set()

    async def dispatch(self, message):
        """受け口の無い配信は捨てる。

        デプロイの途中は新旧の Pod が同じグループにいて、片方の版にしか無い型の配信（消した型 ·
        足した型）が届く。Channels は受け口の無い型に例外を投げ、後始末（``disconnect``）なしに
        接続を落とすので、ここで止める。
        """
        if getattr(self, get_handler_name(message), None) is None:
            self._log_unknown_envelope(message["type"])
            return
        await super().dispatch(message)

    async def connect(self):
        ensure_sweeper()
        if len(_connections) >= MAX_CONNECTIONS_PER_WORKER:
            _log_connection_refused(self.service)
            # 受け付けずに閉じる（ハンドシェイクは 403 になる）。
            await self.close()
            return
        _connections.add(self)
        self._client_key = client_key_from_headers(self.scope.get("headers", ()))
        await self.accept()
        self._watch_idle()

    async def disconnect(self, close_code):
        self._stop_idle_watch()
        _connections.discard(self)
        await self._leave(
            close_code=close_code,
            may_return=close_code not in DEPARTING_CLOSE_CODES,
        )

    async def receive(self, text_data=None, bytes_data=None, **kwargs):
        """壊れたフレームでも、後始末をしてから接続を閉じる。

        基底クラスは、JSON として読めない・オブジェクトでない・バイナリのフレームで
        例外を投げる。それだと ``handle_exception`` を通らず、``disconnect`` も呼ばれないので、
        在室者が在室のまま残る。
        """
        if self._closing:
            return
        content = _frame_content(text_data)
        if content is None:
            # フレームの中身はログへ出さない。
            kind = "binary" if text_data is None else "text"
            length = len(text_data or bytes_data or "")
            logger.warning(
                "malformed websocket frame (%s, %d chars)",
                kind,
                length,
                extra={
                    "event": "malformed_frame",
                    "service": self.service.key,
                    "kind": kind,
                    "length": length,
                },
            )
            await self._abort(CLOSE_POLICY_VIOLATION)
            return
        try:
            await self.receive_json(content, **kwargs)
        # 上で弾けなかったものの受け皿。ここを抜けると disconnect が呼ばれない。
        except Exception as exc:
            # handle_exception が後始末を始めた後に（切断済みの close などで）出た例外は、
            # もう一度記録して閉じ直さない。
            if self._closing:
                raise
            await self.handle_exception(exc, action=None, request_id=None)

    async def receive_json(self, content, **kwargs):
        """``action`` の名前のハンドラへ振り分ける。``request_id`` は応答に添えるだけ。"""
        request_id = content.pop("request_id", None)
        if "action" not in content:
            await self.handle_exception(
                ActionRejectedError("Unable to find action in message body."),
                action=None,
                request_id=request_id,
            )
            return
        name = content.pop("action")
        if name not in self.available_actions:
            await self.handle_exception(
                ActionRejectedError(f'Method "{name}" not allowed.'),
                action=name,
                request_id=request_id,
            )
            return
        try:
            await getattr(self, name)(request_id=request_id, action=name, **content)
        except Exception as exc:
            await self.handle_exception(exc, action=name, request_id=request_id)

    async def handle_exception(self, exc, action, request_id):
        """想定外の例外では、後始末をしてから接続を閉じる。

        素通しすると ``disconnect`` が呼ばれず、在室者が在室のまま残る（一覧に幽霊が出て、
        ホストなら委譲もされない）。
        """
        fields = {"service": self.service.key, "action": _loggable_action(action)}
        if isinstance(exc, ActionRejectedError):
            # 未知の action や action の無いメッセージ。エラーを返すだけで切らないが、
            # 拡張機能と backend のプロトコルがずれている印なので残す。
            status_code = exc.status_code
            logger.warning(
                "rejected %s message (%d)",
                fields["action"],
                status_code,
                extra={
                    "event": "action_rejected",
                    "status_code": status_code,
                    **fields,
                },
            )
            await self.send_json(
                {
                    "errors": [exc.detail],
                    "data": None,
                    "action": action,
                    "response_status": status_code,
                    "request_id": request_id,
                }
            )
            return
        if isinstance(exc, ValidationError):
            # 入力そのもの（ユーザー名など）はログへ出さない。
            logger.warning(
                "invalid %s message: %s",
                fields["action"],
                exc.errors(include_url=False, include_input=False),
                extra={"event": "invalid_message", **fields},
            )
            code = CLOSE_POLICY_VIOLATION
        else:
            logger.error(
                "unhandled error in action %s",
                fields["action"],
                exc_info=exc,
                extra={"event": "action_failed", **fields},
            )
            code = CLOSE_INTERNAL_ERROR
        await self._abort(code)

    async def _abort(self, code: int) -> None:
        """退室の後始末をしてから、``code`` で接続を閉じる。以後のフレームは ``receive`` が捨てる。"""
        self._closing = True
        try:
            # こちらの不具合（1011）で閉じるなら、戻ってこられるように離席にする。
            await self._leave(close_code=code, may_return=code == CLOSE_INTERNAL_ERROR)
        finally:
            await self.close(code=code)

    # --- action（クライアント → サーバ） ---------------------------------------

    @action()
    async def create(self, **payload):
        if self._entered:
            return
        # 入室の処理の途中で閉じない（入れずに終わる道はどれも接続を閉じる）。
        self._stop_idle_watch()
        request = CreateRequest.model_validate(payload)
        if not await repository.take_room_creation(
            self._client_key, ROOM_CREATION_LIMIT, ROOM_CREATION_WINDOW_SECONDS
        ):
            # 接続元はログに出さない（IP は書かない）。
            logger.warning(
                "create refused: too many rooms from one client",
                extra={"event": "create_limited", "service": self.service.key},
            )
            # 理由を知らせてから閉じる（知らない版の拡張機能は読み飛ばし、「接続に失敗」を出す）。
            # 1008 で閉じられたら入り直さない（作り直しても同じく断られる）。
            await self._reply(ServerMessage(message_type="failed_create"))
            await self._abort(CLOSE_POLICY_VIOLATION)
            return
        # 作った人のプレイヤーの状態は、送られた時点のもの。ルームを作る処理（DB への書き込みなど）の
        # 後の時刻をタイムラインの起点にすると、その時間の分だけルームが作った人より遅れる。
        arrived = await repository.server_time() if request.option else None
        # 受信時はサービスの中で最も長い上限で切っているので、このサービスの上限へ切る。
        part_id = request.part_id[: self.service.part_id_max_length]
        previous = None
        if request.fixed_code:
            loaded = await self._load_fixed_room(request, part_id)
            if loaded is None:
                return
            room, previous = loaded
        else:
            room = await repository.create_room(
                self.service, part_id=part_id, title=request.title
            )
        try:
            user = await repository.add_user(
                room,
                user_name=request.user_name,
                user_icon=request.user_icon,
                conn=self.channel_name,
                is_host=True,
            )
        except Exception:
            # まだ誰も在室していない。ここで閉じないと、作成から 24 時間（close_expired_rooms）まで
            # 在室者 0 人のまま残る（猶予つきの削除は、誰かが抜けたときにしか予約しない）。
            await _close_abandoned_room(room, previous)
            raise
        await self._enter(room, user)
        try:
            await self._finish_create(room, user, request, arrived, previous)
        except RoomLostError:
            # 作った集まりが、入り終える前に閉じられた（常設ルームの URL の再発行が重なった）。
            await self._lost_while_creating(room, previous)

    async def _finish_create(
        self,
        room: Room,
        user: Member,
        request: CreateRequest,
        arrived: int | None,
        previous: Room | None,
    ) -> None:
        """入った後の ``create`` の残り（応答 · 再生状態 · 前の集まりの移動）。集まりが閉じていたら ``RoomLostError``。"""
        if request.fixed_code and not await repository.room_exists(room):
            # 常設ルームの集まりは、読み込んでから入り終えるまでの間に、ほかの処理が閉じうる。
            raise RoomLostError(room)
        logger.info(
            "room created",
            extra=self._log_fields(
                user, event="room_created", fixed_room=self._fixed is not None
            ),
        )
        state, now_ms = await self._start_playback(room, user, request, arrived)
        await self._reply(
            Create(
                room_id=room.room_id,
                room_code=self._fixed.code if self._fixed else room.code,
                user=_wire_user(user),
                resume_token=user.token,
                state=state,
                server_time=now_ms,
                fixed_room=self._fixed,
            )
        )
        self._answered = True
        await self._broadcast_user_list(room)
        # 設定は既定値で作り、クライアントがこの後 update_setting で変える。
        await self._reply(self._setting)
        if previous is not None:
            # 前の集まりの人を閉じた集まりへ移さない（移った先で failed_join になる）。確かめた後に閉じられることは
            # 残る（常設ルームの行のロックは持たない）。
            if not await repository.room_exists(room):
                raise RoomLostError(room)
            await self._move_session(previous, room, user)

    async def _lost_while_creating(self, room: Room, previous: Room | None) -> None:
        """作った集まりが入り終える前に閉じられていた。知らせて外れる。

        前の集まりは移す先が無くなったので、移さずに閉じる（いた人には ``room_deleted``）。
        """
        if previous is not None:
            await _close_room(previous, reason="replaced")
        await self._room_gone(room)

    async def _load_fixed_room(
        self, request: CreateRequest, part_id: str
    ) -> tuple[Room, Room | None] | None:
        """常設ルームに読み込む。``(新しい集まり, 続いていた前の集まり)``。

        読み込めなければ ``failed_load`` を返して接続を閉じ、``None``。
        """
        try:
            self._fixed, room, previous = await repository.load_fixed_room(
                request.fixed_code,
                request.owner_key,
                Episode(
                    self.service,
                    self.service.to_meta(part_id),
                    request.title,
                    request.option.time if request.option else 0.0,
                ),
            )
        except LoadRefusedError:
            # 常設ルームのコードはログに出さない（ルームのコードと同じく、知っていれば入れる値）。
            logger.info(
                "fixed room load refused",
                extra={"event": "fixed_room_load_failed", "service": self.service.key},
            )
            await self._reply(ServerMessage(message_type="failed_load"))
            await self.close()
            return None
        return room, previous

    async def _move_session(self, previous: Room, room: Room, user: Member) -> None:
        """常設ルームの前の集まりにいた全員へ、新しい集まりへ移るよう知らせてから閉じる。"""
        await _group_send(
            previous,
            RoomMoved(
                service=self.service.slug,
                part_id=room.part_id,
                room_id=room.room_id,
                title=room.title,
                user=_wire_user(user),
            ),
            RoomSend,
        )
        await _close_room(previous, reason="replaced")

    async def _start_playback(
        self, room: Room, user: Member, request: CreateRequest, arrived: int | None
    ) -> tuple[PlaybackState | None, int]:
        """作った人のプレイヤーの状態（ホストの最初の操作）から、ルームのタイムラインを始める。

        ``option`` が無ければ状態を持たずに始まり、ホストの次の操作か定期報告から始まる。
        """
        if request.option is None:
            # 応答の ``server_time`` は時計の見積もりに使われるので、ルームを作り終えた今の時刻にする。
            return None, await repository.server_time()
        option = request.option.model_copy(update={"part_id": room.part_id})
        outcome, now_ms = await repository.apply_operation(
            room,
            user,
            playback_operation(
                "create",
                option,
                at=request.at if request.at is not None else arrived,
                title=request.title,
            ),
            one_way=False,
        )
        return PlaybackState.of(outcome.state), now_ms

    @action()
    async def join(self, **payload):
        if self._entered:
            return
        self._stop_idle_watch()
        request = JoinRequest.model_validate(payload)
        room = await self._find_room(request.room_id)
        if room is None:
            logger.info(
                "join failed: room is not alive",
                extra={
                    "event": "join_failed",
                    "service": self.service.key,
                    "room_id": _requested_room_id(request.room_id),
                },
            )
            await self._reply(ServerMessage(message_type="failed_join"))
            await self.close()
            return
        # 入室を書き終える前に猶予つきの削除が走って、入りかけのルームを閉じないようにする（もう閉じ始めて
        # いたら止められない。そのときは下の読み直しが RoomLostError になる）。
        cancelled = _cancel_pending_room_delete(_group_of(room))
        try:
            if request.resume_token and await self._resume(room, request.resume_token):
                return
            user = await repository.add_user_unless_full(
                room,
                user_name=request.user_name,
                user_icon=request.user_icon,
                conn=self.channel_name,
                limit=MAX_ROOM_MEMBERS,
            )
        except Exception:
            # 在室者になれなかった。取り消した削除を予約し直す（走るときに、誰もいないことを確かめ直す）。
            if cancelled:
                _schedule_room_delete(room)
            raise
        if user is None:
            # 満員（在室者がいるので、猶予つきの削除は予約されていなかった）。
            logger.info(
                "join failed: room is full",
                extra={
                    "event": "join_failed",
                    "service": self.service.key,
                    "room_id": str(room.room_id),
                    "reason": "full",
                },
            )
            await self._reply(ServerMessage(message_type="failed_join"))
            await self.close()
            return
        # 在室者になったら、すぐに接続をルームへ結び付ける。この先で失敗しても離席として
        # 片付き、ほかの接続からホストに選ばれたときの host_change も届く。
        await self._enter(room, user)
        # ホストのいないルーム（全員が抜けた後の猶予中 · ホストが抜けて委譲される前）へ入った。
        new_host = await repository.ensure_host(room)
        try:
            # 自分で選んだ場合も、同時に入った接続や委譲に選ばれていた場合も、ここで分かる。
            await repository.refresh(user)
        except RoomLostError:
            # 入ろうとしたルームが閉じていた（入室を書く前に閉じ始めていた猶予つきの削除など）。閉じたのが
            # 自分でも別の処理でも、まだ join に答えていないので ``failed_join`` で答えて閉じる（全員への
            # 知らせは配れないことがあり、届くのを当てにすると答えないまま残る）。もうグループにいるので、
            # 閉じた後に届く配信（``room_deleted`` など）は送らない（``_closing``）。
            await self._room_lost(room)
            await self._reply(ServerMessage(message_type="failed_join"))
            self._closing = True
            await self.close()
            return
        logger.info("user joined", extra=self._log_fields(user, event="user_joined"))
        wire_user = _wire_user(user)
        await self._reply_joined(room, user)
        await self._broadcast(room, UserAdd(user=wire_user))
        await self._broadcast_user_list(room)
        if new_host:
            await self._announce_new_host(room, user)
        self._setting = await repository.load_setting(room)
        await self._reply(self._setting)

    async def _announce_new_host(self, room: Room, user: Member) -> None:
        """入室でホストが決まった（ホストのいないルームへ入った）ことを記録し、選ばれた人へ知らせる。"""
        logger.info("host changed", extra=self._log_fields(event="host_changed"))
        if not user.is_host:
            # 入った本人がホストなら、join の応答の is_host で分かる。
            await _group_send(room, ServerMessage(message_type="host_change"), HostSend)

    async def _reply_joined(self, room: Room, user: Member) -> None:
        """入室の応答。今の再生状態を載せるので、入った人はホストに聞かずに合わせられる。

        Pod の入れ替えで全員が入り直しても、1 人につき Redis を 1 回読むだけで済む。
        """
        state, now_ms = await repository.read_playback(room)
        self._fixed = await repository.fixed_room_of(room)
        await self._reply(
            Join(
                room_id=room.room_id,
                room_code=self._fixed.code if self._fixed else room.code,
                user=_wire_user(user),
                resume_token=user.token,
                state=PlaybackState.of(state),
                server_time=now_ms,
                fixed_room=self._fixed,
            )
        )
        self._answered = True

    async def _resume(self, room: Room, token: str) -> bool:
        """切断から戻ってきた参加者を、同じ参加者（同じ user_id · ホストならホスト）として戻す。

        戻せなければ ``False``（猶予が切れて退室扱いになった後など）。ほかの在室者から見ると
        ずっと在室していたので、入室は配信せず、入室数にも数えない。
        """
        resumed = await repository.resume_user(room, token, self.channel_name)
        if resumed is None:
            return False
        user, previous = resumed
        await self._enter(room, user)
        if not await repository.room_exists(room):
            # 戻してから結び付くまでの間に閉じた（その知らせはグループに入る前に配られていた）。
            await self._room_gone(room)
            return True
        logger.info("user resumed", extra=self._log_fields(user, event="user_resumed"))
        # サーバーが切断に気付く前に戻ってきたのなら、古い接続がまだ生きている。後始末を
        # させずに閉じさせる（もう無い接続へ送っても、誰も受け取らないだけ）。
        await self.channel_layer.send(previous, {"type": "superseded"})
        await self._reply_joined(room, user)
        await self._reply(UserList(user_list=await repository.list_users(room)))
        self._setting = await repository.load_setting(room)
        await self._reply(self._setting)
        return True

    @action()
    async def spectate(self, **payload):
        """読み取り専用で参加する（タイマー画面用）。

        参加ユーザーを作らないので、人数・一覧・ホスト委譲・自動削除に影響しない。届くのは再生の操作と
        終わりの知らせだけ（``_spectator_view``）。
        """
        if self._entered:
            return
        self._stop_idle_watch()
        request = SpectateRequest.model_validate(payload)
        room = await self._find_room(request.room_id)
        if room is None:
            logger.info(
                "spectate failed: room is not alive",
                extra={
                    "event": "spectate_failed",
                    "service": self.service.key,
                    "room_id": _requested_room_id(request.room_id),
                },
            )
            await self._reply(ServerMessage(message_type="failed_spectate"))
            await self.close()
            return
        await self._enter(room, None)
        if not await repository.room_exists(room):
            # 探してから結び付くまでの間に閉じた（その知らせはグループに入る前に配られていた）。
            await self._room_gone(room)
            return
        logger.info(
            "spectator joined", extra=self._log_fields(event="spectator_joined")
        )
        # 最初の video_operation が届く前に表示できるよう、現在の作品と再生状態を返す。
        state, now_ms = await repository.read_playback(room)
        await self._reply(
            SpectateAck(
                room_id=room.room_id,
                part_id=state.part_id if state else room.part_id,
                title=(state.title if state else "") or room.title,
                option=Option.from_playback(state, now_ms) if state else None,
            )
        )

    @action()
    async def leave(self, **payload):
        # close の後に届いた配信で送信が落ちると disconnect が呼ばれないので、先に後始末する。
        await self._abort(CLOSE_NORMAL)

    @_member_action(VideoOperationRequest)
    async def video_operation(self, room, user, request: VideoOperationRequest):
        """再生操作をルームの再生状態へ当て、状態が変わったら送信元以外へ配信する。

        今の状態と同じ操作（当てた操作の反響など）は配らない。1 人の操作が在室者の数だけ
        配られるので、状態を変えないものをここで止める。
        """
        outcome, now_ms = await repository.apply_operation(
            room,
            user,
            request.to_playback_operation(),
            one_way=self._setting.one_way,
        )
        state = outcome.state
        relayed = outcome.status in (Status.APPLIED, Status.RELAY)
        if request.op_id:
            # 送り主へは配信を待たずに直接返す（配信が遅れても、自分の操作の結果はすぐ分かる）。
            await self._reply(
                OpResult(
                    op_id=request.op_id,
                    status=_RESULT_STATUS[outcome.status],
                    reason=outcome.reason,
                    state=PlaybackState.of(state),
                )
            )
        if not relayed:
            return
        await self._broadcast(
            room,
            VideoOperation(
                room_id=room.room_id,
                operation=request.operation,
                user=_wire_user(user),
                option=_wire_option(request, outcome, now_ms),
                title=request.title or (state.title if state else None),
                op_id=request.op_id,
                state=PlaybackState.of(state),
            ),
        )
        if outcome.part_changed:
            await repository.follow_part(room)

    @_member_action()
    async def sync_request(self, room, user):
        """今の再生状態を返す。ホストには聞かず、サーバーが持つ状態から直接答える。

        状態の無いルームでは何も返さない。閉じたルームなら ``RoomLostError``（``_room_gone``）。
        """
        state, _ = await repository.read_live_playback(room)
        if state is None:
            return
        await self._reply(SyncResponse(state=PlaybackState.of(state)))

    @_member_action(PingRequest)
    async def ping(self, room, user, request: PingRequest):
        """サーバー時刻と今の rev を返す（時計の差の見積もりと、取りこぼしの検出）。

        閉じたルームなら ``RoomLostError``（``_room_gone``。ゲストは ping しか送らないことが多いので、ここで気付く）。
        """
        state, now_ms = await repository.read_live_playback(room)
        await self._reply(
            Pong(
                client_time=request.echoed,
                server_time=now_ms,
                rev=state.rev if state else 0,
            )
        )

    @_member_action(OperationNotificationRequest)
    async def operation_notification(
        self, room, user, request: OperationNotificationRequest
    ):
        # 一方通行ではゲストの操作を配らないので、その通知も配らない。
        if self._setting.one_way:
            await repository.refresh(user)
            if not user.is_host:
                return
        await self._broadcast(
            room,
            OperationNotification(
                room_id=room.room_id,
                operation=request.operation,
                user=_wire_user(user),
            ),
        )

    @_member_action(ReactionRequest)
    async def reaction(self, room, user, request: ReactionRequest):
        """配信し、既定のリアクション（``ReactionType``）だけを統計用に保存する。

        エクストラリアクション（Noto のコードポイント）は配信のみ。
        """
        # 送信者自身の画面には拡張機能が表示するので、ここでは捨てるだけでよい。
        if self._setting.disable_reaction or not request.is_valid:
            return
        await self._broadcast(
            room,
            Reaction(reaction_type=request.reaction_type, user=_wire_user(user)),
        )
        if request.reaction_type in ReactionType.__members__:
            await repository.count_reaction(room, ReactionType[request.reaction_type])

    @_member_action(EffectRequest)
    async def effect(self, room, user, request: EffectRequest):
        """画面全体の演出を配信し、知っている種類（``EffectType``）だけを統計用に数える。

        リアクションの一種として扱い、リアクション禁止のルームでは配らない（数えもしない）。
        知らない種類は配るだけ（拡張機能が先に種類を足しても、統計に知らない値を入れない）。
        """
        # 送信者自身の画面には拡張機能が表示するので、ここでは捨てるだけでよい。
        if self._setting.disable_reaction or not request.is_valid:
            return
        await self._broadcast(
            room,
            Effect(effect_type=request.effect_type, user=_wire_user(user)),
        )
        if request.effect_type in EffectType.values:
            await repository.count_effect(room, EffectType(request.effect_type))

    @_member_action()
    async def user_list(self, room, user):
        await self._reply(UserList(user_list=await repository.list_users(room)))

    @_member_action()
    async def delete_room(self, room, user):
        """ホストだけが実行できる。ルームを閉じてから、全員（ホストも）へ ``room_deleted`` を送る。"""
        await repository.refresh(user)
        if user.is_host:
            await _close_room(room, reason="host_delete")

    @_member_action(RoomSetting)
    async def update_setting(self, room, user, request: RoomSetting):
        """ホストだけが実行できる。全員へ ``room_setting`` を配信する。"""
        await repository.refresh(user)
        if not user.is_host:
            return
        await repository.save_setting(room, request)
        self._setting = request
        logger.info(
            "room setting updated",
            extra=self._log_fields(
                user,
                event="room_setting_updated",
                setting=request.model_dump(exclude={"action"}),
            ),
        )
        await self._broadcast(room, request, SettingSend)

    # --- channel layer からの配信（``format.py`` の封筒の ``type``） ---------------

    # 閉じた後に届いた配信は送らない（close の後の send は ASGI サーバが例外にする）。

    # ルームから外れた接続（``_detach`` · 退室の後始末の後）へは配らない。外れる前に積まれていた配信
    # （同じルームの 2 通目の ``room_deleted`` など）が後から届く。

    async def room_send(self, data: dict):
        room = self._room
        if self._closing or room is None:
            return
        response = data["response"]
        await self._deliver(response)
        if _is_room_deleted(response):
            await self._detach(room)

    async def setting_send(self, data: dict):
        if self._closing or self._room is None:
            return
        self._setting = RoomSetting.model_validate(data["response"])
        await self._deliver(data["response"])

    async def group_send(self, data: dict):
        if self._closing or self._room is None:
            return
        if self.channel_name != data["sender_channel_name"]:
            await self._deliver(data["response"])

    async def host_send(self, data: dict):
        if self._closing:
            return
        room, user = self._room, self._user
        if (
            room is None
            or user is None
            or self.channel_name == data["sender_channel_name"]
        ):
            return
        try:
            await repository.refresh(user)
        except RoomLostError:
            await self._room_gone(room)
            return
        if user.is_host:
            await self.send_json(data["response"])

    async def superseded(self, event: dict):
        """同じ参加者が別の接続で戻ってきた。退室の後始末をせずに、この接続だけを閉じる。"""
        room = self._room
        if room is None:
            # 知らせが届く前に、自分で退室していた。
            return
        self._room = self._user = None
        self._closing = True
        await self.channel_layer.group_discard(_group_of(room), self.channel_name)
        await self.close(code=CLOSE_SUPERSEDED)

    # --- 内部 -----------------------------------------------------------------

    async def _reply(self, message: ResponseBaseFormat) -> None:
        await self.send_json(message.model_dump(mode="json"))

    async def _deliver(self, response: dict) -> None:
        """ルームへの配信をこの接続へ送る。観覧の接続（参加者を持たない）へは ``_spectator_view`` の形だけ。"""
        if self._user is None:
            spectator_response = _spectator_view(response)
            if spectator_response is None:
                return
            response = spectator_response
        await self.send_json(response)

    async def _detach(self, room: Room) -> None:
        """ルーム ``room`` が閉じた（``room_deleted`` を送った）。この接続をルームから外す。

        外さないと、閉じたルームへの action が届き続ける。リアクションの数は Redis に 72 時間残るキーを
        作り直し、``delete_room`` は閉じたルームを閉じ直す DB のトランザクションになる。外した接続は
        別のルームへは入れず（``_entered``）、しばらくして閉じる（``_watch_idle``）。
        """
        self._room = self._user = None
        await self.channel_layer.group_discard(_group_of(room), self.channel_name)
        self._watch_idle()

    def _watch_idle(self) -> None:
        """ルームにいないまま ``IDLE_TIMEOUT_SECONDS`` たったら、この接続を閉じる（入室で止める）。"""
        self._stop_idle_watch()
        self._idle_watch = asyncio.create_task(self._close_if_idle())

    def _stop_idle_watch(self) -> None:
        if self._idle_watch is not None:
            self._idle_watch.cancel()
            self._idle_watch = None

    async def _close_if_idle(self) -> None:
        await asyncio.sleep(IDLE_TIMEOUT_SECONDS)
        if self._room is not None or self._closing:
            return
        logger.info(
            "closed a connection that is not in a room",
            extra={"event": "idle_connection_closed", "service": self.service.key},
        )
        self._closing = True
        await self.close(code=CLOSE_NORMAL)

    async def _broadcast(
        self,
        room: Room,
        response: ResponseBaseFormat,
        envelope: type[BaseGroupSend] = GroupSend,
    ) -> None:
        await _group_send(room, response, envelope, sender=self.channel_name)

    async def _broadcast_user_list(self, room: Room) -> None:
        users = await repository.list_users(room)
        await self._broadcast(room, UserList(user_list=users), RoomSend)

    async def _enter(self, room: Room, user: Member | None) -> None:
        self._room, self._user = room, user
        self._entered = True
        self._stop_idle_watch()
        await self.channel_layer.group_add(_group_of(room), self.channel_name)

    def _log_throttled(self, action_name: str) -> None:
        """流量の上限で捨てたことを、接続と action の組ごとに 1 回だけ記録する。"""
        if action_name in self._throttled_actions:
            return
        self._throttled_actions.add(action_name)
        logger.warning(
            "throttled %s messages",
            action_name,
            extra=self._log_fields(
                self._user, event="action_throttled", action=action_name
            ),
        )

    def _log_unknown_envelope(self, envelope_type: str) -> None:
        """受け口の無い配信を捨てたことを、接続と型の組ごとに 1 回だけ記録する。"""
        envelope_type = envelope_type[:MAX_LOGGED_ACTION_LENGTH]
        if envelope_type in self._unknown_envelopes:
            return
        self._unknown_envelopes.add(envelope_type)
        logger.warning(
            "dropped %s messages without a handler",
            envelope_type,
            extra={
                "event": "unknown_envelope",
                "service": self.service.key,
                "envelope": envelope_type,
            },
        )

    def _log_fields(
        self, user: Member | None = None, *, room: Room | None = None, **fields
    ) -> dict:
        """節目のログの ``extra``。ルームは省略すると今いるルーム。"""
        room = room or self._room
        assert room is not None  # noqa: S101 - 入室後にだけ呼ぶ
        fields["service"] = self.service.key
        fields["room_id"] = str(room.room_id)
        if user is not None:
            fields["user_id"] = str(user.user_id)
        return fields

    async def _find_room(self, room_id: object) -> Room | None:
        """入室・観覧できるルーム。無ければ ``None``（在室情報が消えたルームは、ここで終わらせる）。"""
        try:
            return await repository.get_alive_room(self.service, room_id)
        except RoomLostError as lost:
            await self._room_lost(lost.args[0])
            return None

    async def _room_lost(self, room: Room | None) -> bool:
        """在室情報が Redis から消えていた（再起動など）。ルームを終わらせ、残っている接続へ知らせる。

        気付いた接続のうち、実際に閉じた 1 つだけが知らせる。閉じたら ``True``（もう閉じていたら ``False``）。
        """
        if room is None or not await repository.close_room(room):
            return False
        _cancel_pending_room_delete(_group_of(room))
        logger.warning(
            "room closed: presence is gone",
            extra=self._log_fields(
                room=room, event="room_closed", reason="presence_lost"
            ),
        )
        await _notify_room_deleted(room)
        return True

    async def _room_gone(self, room: Room) -> None:
        """入っているルームが閉じていた（在室情報が無い）。閉じて、まだなら知らせ、この接続をルームから外す。

        閉じたのが別の処理なら、その ``room_deleted`` を取りこぼしている（入室と閉じるのが行き違った ·
        配るのに失敗した）。この接続にも知らせて外す（外さないと、閉じたルームに結び付いたまま残る）。

        閉じ直す（DB のトランザクション）のは最初に気付いたときだけ。自分への知らせは気付くたびに積む（積めない ·
        積んだ知らせが届かないことがある。pub/sub のチャンネルレイヤは、受け手がつなぎ直している間の配信を落とす）。
        届かなくても、次に気付いたとき（ゲストの ``ping`` など）に積み直す。外れた後に届く 2 通目以降は ``room_send`` が捨てる。

        積めなかったとき、次に気付く機会が無い接続（観覧は何も送らない。入室の応答をまだ返していない拡張機能は ``ping`` を
        送らない）にだけは、直接知らせて外す（取り残さないため。追い越しが起きうるのは、積めないことと配信が行き違うことが
        重なったときだけ）。
        """
        if not self._room_gone_noticed:
            await self._room_lost(room)
            self._room_gone_noticed = True
        # 閉じたのが自分なら全員へ配っている（自分にも届く）が、配れなかったときのために、自分の列にも積む。
        # この接続へ直接は送らない。先に積まれていた配信（常設ルームの ``room_moved`` など）より前に届けると、
        # 外れた後に届くそれらが捨てられて消える。届けるのも外すのも ``room_send``。
        try:
            await self.channel_layer.send(
                self.channel_name,
                RoomSend(
                    response=ServerMessage(message_type="room_deleted"),
                    sender_channel_name="",
                ).model_dump(mode="json"),
            )
        except Exception:
            # 直接は知らせない。この worker がもう受け取っている配信（``room_moved`` など）は、積めなくても後から
            # 届くので、追い越すとそれが捨てられる。次に気付いたときに積み直す。
            logger.exception(
                "failed to queue the notice of a closed room",
                extra=self._log_fields(room=room, event="room_notify_failed"),
            )
            if self._user is None or not self._answered:
                # 次に気付く機会が無い。取り残さないよう、直接知らせて外す。
                await self._reply(ServerMessage(message_type="room_deleted"))
                await self._detach(room)

    async def _leave(
        self, close_code: int | None = None, *, may_return: bool = False
    ) -> None:
        """退室の後始末。例外処理と ``disconnect`` の両方から呼ばれても 1 回しか走らない。

        ``close_code`` はログ用。クライアントが閉じた code か、こちらが閉じる code。
        ``may_return`` なら（自分から去ったのではない切断）、退室させずに離席にして戻りを待つ。
        """
        room, user = self._room, self._user
        self._room = self._user = None
        if room is None:
            return
        await self.channel_layer.group_discard(_group_of(room), self.channel_name)
        if user is None:
            logger.info(
                "spectator left",
                extra=self._log_fields(
                    room=room, event="spectator_left", close_code=close_code
                ),
            )
            return
        if may_return:
            if await repository.mark_away(
                room, user, self.channel_name, AWAY_GRACE_SECONDS
            ):
                logger.info(
                    "user away",
                    extra=self._log_fields(
                        user, room=room, event="user_away", close_code=close_code
                    ),
                )
            return

        # 委譲されたまま何も送っていない接続は、手元の is_host が古い。
        try:
            await repository.refresh(user)
        except RoomLostError:
            await self._room_lost(room)
            return
        remaining = await repository.remove_user(room, user, self.channel_name)
        if remaining is None:
            # 再接続に取って代わられた古い接続。参加者は新しい接続で在室している。
            return
        logger.info(
            "user left",
            extra=self._log_fields(
                user,
                room=room,
                event="user_left",
                is_host=user.is_host,
                remaining=remaining,
                close_code=close_code,
            ),
        )
        await _after_departure(
            room,
            user,
            owner_leave_delete=self._setting.owner_leave_delete,
            sender=self.channel_name,
        )


class AnimePartyConsumer(BasePartyConsumer):
    """dアニメストアの同時視聴。WS: ``anime-store/party/``。"""

    service = ANIME_STORE


class DmmPartyConsumer(BasePartyConsumer):
    """DMM TV の同時視聴。WS: ``dmm-tv/party/``。"""

    service = DMM_TV
