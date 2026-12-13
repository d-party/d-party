"""在室情報（参加者・ホスト・再生中の話）。接続が続く間だけの値なので Redis に持つ。

PostgreSQL に残るのはルームの行・ルーム設定・統計の集計だけで、参加者の名前はここ
（メモリ上）にしか置かない。ルームごとに 6 つのキーを持つ。

* ``…:meta``    hash。``alive``（ルームがここに在る目印）· ``host``（ホストの user_id）·
  ``part_id``（再生中の話）· ``seq``（入室順の採番。新しい参加者が入るたびに進み、再接続では
  進まないので、ルームに入った延べ人数でもある。ルームが終わるときに ``entries.py`` へ移す）
* ``…:members`` hash。user_id → ``{"user_name", "user_icon", "token", "conn"}`` の JSON。
  ``token`` は本人にだけ渡す再接続用の秘密値、``conn`` は今つながっている接続（channel 名）
* ``…:order``   sorted set。user_id を入室順に並べる
* ``…:reactions`` hash。``<日付>:<種別>`` → そのルームで押されたリアクションの数。ルームが
  終わるときに統計（``reactions.py``）へ足す
* ``…:effects`` hash。``<日付>:<種類>`` → そのルームで送られたエフェクトの数。``…:reactions`` と同じ
* ``…:playback`` string。再生状態（``playback.Playback`` の JSON。同期の基準になるタイムライン）。
  最初の操作が届くまでは無い

切断された在室者は、すぐには消さず「離席」にして戻りを待つ（``mark_away`` / ``resume``）。
離席者は全ルーム共通の sorted set ``dparty:away``（``<room_id>:<user_id>`` → 戻りを
待つ期限）に載せ、期限が過ぎたものを各ワーカーが掃除する（``expire_away``）。再接続と掃除、
古い接続の後始末と新しい接続は、``…:members`` を WATCH してどちらか一方だけを成立させる。

Redis が再起動するとすべて消える（永続化しない）。目印（``alive``）が無いルームは終わった
ものとして扱う（``RoomLostError``）。閉じ損ねたキーが残り続けないよう、どのキーにも期限を付ける。
閉じたルームのキーを作り直さない（リアクション · エフェクトの数は ``alive`` のときだけ足す）。

ルームの外に、接続元ごとのルームを作った回数（``dparty:create:<接続元>``。``take_creation``）も持つ。

同期のクライアントを使う。consumer からは ``repository.py``（スレッド）越しに、管理コマンドと
view からは直接呼ぶ。
"""

import datetime
import json
import secrets
import uuid
from dataclasses import dataclass
lazy from collections.abc import Callable

import redis
from django.conf import settings

from .playback import Outcome, Playback

# ルームは作成から 24 時間で強制クローズされる（close_expired_rooms。cron は毎時）。それより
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
    # 再接続用の秘密値。本人への応答にだけ載せ、他の在室者へは配らない。
    token: str = ""


AWAY = "dparty:away"


def _meta(room_id: object) -> str:
    return f"dparty:room:{room_id}:meta"


def _members(room_id: object) -> str:
    return f"dparty:room:{room_id}:members"


def _order(room_id: object) -> str:
    return f"dparty:room:{room_id}:order"


def _reactions(room_id: object) -> str:
    return f"dparty:room:{room_id}:reactions"


def _effects(room_id: object) -> str:
    return f"dparty:room:{room_id}:effects"


def _playback(room_id: object) -> str:
    return f"dparty:room:{room_id}:playback"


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


def _away_entry(room_id: object, user_id: object) -> str:
    return f"{room_id}:{user_id}"


