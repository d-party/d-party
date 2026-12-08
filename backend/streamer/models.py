import uuid
from dataclasses import dataclass

from django.db import models

from .codes import ROOM_CODE_LENGTH, new_room_code
from .mixins import LogicalDeletionMixin

# 列の長さ。WebSocket の入力検証（``format.py``）も同じ値を使う。
PART_ID_MAX_LENGTH = 16
# DMM TV の part_id（``season/content`` の id）は dアニメストアの数値 partId より長い。
DMM_PART_ID_MAX_LENGTH = 128
TITLE_MAX_LENGTH = 255
USER_NAME_MAX_LENGTH = 20
USER_ICON_MAX_LENGTH = 64
DEFAULT_USER_NAME = "user"
# react-icons (Font Awesome 6) のキー。
DEFAULT_USER_ICON = "FaRegUser"


# --- 抽象基底（サービス共通のスキーマ） ---------------------------------------
# dアニメストア（``Anime*``）と DMM TV（``Dmm*``）はテーブルを分け、列はここから継承する。
# 抽象継承なので既存の dアニメストアのテーブルは変わらない。ルームへの外部キーは参照先が
# サービスごとに違うので、具象の側で宣言する。


class BaseRoom(LogicalDeletionMixin):
    """ルームの共通スキーマ。具象は ``AnimeRoom`` / ``DmmRoom``。"""

    room_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    part_id = models.CharField(max_length=PART_ID_MAX_LENGTH)
    # 作成時に拡張機能が送る作品名（以後は更新しない）。OGP などに使う。
    title = models.CharField(max_length=TITLE_MAX_LENGTH, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class BaseSetting(models.Model):
    """ルームごとの詳細設定の共通スキーマ。具象は ``Setting`` / ``DmmSetting``。

    ルーム作成時にすべて ``False`` で作り、ホストだけが ``update_setting`` で変えられる。
    主キー兼外部キーの ``room`` は具象側で宣言する。

    Attributes:
        one_way: ホスト以外の再生操作を捨てる（リアクションは通す）。
        owner_leave_delete: ホストが抜けたらルームを消す。
        disable_reaction: リアクションを配信も保存もしない。
    """

    one_way = models.BooleanField(default=False)
    owner_leave_delete = models.BooleanField(default=False)
    disable_reaction = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    # ``type[BaseSetting]`` 越しに ``.objects`` を型付きで使うため（挙動は既定と同じ）。
    objects = models.Manager()

    class Meta:
        abstract = True


class ReactionType(models.TextChoices):
    cry = "C", "cry"
    middle_finger = "MF", "middle_finger"
    smile = "S", "smile"
    thumbs_up = "TU", "thumbs_up"
    fav = "F", "favorite"


class BaseRoomHistory(models.Model):
    """入退室履歴の共通スキーマ。具象は ``AnimeRoomHistory`` / ``DmmRoomHistory``。"""

    user_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    type = models.CharField(max_length=20)

    class Meta:
        abstract = True


class BaseReactionStat(models.Model):
    """日次 × 種別のリアクションの集計（共通スキーマ）。

    ルームが続く間は Redis で数え（``presence.py``）、ルーム終了時に
    ``reactions.add_reaction_counts`` がここへ足す。``(date, reaction_type)`` で一意。

    具象（``ReactionStat`` / ``DmmReactionStat``）は制約・インデックス名が衝突しないよう
    それぞれ独自の ``Meta`` を宣言する。
    """

    date = models.DateField()
    reaction_type = models.CharField(max_length=3, choices=ReactionType.choices)
    count = models.PositiveIntegerField(default=0)

    # ``BaseSetting`` と同じ。
    objects = models.Manager()

    class Meta:
        abstract = True


class BaseEntryStat(models.Model):
    """日 × 時間帯ごとの入室数（共通スキーマ）。具象は ``EntryStat`` / ``DmmEntryStat``。

    入室（ルームの作成と参加）のたびに ``entries.record_entry`` が 1 を足す。統計 API は
    参加ユーザーの行ではなくここから数えるので、参加ユーザーを消しても統計は変わらない。
    日付と時間帯は settings の TIME_ZONE で切る。``(date, hour)`` で一意。
    """

    date = models.DateField()
    hour = models.PositiveSmallIntegerField()
    count = models.PositiveIntegerField(default=0)

    # ``BaseSetting`` と同じ。
    objects = models.Manager()

    class Meta:
        abstract = True


# --- dアニメストア（列は従来と同じに保つ） ---------------------------------------


class AnimeRoom(BaseRoom):
    pass


class Setting(BaseSetting):
    room = models.OneToOneField(
        AnimeRoom,
        primary_key=True,
        on_delete=models.CASCADE,
        related_name="setting",
    )


class AnimeRoomHistory(BaseRoomHistory):
    room_id = models.ForeignKey(AnimeRoom, on_delete=models.CASCADE)


class ReactionStat(BaseReactionStat):
    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["date", "reaction_type"], name="uniq_reactionstat_date_type"
            )
        ]
        indexes = [models.Index(fields=["date"])]


