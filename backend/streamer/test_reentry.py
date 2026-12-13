"""入室済みの接続へ重ねて届いた ``create`` · ``join`` · ``spectate``（入り直し）を無視すること。

拡張機能が入室を重ねて送っても、ルームを作らず · 別のルームへ移らず · 参加者を増やさない。
入室の前に届いた action の扱いは ``test_consumer_actions.py``、切断から戻る ``join``（``resume_token``）は
``test_reconnect.py`` が受け持つ。
"""

import pytest
from channels.db import database_sync_to_async

from . import presence
from .factories import CREATE_OPTION
from .models import Room
from .testing import (
    connect,
    create,
    disconnect,
    join,
    recv_all,
    send_action,
    spectate,
)

pytestmark = pytest.mark.django_db(transaction=True)


@database_sync_to_async
def _counts() -> tuple[int, int]:
    """作られたルームの数と、全ルームの在室者の数。"""
    room_ids = list(Room.objects.values_list("room_id", flat=True))
    return len(room_ids), sum(presence.count_members_of(room_ids))


def _entering(action: str, room_id: str) -> dict:
    """``action`` で入るときに送るフィールド（``create`` なら新しいルーム、ほかは ``room_id`` へ）。"""
    if action == "create":
        return {"option": CREATE_OPTION, "user_name": "again", "part_id": "2"}
    if action == "join":
        return {"room_id": room_id, "user_name": "again"}
    return {"room_id": room_id}


class TestReentry:
    """入室済み（作成 · 参加 · 観覧）の接続は、次の入室を無視して元のルームに留まる。"""

    @pytest.mark.parametrize("second", ["create", "join", "spectate"])
    @pytest.mark.parametrize(
        "first",
        [
            pytest.param("create", id="host"),
            pytest.param("join", id="guest"),
            pytest.param("spectate", id="spectator"),
        ],
    )
    async def test_a_connection_in_a_room_ignores_entering_again(self, first, second):
        """2 回目の入室には何も答えず、ルームも参加者も増やさず、元のルームの配信を受け続ける。"""
        host = await connect()
        room_id = (await create(host))["room_id"]
        guest = await connect()
        await join(guest, room_id)
        # 次に届くものを確かめるので、ゲストの入室でホストへ配られた分は受け取っておく。
        await recv_all(host, "user_add", "user_list")
        if first == "spectate":
            entered = await connect()
            await spectate(entered, room_id)
        else:
            entered = host if first == "create" else guest
        # 元のルームで配る人（自分の配信は自分に届かないので、入った人とは別の在室者）。
        sender = guest if entered is host else host
        other_host = await connect()
        other_room_id = (await create(other_host))["room_id"]
        before = await _counts()

        await send_action(
            entered, second, request_id=5, **_entering(second, other_room_id)
        )
        # 再生の操作は観覧の接続にも届く（リアクションは観覧へ渡さない）。
        await send_action(
            sender,
            "video_operation",
            operation="seek",
            option={**CREATE_OPTION, "time": 50.0},
        )

        # 入室の応答（create · join · spectate）は返らず、次に届くのは元のルームの配信。
        # 接続はメッセージを 1 つずつ処理するので、応答するなら配信より先に届く。
        assert (await entered.receive_json_from())["action"] == "video_operation"
        assert await _counts() == before
        await disconnect(host, guest, entered, other_host)