def _watching[T](
    keys: str | tuple[str, ...], attempt: Callable[[redis.client.Pipeline], T]
) -> T:
    """``keys`` を WATCH して ``attempt`` を走らせ、その間にどれかが変わったらやり直す。

    ``attempt`` は読んでから ``pipe.multi()`` で書き込みを積む（EXEC はここで行う）。
    何も書かずに終えるなら ``multi()`` を呼ばずに返す。
    """
    with _client().pipeline() as pipe:
        while True:
            try:
                pipe.watch(*((keys,) if isinstance(keys, str) else keys))
                result = attempt(pipe)
                pipe.execute()
            except redis.WatchError:
                continue
            else:
                return result


def _profile(member: Member, conn: str) -> str:
    return json.dumps(
        {
            "user_name": member.user_name,
            "user_icon": member.user_icon,
            "token": member.token,
            "conn": conn,
        },
        ensure_ascii=False,
    )


def add_member(member: Member, conn: str = "") -> None:
    """入室させる。``conn`` は入室した接続（channel 名）。

    ホストにするのは ``member.is_host`` のときだけ。ホストのいないルームへ入ったときは、
    呼び出し側が続けて ``ensure_host`` で決める。
    """
    meta, members, order = _keys(member.room_id)
    user_id = str(member.user_id)
    client = _client()
    # 入室順。時計ではなくルームごとの連番にして、複数のワーカーから入っても順が決まるようにする。
    seq = client.hincrby(meta, "seq", 1)
    with client.pipeline() as pipe:
        pipe.hset(members, user_id, _profile(member, conn))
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
    listed = []
    for user_id, profile in zip(user_ids, profiles, strict=True):
        # 一覧を読む間に退室した人。
        if profile is None:
            continue
        fields = json.loads(profile)
        # 再接続用の秘密値（token）は載せない。
        listed.append(
            {
                "user_id": user_id,
                "user_name": fields["user_name"],
                "user_icon": fields["user_icon"],
                "is_host": user_id == host,
            }
        )
    return listed


def _is_current(
    pipe: redis.client.Pipeline, members: str, user_id: str, conn: str | None
) -> bool:
    """``user_id`` が在室していて、今の接続が ``conn`` か（``conn`` が ``None`` なら接続は問わない）。"""
    profile = pipe.hget(members, user_id)
    return profile is not None and (
        conn is None or json.loads(str(profile)).get("conn") == conn
    )


def remove_member(
    room_id: object, user_id: object, conn: str | None = None
) -> int | None:
    """退室させ、残った在室人数を返す。

    ``conn`` を渡すと、その接続が今の接続のときだけ退室させる。再接続に取って代わられた
    古い接続の後始末なら何もせず ``None``。
    """
    _, members, order = _keys(room_id)
    user_id = str(user_id)

    def attempt(pipe: redis.client.Pipeline) -> bool:
        if not _is_current(pipe, members, user_id, conn):
            return False
        pipe.multi()
        pipe.zrem(order, user_id)
        pipe.hdel(members, user_id)
        return True

    if not _watching(members, attempt):
        return None
    return count_members(room_id)


def mark_away(room_id: object, user_id: object, conn: str, deadline: float) -> bool:
    """切断された在室者を、``deadline``（UNIX 秒）まで戻りを待つ離席にする。

    その接続がもう今の接続でなければ（再接続に取って代わられた）何もせず ``False``。
    """
    members = _members(room_id)

    def attempt(pipe: redis.client.Pipeline) -> bool:
        if not _is_current(pipe, members, str(user_id), conn):
            return False
        pipe.multi()
        pipe.zadd(AWAY, {_away_entry(room_id, user_id): deadline})
        # 全ルーム共通のキーにも期限を付ける（掃除するワーカーが 1 つも動かなくなっても残り続けない）。
        # 載るのは戻りを待つ間（60 秒）だけなので、載せるたびに延ばせば使っている間は切れない。
        pipe.expire(AWAY, ROOM_TTL_SECONDS)
        return True

    return _watching(members, attempt)


