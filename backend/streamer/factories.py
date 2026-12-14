import json
import uuid

import factory
from channels.db import database_sync_to_async
from django.utils import timezone

from . import presence
from .models import (
    ANIME_STORE,
    DEFAULT_USER_ICON,
    DMM_TV,
    DailyEffectStat,
    DailyReactionStat,
    Room,
    Service,
)
from .presence import Member

# ``create`` に付ける、作った人のプレイヤーの状態（ルームのタイムラインはここから始まる）。
# 止まっているので、テストが送る ``playing`` は状態を変えて配られる。
CREATE_OPTION = {"time": 0.0, "src": None, "paused": True, "rate": 1, "part_id": "1"}


class _RoomFactory(factory.django.DjangoModelFactory):
    """ルームの行と一緒に、在室情報（Redis）にもルームを開く。

    再生している話は ``part_id``（拡張機能が送る文字列）で渡す。``open=False`` を渡すと
    行だけを作る（Redis から在室情報が消えたルーム）。
    """

    class Meta:
        abstract = True
        model = Room
        skip_postgeneration_save = True
        exclude = ("part_id",)

    title = factory.Faker("sentence", nb_words=3)

    @factory.post_generation
    def open(obj: Room, create, extracted, **kwargs):  # noqa: A003, N805 - factory_boy の流儀
        if create and extracted is not False:
            presence.open_room(obj.room_id, obj.part_id)


def enter(
    room: Room,
    *,
    user_name: str = "user",
    user_icon: str = DEFAULT_USER_ICON,
    is_host: bool = False,
) -> Member:
    """``room`` に参加者を入室させる（WebSocket を張らずに在室情報だけを作る）。"""
    member = Member(
        room_id=room.room_id,
        user_id=uuid.uuid4(),
        user_name=user_name,
        user_icon=user_icon,
        is_host=is_host,
    )
    presence.add_member(member)
    return member


def leave_room(room_id: object, user_id: object) -> int | None:
    """``user_id`` を、今つながっている接続のまま退室させ、残った在室人数を返す。

    もう在室していなければ ``None``。接続を張らずに入れた参加者や、接続を持ったまま在室情報から
    消したい参加者に使う（``presence.remove_member`` は今の接続を渡したときだけ退室させる）。
    """
    profile = presence._client().hget(presence._members(room_id), str(user_id))
    conn = json.loads(str(profile)).get("conn", "") if profile is not None else ""
    return presence.remove_member(room_id, user_id, conn)


@database_sync_to_async
def stored_room(room_id: object) -> Room:
    """DB にある ``room_id`` のルーム（WebSocket で作ったルームを、async のテストから引く）。"""
    return Room.objects.get(room_id=room_id)


def is_in_room(room_id: object, user_id: object) -> bool:
    """``user_id`` が ``room_id`` に在室しているか。"""
    return any(
        member["user_id"] == str(user_id) for member in presence.list_members(room_id)
    )


class AnimeRoomFactory(_RoomFactory):
    """dアニメストアのルーム。"""

    service = ANIME_STORE.key
    part_id = "123456"
    meta = factory.LazyAttribute(lambda room: ANIME_STORE.to_meta(room.part_id))


class DmmRoomFactory(_RoomFactory):
    """DMM TV のルーム。"""

    service = DMM_TV.key
    part_id = "c7tzzizzvhuj53zhmpf9aa2c0"
    meta = factory.LazyAttribute(lambda room: DMM_TV.to_meta(room.part_id))


def is_in_any_room(user_id: object) -> bool:
    """``user_id`` がどこかのルームに在室しているか。"""
    client = presence._client()
    return any(
        client.hexists(key, str(user_id))
        for key in client.scan_iter("dparty:room:*:members")
    )


def anyone_in_any_room() -> bool:
    """どこかのルームに在室者がいるか。"""
    return any(True for _ in presence._client().scan_iter("dparty:room:*:members"))


def react(room: Room, reaction_type: str = "S", day=None) -> None:
    """``room`` で ``reaction_type``（保存値）が押されたことにする（まだ統計には入らない）。"""
    presence.count_reaction(room.room_id, day or timezone.localdate(), reaction_type)


def pending_reactions(room_id: object) -> int:
    """``room_id``（ルームの行でもよい）で数えている、まだ統計に入っていないリアクションの数。"""
    room_id = getattr(room_id, "room_id", room_id)
    return sum(presence.reaction_counts(room_id).values())


def send_effect(room: Room, effect_type: str = "fireworks", day=None) -> None:
    """``room`` で ``effect_type`` が送られたことにする（まだ統計には入らない）。"""
    presence.count_effect(room.room_id, day or timezone.localdate(), effect_type)


def pending_effects(room_id: object) -> int:
    """``room_id``（ルームの行でもよい）で数えている、まだ統計に入っていないエフェクトの数。"""
    room_id = getattr(room_id, "room_id", room_id)
    return sum(presence.effect_counts(room_id).values())


def reaction_stats(service: Service):
    """``service`` の日ごとのリアクションの集計（``DailyReactionStat``）の行。"""
    return DailyReactionStat.objects.filter(service=service.key)


def effect_stats(service: Service):
    """``service`` の日ごとのエフェクトの集計（``DailyEffectStat``）の行。"""
    return DailyEffectStat.objects.filter(service=service.key)
