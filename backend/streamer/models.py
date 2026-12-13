import uuid
from dataclasses import dataclass
lazy from collections.abc import Callable

from django.db import models

from .codes import (
    FIXED_ROOM_CODE_LENGTH,
    ROOM_CODE_LENGTH,
    insert_with_unique_code,
    new_fixed_room_code,
    new_room_code,
)
from .mixins import LogicalDeletionMixin

# 長さの上限。WebSocket の入力検証（``format.py``）も同じ値を使う。
# dアニメストアの part_id は数値の partId。
PART_ID_MAX_LENGTH = 16
# DMM TV の part_id（``season/content`` の id）は、それより長い。
DMM_PART_ID_MAX_LENGTH = 128
TITLE_MAX_LENGTH = 255
USER_NAME_MAX_LENGTH = 20
USER_ICON_MAX_LENGTH = 64
# 常設ルームの名前（利用者が付ける。OGP にも出る）。
FIXED_ROOM_NAME_MAX_LENGTH = 30
# 常設ルームのアイコン（react-icons (Font Awesome 6) のキー）。選べる一覧は ``packages/ui`` の ``roomIcons.tsx``
# が持ち、ここは形だけを確かめる（``fixed_rooms.clean_icon``）。知らないキーは表示する側が既定の絵にする。
FIXED_ROOM_ICON_MAX_LENGTH = 64
DEFAULT_FIXED_ROOM_ICON = "FaCouch"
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

    class Meta:
        indexes = [
            # 続いているルームだけの索引。閉じたルームの行は統計のために 1 年以上残る（``close_expired_rooms`` の
            # ``ROOM_RETENTION_DAYS``）ので、続いているルームを数える · 探す問い合わせ（統計の「接続中」·
            # 管理画面 · cron の期限切れ）が、閉じた行を全部読まないようにする。
            models.Index(
                fields=["created_at"],
                name="room_alive_created",
                condition=models.Q(deleted_at__isnull=True),
            )
        ]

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


class FixedRoom(models.Model):
    """常設ルーム。ずっと同じ共有 URL（``code``）で集まれる、作品を差し替えられるルーム。

    1 回ごとの集まりは、今までどおりの ``Room`` を作って ``session`` に結び付ける（入退室 · 同期 ·
    統計 · 寿命は ``Room`` のまま）。全員が抜けて ``Room`` が閉じても、最後に見ていた話と位置
    （しおり。``bookmark_*``）が残り、次に URL を開いた人はそこから始められる。

    結び付きを ``Room`` の列にしないのは ``RoomEntryStat`` と同じ理由（本番の migrate は新しい Pod が
    動き出した後に走るので、``Room`` に列を足すと migrate までの間ルームを引けなくなる）。
    この表に触るのは常設ルームの処理だけで、ふつうのルームの処理からは失敗しても止めない
    （``repository._guarded``）。

    オーナーは拡張機能が作る匿名の鍵（``chrome.storage.sync`` に置く乱数）で見分け、ここには
    その SHA-256 だけを持つ（``fixed_rooms.hash_owner_key``）。削除は論理削除にしない（履歴ごと消す）。
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # 共有 URL（``/room?code=``）に載せる。ルームのコード（11 文字）と長さで見分ける（``codes.py``）。
    # 一意は ``Meta.constraints`` で持つ（``unique=True`` だと、使わない LIKE 用の索引も付く）。
    code = models.CharField(
        max_length=FIXED_ROOM_CODE_LENGTH, default=new_fixed_room_code
    )
    name = models.CharField(max_length=FIXED_ROOM_NAME_MAX_LENGTH)
    icon = models.CharField(
        max_length=FIXED_ROOM_ICON_MAX_LENGTH, default=DEFAULT_FIXED_ROOM_ICON
    )
    # オーナーの鍵の SHA-256（16 進）。鍵そのものは保存しない · ログに出さない。
    # 索引は ``Meta.indexes``（``db_index=True`` だと、使わない LIKE 用の索引も付く）。
    owner_key_hash = models.CharField(max_length=64, editable=False)
    # 作品の読み込みをオーナーに限る。既定は URL を知っている全員。
    load_by_owner_only = models.BooleanField(default=False)
    # 今の集まり。閉じたルーム（論理削除）を指したままのこともあるので、``Room.is_alive`` も見る。
    session = models.OneToOneField(
        Room,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="fixed_room",
    )
    # しおり（最後に見ていた話と位置）。``bookmark_service`` が空なら、何も読み込まれていない。
    bookmark_service = models.CharField(
        max_length=16, choices=ServiceKey.choices, blank=True, default=""
    )
    bookmark_meta = models.JSONField(default=dict, blank=True)
    bookmark_title = models.CharField(
        max_length=TITLE_MAX_LENGTH, blank=True, default=""
    )
    bookmark_position = models.FloatField(default=0)
    bookmarked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    # 最後に集まりを始めた時刻。
    last_used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["code"], name="fixed_room_code")]
        # オーナーの常設ルームの一覧 · 作れる数の上限の確認（どちらも一致だけ）。
        indexes = [models.Index(fields=["owner_key_hash"], name="fixed_room_owner")]

    def __str__(self) -> str:
        return self.name

    @property
    def has_bookmark(self) -> bool:
        return self.bookmark_service != ""


class FixedRoomHistory(models.Model):
    """常設ルームで見た話の履歴。話がルームの話になったとき（読み込み · 次の話へ進む）に 1 行。

    直前の行と同じ話なら行を足さずに時刻を更新する（「続きから」で同じ話を始め直したときなど）。
    常設ルームごとに新しい方から ``fixed_rooms.HISTORY_LIMIT`` 行だけを残す。個人ごとの履歴は作らない
    （誰が見たかは持たない）。
    """

    # 単独の索引は付けない。下の ``(fixed_room, -watched_at)`` が先頭の列で同じ役をする。
    fixed_room = models.ForeignKey(
        FixedRoom, on_delete=models.CASCADE, related_name="history", db_index=False
    )
    service = models.CharField(max_length=16, choices=ServiceKey.choices)
    meta = models.JSONField(default=dict)
    title = models.CharField(max_length=TITLE_MAX_LENGTH, blank=True, default="")
    watched_at = models.DateTimeField()

    class Meta:
        verbose_name_plural = "fixed room history"
        indexes = [models.Index(fields=["fixed_room", "-watched_at"])]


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


def service_by_key(key: str) -> Service:
    """``Service.key``（DB の ``service`` 列の値）のサービス。"""
    return _SERVICE_BY_KEY[key]


def insert_room(service: Service, part_id: str, title: str) -> Room:
    """ルームの行を作る。コードが既存のルームと重なったら引き直す。"""
    return insert_with_unique_code(
        lambda: Room.objects.create(
            service=service.key,
            code=new_room_code(),
            meta=service.to_meta(part_id),
            title=title,
        )
    )