def resume(room_id: object, token: str, conn: str) -> tuple[Member, str] | None:
    """``token`` の持ち主を、接続 ``conn`` で在室に戻す。``(戻した人, それまでの接続)``。

    その人がもういなければ（猶予が切れて掃除された・退室した・ルームが閉じた）``None``。
    離席していなくても戻せる（サーバーが古い接続の切断に気付く前の再接続）。
    """
    meta, members, _ = _keys(room_id)
    # 渡したトークンは ASCII（UUID と token_urlsafe）。ASCII でない str は compare_digest が TypeError にする。
    if not token.isascii():
        return None
    user_id, _, _ = token.partition(".")
    try:
        member_id = uuid.UUID(user_id)
    except ValueError:
        return None

    def attempt(pipe: redis.client.Pipeline) -> tuple[Member, str] | None:
        profile = pipe.hget(members, user_id)
        if profile is None:
            return None
        fields = json.loads(str(profile))
        # 再接続に対応する前の版が書いた在室者（Pod の入れ替え中）は token を持たない。
        if not secrets.compare_digest(str(fields.get("token", "")), token):
            return None
        member = Member(
            room_id=uuid.UUID(str(room_id)),
            user_id=member_id,
            user_name=fields["user_name"],
            user_icon=fields["user_icon"],
            is_host=pipe.hget(meta, "host") == user_id,
            token=token,
        )
        pipe.multi()
        pipe.hset(members, user_id, _profile(member, conn))
        pipe.zrem(AWAY, _away_entry(room_id, user_id))
        return member, str(fields.get("conn", ""))

    return _watching(members, attempt)


def expired_away(now: float) -> list[tuple[str, str]]:
    """戻りを待つ期限が ``now`` までに切れた離席者。``(room_id, user_id)``。"""
    entries = [str(entry) for entry in _client().zrangebyscore(AWAY, "-inf", now)]
    return [(room_id, user_id) for room_id, _, user_id in map(_split, entries)]


def _split(entry: str) -> tuple[str, str, str]:
    return entry.partition(":")


def expire_away(room_id: str, user_id: str, now: float) -> Member | None:
    """期限の切れた離席者を退室させて返す。

    掃除が重なったとき（複数のワーカー）や、その間に戻ってきたときは、何もせず ``None``。
    ルームごと消えていた離席者は、目印だけを消す。
    """
    meta, members, order = _keys(room_id)
    entry = _away_entry(room_id, user_id)

    def attempt(pipe: redis.client.Pipeline) -> Member | None:
        deadline = pipe.zscore(AWAY, entry)
        if deadline is None or deadline > now:
            return None
        profile = pipe.hget(members, user_id)
        member = None
        if profile is not None:
            fields = json.loads(str(profile))
            member = Member(
                room_id=uuid.UUID(room_id),
                user_id=uuid.UUID(user_id),
                user_name=fields["user_name"],
                user_icon=fields["user_icon"],
                is_host=pipe.hget(meta, "host") == user_id,
            )
        pipe.multi()
        pipe.zrem(AWAY, entry)
        pipe.zrem(order, user_id)
        # members を書き換えるので、重なった掃除と再接続は WATCH で弾かれる。
        pipe.hdel(members, user_id)
        return member

    return _watching(members, attempt)


def _promote(pipe: redis.client.Pipeline, room_id: object) -> uuid.UUID | None:
    """（WATCH 中に）最も早く入室した、離席していない在室者をホストにする。"""
    meta, _, order = _keys(room_id)
    user_ids = [str(user_id) for user_id in pipe.zrange(order, 0, -1)]
    if not user_ids:
        return None
    present = [
        user_id
        for user_id in user_ids
        if pipe.zscore(AWAY, _away_entry(room_id, user_id)) is None
    ]
    user_id = (present or user_ids)[0]
    pipe.multi()
    pipe.hset(meta, "host", user_id)
    pipe.expire(meta, ROOM_TTL_SECONDS)
    return uuid.UUID(user_id)


