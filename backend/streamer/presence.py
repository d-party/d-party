"""在室情報（参加者・ホスト・再生中の話）。接続が続く間だけの値なので Redis に持つ。

PostgreSQL に残るのはルームの行・ルーム設定・統計の集計だけで、参加者の名前はここ
（メモリ上）にしか置かない。ルームごとに 4 つのキーを持つ。

* ``…:meta``    hash。``alive``（ルームがここに在る目印）· ``host``（ホストの user_id）·
  ``part_id``（再生中の話）· ``seq``（入室順の採番）
* ``…:members`` hash。user_id → ``{"user_name", "user_icon"}`` の JSON
* ``…:order``   sorted set。user_id を入室順に並べる
* ``…:reactions`` hash。``<日付>:<種別>`` → そのルームで押されたリアクションの数。ルームが
  終わるときに統計（``reactions.py``）へ足す

Redis が再起動するとすべて消える（永続化しない）。目印（``alive``）が無いルームは終わった
ものとして扱う（``RoomLostError``）。閉じ損ねたキーが残り続けないよう、どのキーにも期限を付ける。

同期のクライアントを使う。consumer からは ``repository.py``（スレッド）越しに、管理コマンドと
view からは直接呼ぶ。
"""

import datetime
import json
import uuid
from dataclasses import dataclass

import redis
from django.conf import settings

# ルームは作成から 48 時間で強制クローズされる（close_expired_rooms。cron は毎時）。それより
# 長く残して、生きているルームのキーが先に消えないようにする。
ROOM_TTL_SECONDS = 72 * 60 * 60
# 応答しない Redis で consumer のスレッドを塞がない。
SOCKET_TIMEOUT_SECONDS = 5

_redis: redis.Redis | None = None


def _client() -> redis.Redis:
    global _redis  # noqa: PLW0603 - プロセスで 1 つの接続プールを使い回す
    if _redis is None:
        _redis = redis.Redis.from_url(
            settings.PRESENCE_REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=SOCKET_TIMEOUT_SECONDS,
            socket_timeout=SOCKET_TIMEOUT_SECONDS,
        )
    return _redis


class RoomLostError(Exception):
    """ルームの在室情報が Redis に無い（Redis の再起動で消えたか、もう閉じられた）。

    ``args[0]`` は気付いた場所が持っていたもの（room_id か、ルームの行）。
    """


@dataclass
class Member:
    """在室している参加者。``is_host`` は読んだ時点の値（``repository.refresh`` で読み直す）。"""

    room_id: uuid.UUID
    user_id: uuid.UUID
    user_name: str
    user_icon: str
    is_host: bool = False


def _meta(room_id: object) -> str:
    return f"dparty:room:{room_id}:meta"


def _members(room_id: object) -> str:
    return f"dparty:room:{room_id}:members"


def _order(room_id: object) -> str:
    return f"dparty:room:{room_id}:order"


def _reactions(room_id: object) -> str:
    return f"dparty:room:{room_id}:reactions"


def _keys(room_id: object) -> tuple[str, str, str]:
    return _meta(room_id), _members(room_id), _order(room_id)


def open_room(room_id: object, part_id: str) -> None:
    """ルームをここに在るものとして印を付ける。"""
    meta = _meta(room_id)
    with _client().pipeline() as pipe:
        pipe.hset(meta, mapping={"alive": "1", "part_id": part_id})
        pipe.expire(meta, ROOM_TTL_SECONDS)
        pipe.execute()


def room_exists(room_id: object) -> bool:
    return bool(_client().hexists(_meta(room_id), "alive"))


def add_member(member: Member) -> None:
    """入室させる。``member.is_host`` ならホストにする。"""
    meta, members, order = _keys(member.room_id)
    user_id = str(member.user_id)
    client = _client()
    # 入室順。時計ではなくルームごとの連番にして、複数のワーカーから入っても順が決まるようにする。
    seq = client.hincrby(meta, "seq", 1)
    with client.pipeline() as pipe:
        pipe.hset(
            members,
            user_id,
            json.dumps(
                {"user_name": member.user_name, "user_icon": member.user_icon},
                ensure_ascii=False,
            ),
        )
        pipe.zadd(order, {user_id: seq})
        if member.is_host:
            pipe.hset(meta, "host", user_id)
        for key in (meta, members, order):
            pipe.expire(key, ROOM_TTL_SECONDS)
        pipe.execute()


