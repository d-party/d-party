"""streamer のテストの支援コード（WebSocket での出入り · 受け取り · 処理の終わりの待ち · ログと DB の確かめ）。

接続 · 作成 · 入室 · 観覧 · 受け取りの手順を 1 か所に持ち、各テストのファイルで書き直さない。
テストだけが import する（計測からは ``factories.py`` と同じく外している）。

- 待つ: ``recv_until`` · ``recv_all``。届くと分かっているメッセージを、届くまで待って受け取る。
  channel layer 越しの配信が遅れても確実に受け取る。
- 集める: ``drain``。しばらく（``receive_nothing`` の既定の 0.1 秒）何も届かなくなるまで集めて返す。
  ``== []`` で「届いていない」を確かめると、配信がまだ走っていないだけでも通る（空振りしうる）ので、
  先に下の手順で処理の終わりを待つ。
- 処理の終わりを待つ: ``round_trip``（寛容。答えより前に届いたものは捨てる）· ``settled``（厳格。
  この接続へ何も届いていないことまで確かめる）· ``received_before_a_reaction`` ·
  ``received_before_a_notification``（ほかの接続へ番兵より前に何が配られたか。同じ送り主からの配信は
  送った順に届くので、時間に頼らずに「配られていない」を確かめられる）。
- 並行: ``in_thread`` · ``wait_until_blocked``。別のスレッド（別の DB 接続。別のワーカーの代わり）で
  走らせ、行のロックを待ち始めたことを確かめてから先へ進める（時間で順序を作らない）。
- ログと DB: ``events`` · ``log_line`` · ``log_fields`` · ``is_alive``。``events`` は consumer 以外
  （管理画面 · 管理コマンド · signals）のテストも使う。
"""

import json
import threading
import time
from dataclasses import dataclass
lazy import logging
lazy from collections.abc import Callable

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.db import connection

from d_party.logs import JsonFormatter

from .consumers import (
    ActionRejectedError,
    AnimePartyConsumer,
    BasePartyConsumer,
    DmmPartyConsumer,
)
from .factories import CREATE_OPTION
from .models import Room

# consumer → WebSocket のパス（``routing.py`` と同じ）。
PATHS: dict[type[BasePartyConsumer], str] = {
    AnimePartyConsumer: "/anime-store/party/",
    DmmPartyConsumer: "/dmm-tv/party/",
}
# 節目のログ（``event``）を出すロガー。
CONSUMER_LOGGER = "streamer.consumers"
# uvicorn が Pod の入れ替えで接続を閉じる code（離席になる切れ方の代表）。
SERVER_RESTART = 1012
# サービスに依らないはずの振る舞いを、両サービスの consumer で確かめる。
EACH_SERVICE = pytest.mark.parametrize(
    "consumer", [AnimePartyConsumer, DmmPartyConsumer], ids=["anime_store", "dmm_tv"]
)
# 本番のログの 1 行の、``extra`` 以外の項目（``d_party/logs.py``）。
_LOG_LINE_KEYS = frozenset(
    {"time", "level", "logger", "message", "pid", "exception", "event"}
)


async def connect(
    consumer: type[BasePartyConsumer] = AnimePartyConsumer,
    *,
    client_ip: str | None = None,
) -> WebsocketCommunicator:
    """``consumer`` のサービスのパスへ接続する（受け付けられたことまで確かめる）。

    ``client_ip`` を渡すと、Cloudflare を通った接続と同じく ``CF-Connecting-IP`` を付ける。
    """
    communicator = communicator_for(consumer, client_ip=client_ip)
    connected, _ = await communicator.connect()
    assert connected
    return communicator


def communicator_for(
    consumer: type[BasePartyConsumer] = AnimePartyConsumer,
    *,
    client_ip: str | None = None,
) -> WebsocketCommunicator:
    """``consumer`` のサービスのパスへの、まだ接続していない ``WebsocketCommunicator``（断られるのを確かめる用）。"""
    headers = [] if client_ip is None else [(b"cf-connecting-ip", client_ip.encode())]
    return WebsocketCommunicator(consumer.as_asgi(), PATHS[consumer], headers=headers)


async def disconnect(*communicators: WebsocketCommunicator) -> None:
    """接続をすべて閉じる（テストの最後の片付け）。"""
    for communicator in communicators:
        await communicator.disconnect()


async def drain(communicator: WebsocketCommunicator) -> list[dict]:
    """届いているメッセージを、しばらく何も届かなくなるまで受け取る。"""
    messages = []
    while not await communicator.receive_nothing():
        messages.append(await communicator.receive_json_from())
    return messages


async def recv_until(communicator: WebsocketCommunicator, action: str) -> dict:
    """``action`` のメッセージが届くまで受け取り、それを返す（途中のメッセージは捨てる）。"""
    while True:
        message = await communicator.receive_json_from()
        if message["action"] == action:
            return message