def promote_next_host(room_id: object) -> uuid.UUID | None:
    """最も早く入室した、離席していない在室者をホストにして返す。誰もいなければ ``None``。

    全員が離席なら、最も早く入室した人にする（戻ってくればその人がホスト）。
    選んでから昇格させるまでに在室者が変わったら選び直し、その間に抜けた人を昇格させない。
    """
    return _watching(_order(room_id), lambda pipe: _promote(pipe, room_id))


def ensure_host(room_id: object) -> uuid.UUID | None:
    """ホストが在室していなければ ``promote_next_host`` と同じ規則で決めて返す。いれば ``None``。

    入室のたびに呼ぶ。ホストがいないのは、全員が抜けたルームへ猶予の間に入ったときと、
    ホストが抜けてから委譲されるまでの間に入ったとき。後者でも委譲と同じ人を選ぶので、
    入った人と委譲された人の 2 人がホストにはならない。
    """
    meta, members, order = _keys(room_id)

    def attempt(pipe: redis.client.Pipeline) -> uuid.UUID | None:
        host = pipe.hget(meta, "host")
        if host is not None and pipe.hexists(members, str(host)):
            return None
        return _promote(pipe, room_id)

    return _watching(order, attempt)


def count_members(room_id: object) -> int:
    return _client().zcard(_order(room_id))


def forget_entries(room_id: object) -> None:
    """入室順の採番（延べ人数）を消す。"""
    _client().hdel(_meta(room_id), "seq")


def count_entries(room_id: object) -> int:
    """ルームに入った延べ人数（入室順の採番）。ここに無いルームは 0。"""
    return int(_client().hget(_meta(room_id), "seq") or 0)


def count_members_of(room_ids: list) -> list[int]:
    """``room_ids`` と同じ順の在室人数。"""
    if not room_ids:
        return []
    with _client().pipeline(transaction=False) as pipe:
        for room_id in room_ids:
            pipe.zcard(_order(room_id))
        return pipe.execute()


def _count(room_id: object, key: str, day: datetime.date, kind: str) -> None:
    """ルームがここに在る（``alive``）ときだけ、``key`` の ``<day>:<kind>`` を 1 つ足す。

    閉じたルームの数を作り直さない。閉じたルームのキーは誰も消さないので 72 時間残り、閉じたルームへ
    送り続けるだけで Redis を埋められる（Redis は ``maxmemory`` を持たず、埋まれば OOM で落ちて全員の
    ルームが終わる）。
    """
    meta = _meta(room_id)

    def attempt(pipe: redis.client.Pipeline) -> None:
        if not pipe.hexists(meta, "alive"):
            return
        pipe.multi()
        pipe.hincrby(key, f"{day.isoformat()}:{kind}", 1)
        pipe.expire(key, ROOM_TTL_SECONDS)

    # 足す間にルームが閉じられたら（``close_room`` が ``meta`` を消す）、やり直して足さない。
    _watching(meta, attempt)


def _counts(key: str) -> dict[tuple[datetime.date, str], int]:
    counts = {}
    for field, count in _client().hgetall(key).items():
        # decode_responses=True なので str が返る（型注釈は bytes も含む）。
        day, _, kind = str(field).partition(":")
        counts[datetime.date.fromisoformat(day), kind] = int(count)
    return counts


def count_reaction(room_id: object, day: datetime.date, reaction_type: str) -> None:
    """``day`` に押された ``reaction_type``（保存値。例 ``"S"``）を 1 件数える。"""
    _count(room_id, _reactions(room_id), day, reaction_type)


def reaction_counts(room_id: object) -> dict[tuple[datetime.date, str], int]:
    """ルームで押されたリアクションの数。``(日付, 種別)`` → 件数。"""
    return _counts(_reactions(room_id))


def count_effect(room_id: object, day: datetime.date, effect_type: str) -> None:
    """``day`` に送られた ``effect_type``（例 ``"fireworks"``）を 1 件数える。"""
    _count(room_id, _effects(room_id), day, effect_type)


def effect_counts(room_id: object) -> dict[tuple[datetime.date, str], int]:
    """ルームで送られたエフェクトの数。``(日付, 種類)`` → 件数。"""
    return _counts(_effects(room_id))