class EntryStat(BaseEntryStat):
    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["date", "hour"], name="uniq_entrystat_date_hour"
            )
        ]


# --- DMM TV ---------------------------------------------------------------------


class DmmRoom(BaseRoom):
    # ``season/content``（それぞれ 25 文字前後）が入るよう、基底の 16 文字を広げる。
    part_id = models.CharField(max_length=DMM_PART_ID_MAX_LENGTH)


class DmmSetting(BaseSetting):
    room = models.OneToOneField(
        DmmRoom,
        primary_key=True,
        on_delete=models.CASCADE,
        related_name="setting",
    )


class DmmRoomHistory(BaseRoomHistory):
    room_id = models.ForeignKey(DmmRoom, on_delete=models.CASCADE)


class DmmReactionStat(BaseReactionStat):
    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["date", "reaction_type"],
                name="uniq_dmm_reactionstat_date_type",
            )
        ]
        indexes = [models.Index(fields=["date"])]


class DmmEntryStat(BaseEntryStat):
    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["date", "hour"], name="uniq_dmm_entrystat_date_hour"
            )
        ]


# --- 全サービス共通のテーブル（移行先） --------------------------------------------
# サービスごとに分けていたテーブルを 1 つにまとめる。今はまだ読み書きに使っていない。
# 上のテーブルへの書き込みを DB のトリガー（migration 0011）がここへ写しているので、
# 次のリリースで読み書きをこちらへ切り替えられる（切り替えたら上のテーブルは消す）。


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
    # 再生している話。形はサービスごとに違う（dアニメストアは ``{"part_id": ...}``、
    # DMM TV は ``{"season": ..., "content": ...}``）。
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


class DailyReactionStat(models.Model):
    """サービス × 日 × 種別のリアクションの集計。``(service, date, reaction_type)`` で一意。"""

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


class HourlyEntryStat(models.Model):
    """サービス × 日 × 時間帯の入室数。``(service, date, hour)`` で一意。

    日付と時間帯は settings の TIME_ZONE で切る。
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


# --- サービスごとのモデル一式 ------------------------------------------------------
# consumer・``repository.py``・``reactions.py``・統計 API はこれを受け取って動く。


@dataclass(frozen=True)
class Service:
    """1 つの動画配信サービスが使う具象モデルの組。"""

    # 管理画面などで人に見せるサービス名。
    label: str
    # ログなど機械が読む側のサービス名（``anime_store`` / ``dmm_tv``）。
    key: str
    room: type[BaseRoom]
    setting: type[BaseSetting]
    reaction_stat: type[BaseReactionStat]
    entry_stat: type[BaseEntryStat]

    @property
    def part_id_max_length(self) -> int:
        max_length = self.room._meta.get_field("part_id").max_length
        assert max_length is not None  # noqa: S101 - CharField は必ず持つ
        return max_length


ANIME_STORE = Service(
    label="dアニメストア",
    key="anime_store",
    room=AnimeRoom,
    setting=Setting,
    reaction_stat=ReactionStat,
    entry_stat=EntryStat,
)
DMM_TV = Service(
    label="DMM TV",
    key="dmm_tv",
    room=DmmRoom,
    setting=DmmSetting,
    reaction_stat=DmmReactionStat,
    entry_stat=DmmEntryStat,
)
# 全サービス。統計・ghost の回収・期限切れのクローズと ``repository._service_of`` が回す
# （サービスを増やしたらここへ足す）。
SERVICES = (ANIME_STORE, DMM_TV)
