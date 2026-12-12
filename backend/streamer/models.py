import uuid
from dataclasses import dataclass
lazy from collections.abc import Callable

from django.db import models

from .codes import ROOM_CODE_LENGTH, new_room_code
from .mixins import LogicalDeletionMixin

# 長さの上限。WebSocket の入力検証（``format.py``）も同じ値を使う。
# dアニメストアの part_id は数値の partId。
PART_ID_MAX_LENGTH = 16
# DMM TV の part_id（``season/content`` の id）は、それより長い。
DMM_PART_ID_MAX_LENGTH = 128
TITLE_MAX_LENGTH = 255
USER_NAME_MAX_LENGTH = 20
USER_ICON_MAX_LENGTH = 64
DEFAULT_USER_NAME = "user"
# react-icons (Font Awesome 6) のキー。
DEFAULT_USER_ICON = "FaRegUser"


class ReactionType(models.TextChoices):
    cry = "C", "cry"
    middle_finger = "MF", "middle_finger"
    smile = "S", "smile"
    thumbs_up = "TU", "thumbs_up"
    fav = "F", "favorite"


class EffectType(models.TextChoices):
    """統計に数えるエフェクトの種類。値は配信の ``effect_type`` そのもの。

    種類の一覧は拡張機能（``extension/src/domain/effects.ts`` の ``EFFECT_TYPES``）が持ち、
    ここはその写し（``test_protocol_contract.py`` が突き合わせる）。一覧に無い種類も配るが、
    数えない（拡張機能が先に種類を足しても、統計に知らない値が入らない）。
    """

    fireworks = "fireworks"
    clap = "clap"
    party = "party"
    cracker = "cracker"
    missile = "missile"


class ServiceKey(models.TextChoices):
    """動画配信サービス。値は ``Service.key`` と同じ。"""

    anime_store = "anime_store", "dアニメストア"
    dmm_tv = "dmm_tv", "DMM TV"


class Room(LogicalDeletionMixin):
    """ルーム。主キーは UUID で、共有 URL には ``code`` を載せる。"""

    room_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    service = models.CharField(max_length=16, choices=ServiceKey.choices)
    # 共有 URL に載せる短い文字列（``codes.py``）。
    code = models.CharField(
        max_length=ROOM_CODE_LENGTH, unique=True, default=new_room_code, editable=False
    )
    # 再生している話。形はサービスごとに違う（``Service.to_meta``）。
    meta = models.JSONField(default=dict)
    # 作成時に拡張機能が送る作品名（以後は更新しない）。OGP などに使う。
    title = models.CharField(max_length=TITLE_MAX_LENGTH, blank=True, default="")
    # ルーム設定。作成時はすべて ``False`` で、ホストだけが ``update_setting`` で変えられる。
    # ホスト以外の再生操作を捨てる（リアクションは通す）。
    one_way = models.BooleanField(default=False)
    # ホストが抜けたらルームを消す。
    owner_leave_delete = models.BooleanField(default=False)
    # リアクションを配信も保存もしない。
    disable_reaction = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def part_id(self) -> str:
        """再生している話を、拡張機能とやり取りする文字列にしたもの。"""
        return service_of(self).to_part_id(self.meta)


class DailyReactionStat(models.Model):
    """サービス × 日 × 種別のリアクションの集計。``(service, date, reaction_type)`` で一意。

    ルームが続く間は Redis で数え（``presence.py``）、ルーム終了時に
    ``reactions.add_reaction_counts`` がここへ足す。
    """

    service = models.CharField(max_length=16, choices=ServiceKey.choices)
    date = models.DateField()
    reaction_type = models.CharField(max_length=3, choices=ReactionType.choices)
    count = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["service", "date", "reaction_type"],
                name="uniq_dailyreactionstat_slot",
            )
        ]
        indexes = [models.Index(fields=["date"])]


class DailyEffectStat(models.Model):
    """サービス × 日 × 種類のエフェクトの集計。``(service, date, effect_type)`` で一意。

    リアクションと同じく、ルームが続く間は Redis で数え（``presence.py``）、ルーム終了時に
    ``reactions.add_effect_counts`` がここへ足す。
    """

    service = models.CharField(max_length=16, choices=ServiceKey.choices)
    date = models.DateField()
    # ``EffectType`` の値。choices にしない（種類を足すたびに migration が要らないように）。
    # 数えるのは consumer が ``EffectType`` にあると確かめたものだけ。
    effect_type = models.CharField(max_length=16)
    count = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["service", "date", "effect_type"],
                name="uniq_dailyeffectstat_slot",
            )
        ]
        indexes = [models.Index(fields=["date"])]