def _creations(client_key: str) -> str:
    return f"dparty:create:{client_key}"


def take_creation(client_key: str, limit: int, window_seconds: int) -> bool:
    """接続元 ``client_key`` がルームを作るのを 1 回数え、``window_seconds`` の間に ``limit`` 回までなら ``True``。

    最初に数えたときから ``window_seconds`` で数え直す（固定の窓）。断った分も数える。
    """
    key = _creations(client_key)
    with _client().pipeline() as pipe:
        # 期限は窓の始まりに 1 度だけ付ける（INCR は期限を変えない）。
        pipe.set(key, 0, ex=window_seconds, nx=True)
        pipe.incr(key)
        _, count = pipe.execute()
    return int(count) <= limit


def _millis(redis_time: tuple[int, int]) -> int:
    seconds, micros = redis_time
    return seconds * 1000 + micros // 1000


def server_time() -> int:
    """サーバー時刻（ms。Redis の ``TIME``。タイムラインと同じ時計）。"""
    return _millis(_client().time())


def read_playback(
    room_id: object, *, alive_required: bool = False
) -> tuple[Playback | None, int]:
    """``(再生状態, サーバー時刻 ms)``。状態の無いルームでは ``None``。

    時刻は Redis の ``TIME``。ワーカーや Pod の時計がずれていても、タイムラインの時刻は 1 つになる。
    ``alive_required`` なら、ルームがここに無ければ（閉じた · 消えた）``RoomLostError``（同じ往復で確かめる）。
    """
    with _client().pipeline(transaction=False) as pipe:
        pipe.get(_playback(room_id))
        pipe.time()
        pipe.hexists(_meta(room_id), "alive")
        raw, now, alive = pipe.execute()
    if alive_required and not alive:
        raise RoomLostError(str(room_id))
    return Playback.loads(raw), _millis(now)


def start_playback(room_id: object, playback: Playback) -> None:
    """まだ誰もいないルームの再生状態を ``playback`` から始める（常設ルームの「続きから」）。"""
    _client().set(_playback(room_id), playback.dumps(), ex=ROOM_TTL_SECONDS)


def update_playback(
    room_id: object,
    user_id: object,
    step: Callable[[Playback | None, int, bool], Outcome],
) -> tuple[Outcome, int, bool]:
    """再生状態を読み、``step(状態, サーバー時刻 ms, user_id がホストか)`` の結果を書く。

    ``(結果, サーバー時刻 ms, ホストか)`` を返す。読んでから書くまでに別の操作が入ったら
    やり直すので、``rev`` は操作を受け付けた順の通し番号になる。ルームがここに無ければ
    ``RoomLostError``。
    """
    key = _playback(room_id)

    def attempt(pipe: redis.client.Pipeline) -> tuple[Outcome, int, bool]:
        alive, host = pipe.hmget(_meta(room_id), "alive", "host")
        if alive is None:
            raise RoomLostError(str(room_id))
        now = _millis(pipe.time())
        is_host = host == str(user_id)
        raw = pipe.get(key)
        state = Playback.loads(None if raw is None else str(raw))
        outcome = step(state, now, is_host)
        if outcome.store and outcome.state is not None:
            pipe.multi()
            pipe.set(key, outcome.state.dumps(), ex=ROOM_TTL_SECONDS)
        return outcome, now, is_host

    # ``meta`` も見張る。初めての操作（``:playback`` がまだ無い）の途中でルームが閉じられたとき、
    # 無いキーの DEL では WATCH が外れず、閉じたルームの再生状態だけが 72 時間残る。
    return _watching((key, _meta(room_id)), attempt)


def close_room(room_id: object) -> None:
    """ルームの在室情報 · 再生状態と、数えていたリアクション · エフェクトを消す。"""
    _client().delete(
        *_keys(room_id), _reactions(room_id), _effects(room_id), _playback(room_id)
    )