async def recv_all(communicator: WebsocketCommunicator, *actions: str) -> list[dict]:
    """``actions`` がすべて届くまで受け取り、受け取ったものを返す。

    channel layer 越しの配信と本人への応答は、届く順が決まらない。
    """
    pending = set(actions)
    messages = []
    while pending:
        message = await communicator.receive_json_from()
        messages.append(message)
        pending.discard(message["action"])
    return messages


async def create(communicator: WebsocketCommunicator, **fields) -> dict:
    """``create`` でルームを作り、その応答を返す。

    既定は名前 ``host``、話 ``"1"``、止まったプレイヤー（``CREATE_OPTION``）。``fields`` で
    差し替える。応答の後に届く一覧（``user_list``）と設定（``room_setting``）は受け取り済みにする。
    """
    await communicator.send_json_to(
        {
            "action": "create",
            "option": CREATE_OPTION,
            "user_name": "host",
            "part_id": "1",
            "request_id": 1,
            **fields,
        }
    )
    created = await recv_until(communicator, "create")
    await recv_all(communicator, "user_list", "room_setting")
    return created


async def join(
    communicator: WebsocketCommunicator,
    room_id: object,
    *,
    keep_rest: bool = False,
    **fields,
) -> dict:
    """``join`` で ``room_id`` に入り、その応答を返す。

    既定の名前は ``guest``。``fields`` で差し替える（``resume_token`` など）。応答の後に届く
    一覧と設定は受け取り済みにする。``keep_rest`` なら受け取らずに残す（それを確かめるテスト用）。
    """
    await communicator.send_json_to(
        {
            "action": "join",
            "room_id": str(room_id),
            "user_name": "guest",
            "request_id": 1,
            **fields,
        }
    )
    joined = await recv_until(communicator, "join")
    if not keep_rest:
        await recv_all(communicator, "user_list", "room_setting")
    return joined


@dataclass
class Party:
    """``room_with_guests`` が作ったルームと、そこにいる接続。"""

    host: WebsocketCommunicator
    # ホストへの ``create`` の応答（``room_id`` · ``state`` · ``resume_token`` など）。
    created: dict
    guests: list[WebsocketCommunicator]
    # ゲストごとの ``join`` の応答（``guests`` と同じ順）。
    joined: list[dict]

    @property
    def room_id(self) -> str:
        return self.created["room_id"]

    @property
    def members(self) -> list[WebsocketCommunicator]:
        """ホストとゲスト全員の接続。"""
        return [self.host, *self.guests]

    async def close(self) -> None:
        """全員の接続を閉じる。"""
        await disconnect(*self.members)


async def room_with_guests(
    *names: str,
    consumer: type[BasePartyConsumer] = AnimePartyConsumer,
    **create_fields,
) -> Party:
    """ホストと、``names``（省略すると ``guest`` の 1 人）のゲストが入ったルーム。

    ``create_fields`` は ``create`` へ渡す。入室で届くメッセージは、全員の分を受け取り済みにして
    返す（先にいた人へは、後から入った人ごとに ``user_add`` と ``user_list``）。届くと分かっている
    ものを待って受け取るので、``drain`` のように何も届かなくなるまで待たない。
    """
    host = await connect(consumer)
    created = await create(host, **create_fields)
    guests: list[WebsocketCommunicator] = []
    joined = []
    for name in names or ("guest",):
        guest = await connect(consumer)
        joined.append(await join(guest, created["room_id"], user_name=name))
        for present in (host, *guests):
            await recv_all(present, "user_add", "user_list")
        guests.append(guest)
    return Party(host, created, guests, joined)


async def spectate(communicator: WebsocketCommunicator, room_id: object) -> dict:
    """``spectate`` で ``room_id`` を観覧し、その応答を返す。"""
    await send_action(communicator, "spectate", request_id=1, room_id=str(room_id))
    return await recv_until(communicator, "spectate")


async def send_action(
    communicator: WebsocketCommunicator, action: str, request_id: int = 2, **fields
) -> None:
    """``action`` を送る（応答は待たない）。"""
    await communicator.send_json_to(
        {"action": action, "request_id": request_id, **fields}
    )


async def round_trip(communicator: WebsocketCommunicator) -> None:
    """``user_list`` を聞いて答えを待つ。

    同じ接続のメッセージは順に処理されるので、答えが返れば、それより前に送ったものの処理
    （配信 · 保存）は終わっている。ほかの接続へ「何も配られない」ことを確かめる前に使う。

    答えより前に届いたもの（自分への ``op_result`` など）は捨てる。この接続へ何も返らないことまで
    確かめるなら ``settled`` を使う。
    """
    await send_action(communicator, "user_list", request_id=99)
    await recv_until(communicator, "user_list")