class HourlyEntryStat(models.Model):
    """サービス × 日 × 時間帯の入室数。``(service, date, hour)`` で一意。

    入室（ルームの作成と参加）のたびに ``entries.record_entry`` が 1 を足す。統計 API の
    利用者数はここから数える。日付と時間帯は settings の TIME_ZONE で切る。
    """

    service = models.CharField(max_length=16, choices=ServiceKey.choices)
    date = models.DateField()
    hour = models.PositiveSmallIntegerField()
    count = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["service", "date", "hour"], name="uniq_hourlyentrystat_slot"
            )
        ]
        indexes = [models.Index(fields=["date"])]


class RoomEntryStat(models.Model):
    """閉じたルームに入った延べ人数（作成と参加。再接続で戻った分は数えない）。

    ルームが続く間は在室情報（Redis。``presence.count_entries``）で数え、ルームを閉じるときに
    ``entries.add_room_entries`` がここへ移す。``Room`` の列にしないのは、本番の migrate が新しい
    Pod が動き出した後に走るため（``Room`` に列を足すと、migrate までの間はルームを引けず、
    入室も再接続も落ちる）。
    """

    room = models.OneToOneField(
        Room, primary_key=True, on_delete=models.CASCADE, related_name="entry_stat"
    )
    count = models.PositiveIntegerField(default=0)


# --- 動画配信サービス --------------------------------------------------------------
# テーブルは全サービスで共通。サービスごとに違うのは、再生している話の表し方だけ。
# 拡張機能とは今までどおり 1 本の文字列（``part_id``）でやり取りし、DB には ``meta``（JSON）で持つ。


def _anime_meta(part_id: str) -> dict:
    return {"part_id": part_id}


def _anime_part_id(meta: dict) -> str:
    return str(meta.get("part_id", ""))


def _dmm_meta(part_id: str) -> dict:
    # DMM の再生ページは ``?season=..&content=..`` の両方で話が決まるので、拡張機能は
    # ``season/content`` をまとめて送る。スラッシュが無ければ content だけ。
    # migration 0011 の SQL（``streamer_room_meta``）と同じ分け方にしている。
    season, slash, content = part_id.partition("/")
    return (
        {"season": season, "content": content}
        if slash
        else {"season": "", "content": part_id}
    )


def _dmm_part_id(meta: dict) -> str:
    season, content = str(meta.get("season", "")), str(meta.get("content", ""))
    return f"{season}/{content}" if season else content


@dataclass(frozen=True)
class Service:
    """1 つの動画配信サービス。"""

    # 管理画面などで人に見せるサービス名。
    label: str
    # DB とログに載せるサービス名（``anime_store`` / ``dmm_tv``）。
    key: str
    # URL と REST API に載せるサービス名（``anime-store`` / ``dmm-tv``）。
    slug: str
    # 拡張機能から受け取る ``part_id`` の長さの上限。
    part_id_max_length: int
    # ``part_id`` と ``meta`` の変換。
    to_meta: Callable[[str], dict]
    to_part_id: Callable[[dict], str]

    @property
    def rooms(self):
        return Room.objects.filter(service=self.key)

    @property
    def reaction_stats(self):
        return DailyReactionStat.objects.filter(service=self.key)

    @property
    def effect_stats(self):
        return DailyEffectStat.objects.filter(service=self.key)

    @property
    def entry_stats(self):
        return HourlyEntryStat.objects.filter(service=self.key)


ANIME_STORE = Service(
    label=ServiceKey.anime_store.label,
    key=ServiceKey.anime_store.value,
    slug="anime-store",
    part_id_max_length=PART_ID_MAX_LENGTH,
    to_meta=_anime_meta,
    to_part_id=_anime_part_id,
)
DMM_TV = Service(
    label=ServiceKey.dmm_tv.label,
    key=ServiceKey.dmm_tv.value,
    slug="dmm-tv",
    part_id_max_length=DMM_PART_ID_MAX_LENGTH,
    to_meta=_dmm_meta,
    to_part_id=_dmm_part_id,
)
# 全サービス（サービスを増やしたらここと ``ServiceKey`` へ足す）。
SERVICES = (ANIME_STORE, DMM_TV)
_SERVICE_BY_KEY = {service.key: service for service in SERVICES}


def service_of(room: Room) -> Service:
    """``room`` のサービス。"""
    return _SERVICE_BY_KEY[room.service]