def state(room_id: object, user_id: object) -> tuple[bool, str]:
    """``(user_id がホストか, 再生中の話)``。ルームがここに無ければ ``RoomLostError``。"""
    alive, host, part_id = _client().hmget(_meta(room_id), "alive", "host", "part_id")
    if alive is None:
        raise RoomLostError(str(room_id))
    return host == str(user_id), str(part_id or "")


def set_part_id(room_id: object, part_id: str) -> None:
    meta = _meta(room_id)
    with _client().pipeline() as pipe:
        pipe.hset(meta, "part_id", part_id)
        # 閉じた後に届いた書き込みでキーが作り直されても、期限で消えるようにする。
        pipe.expire(meta, ROOM_TTL_SECONDS)
        pipe.execute()


def list_members(room_id: object) -> list[dict]:
    """在室者を入室順に返す（``format.User`` の形）。"""
    meta, members, order = _keys(room_id)
    client = _client()
    # decode_responses=True なので str が返る（型注釈は bytes も含む）。
    user_ids = [str(user_id) for user_id in client.zrange(order, 0, -1)]
    if not user_ids:
        return []
    with client.pipeline(transaction=False) as pipe:
        pipe.hmget(members, user_ids)
        pipe.hget(meta, "host")
        profiles, host = pipe.execute()
    return [
        {**json.loads(profile), "user_id": user_id, "is_host": user_id == host}
        for user_id, profile in zip(user_ids, profiles, strict=True)
        # 一覧を読む間に退室した人。
        if profile is not None
    ]


def remove_member(room_id: object, user_id: object) -> int:
    """退室させ、残った在室人数を返す。"""
    _, members, order = _keys(room_id)
    with _client().pipeline() as pipe:
        pipe.zrem(order, str(user_id))
        pipe.hdel(members, str(user_id))
        pipe.zcard(order)
        return pipe.execute()[-1]


def promote_next_host(room_id: object) -> uuid.UUID | None:
    """最も早く入室した在室者をホストにして返す。誰もいなければ ``None``。

    選んでから昇格させるまでに在室者が変わったら選び直し、その間に抜けた人を昇格させない。
    """
    meta, _, order = _keys(room_id)
    with _client().pipeline() as pipe:
        while True:
            try:
                pipe.watch(order)
                first = pipe.zrange(order, 0, 0)
                if not first:
                    pipe.unwatch()
                    return None
                user_id = str(first[0])
                pipe.multi()
                pipe.hset(meta, "host", user_id)
                pipe.expire(meta, ROOM_TTL_SECONDS)
                pipe.execute()
                return uuid.UUID(user_id)
            except redis.WatchError:
                continue


def count_members(room_id: object) -> int:
    return _client().zcard(_order(room_id))


def count_members_of(room_ids: list) -> list[int]:
    """``room_ids`` と同じ順の在室人数。"""
    if not room_ids:
        return []
    with _client().pipeline(transaction=False) as pipe:
        for room_id in room_ids:
            pipe.zcard(_order(room_id))
        return pipe.execute()


def count_reaction(room_id: object, day: datetime.date, reaction_type: str) -> None:
    """``day`` に押された ``reaction_type``（保存値。例 ``"S"``）を 1 件数える。"""
    key = _reactions(room_id)
    with _client().pipeline() as pipe:
        pipe.hincrby(key, f"{day.isoformat()}:{reaction_type}", 1)
        pipe.expire(key, ROOM_TTL_SECONDS)
        pipe.execute()


def reaction_counts(room_id: object) -> dict[tuple[datetime.date, str], int]:
    """ルームで押されたリアクションの数。``(日付, 種別)`` → 件数。"""
    counts = {}
    for field, count in _client().hgetall(_reactions(room_id)).items():
        # decode_responses=True なので str が返る（型注釈は bytes も含む）。
        day, _, reaction_type = str(field).partition(":")
        counts[datetime.date.fromisoformat(day), reaction_type] = int(count)
    return counts


def close_room(room_id: object) -> None:
    """ルームの在室情報と、数えていたリアクションを消す。"""
    _client().delete(*_keys(room_id), _reactions(room_id))