async def settled(communicator: WebsocketCommunicator) -> None:
    """``round_trip`` と同じく処理の終わりを待ち、その間もその後も、この接続へ何も届いていないことを確かめる。

    答えより前に届いたものがあれば落ちる。channel layer 越しのもの（自分宛ての配信）は答えより後に
    届くこともあるので、続けて ``receive_nothing`` も確かめる。
    """
    await send_action(communicator, "user_list", request_id=99)
    assert (await communicator.receive_json_from())["action"] == "user_list"
    assert await communicator.receive_nothing()


async def received_before_a_rejection(
    communicator: WebsocketCommunicator,
) -> list[dict]:
    """知らない action を送り、その答え（405）より前にこの接続へ届いたものを返す。

    ``round_trip`` の ``user_list`` は在室者にしか答えないが、知らない action には、入室していない ·
    閉じたルームから外れた接続も答える。答えが返れば、それより前に送ったものの処理は終わっている。
    """
    await send_action(communicator, "no_such_action", request_id=98)
    messages = []
    while (message := await communicator.receive_json_from()).get(
        "response_status"
    ) != ActionRejectedError.status_code:
        messages.append(message)
    return messages


async def received_before(
    sender: WebsocketCommunicator,
    receiver: WebsocketCommunicator,
    action: str,
    **fields,
) -> list[dict]:
    """``sender`` が番兵の ``action`` を送り、それが ``receiver`` へ届くまでに ``receiver`` が受け取ったもの。

    同じ接続から配ったものは配った順に届くので、空なら、それより前に ``sender`` の接続からは何も
    配られていない（``receive_nothing`` と違い、配信がまだ走っていないだけの空振りをしない）。
    番兵が届いた時点で、``sender`` がそれより前に送ったものの処理も終わっている。
    """
    await send_action(sender, action, **fields)
    messages = []
    while (message := await receiver.receive_json_from())["action"] != action:
        messages.append(message)
    return messages


async def received_before_a_reaction(
    sender: WebsocketCommunicator, receiver: WebsocketCommunicator
) -> list[dict]:
    """リアクションを番兵にした ``received_before``。

    リアクションを禁止していないルームで使う（流量の上限を確かめるときは、上限に掛からない方を選ぶ）。
    """
    return await received_before(sender, receiver, "reaction", reaction_type="smile")


async def received_before_a_notification(
    sender: WebsocketCommunicator, receiver: WebsocketCommunicator
) -> list[dict]:
    """操作の通知（``operation_notification``）を番兵にした ``received_before``。

    リアクションを禁止したルームや、リアクションの流量を確かめるときに使う。一方通行のルームでは
    ゲストの通知は配られないので、ホストから送る。
    """
    return await received_before(
        sender, receiver, "operation_notification", operation="sentinel"
    )


def log_line(record: logging.LogRecord) -> str:
    """本番（``DEBUG=0``）で stdout へ書かれる、``record`` の 1 行（JSON）。"""
    return JsonFormatter().format(record)


def log_fields(record: logging.LogRecord) -> dict:
    """本番の 1 行に載る ``extra`` の項目（``event`` と、どの行にもある項目を除く）。"""
    return {
        key: value
        for key, value in json.loads(log_line(record)).items()
        if key not in _LOG_LINE_KEYS
    }


def events(
    caplog, event: str, logger: str | tuple[str, ...] | None = CONSUMER_LOGGER
) -> list[logging.LogRecord]:
    """``caplog`` にある節目のログのうち ``event`` のもの。

    ``logger`` はロガーの名前（いくつかなら tuple）。``None`` ならどのロガーのものでも。
    """
    names = (logger,) if isinstance(logger, str) else logger
    return [
        record
        for record in caplog.records
        if getattr(record, "event", None) == event
        and (names is None or record.name in names)
    ]


@database_sync_to_async
def is_alive(room_id: object) -> bool:
    """``room_id`` のルームが閉じられていない（論理削除されていない）か。"""
    return Room.objects.alive().filter(room_id=room_id).exists()


def in_thread(
    target: Callable[[], object], results: dict[str, object], name: str
) -> threading.Thread:
    """``target`` を別のスレッド（別の DB 接続。別のワーカーの代わり）で走らせ、戻り値を ``results[name]`` に置く。"""

    def run() -> None:
        try:
            results[name] = target()
        finally:
            connection.close()

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def wait_until_blocked(thread: threading.Thread) -> None:
    """``thread`` が DB のロックを待ち始めるか、終わるまで待つ（どちらも 10 秒のうちに起きなければ落とす）。"""
    deadline = time.monotonic() + 10
    while thread.is_alive():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT count(*) FROM pg_stat_activity"
                " WHERE wait_event_type = 'Lock' AND datname = current_database()"
            )
            (waiting,) = cursor.fetchone()
        if waiting:
            return
        assert time.monotonic() < deadline, (
            "ロックを待つ接続が現れず、スレッドも終わらない"
        )
        time.sleep(0.01)
