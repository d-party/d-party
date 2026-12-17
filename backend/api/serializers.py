"""REST API のレスポンスの形。

drf-spectacular がここから OpenAPI スキーマ（``backend/openapi.json``）を作り、
frontend と拡張機能の orval がそのスキーマから TypeScript の型とクライアントを作る。
クラス名から ``Serializer`` を除いたものがスキーマ名（= TypeScript の型名）になる。

``data`` / ``label`` は DRF の ``Serializer`` / ``Field`` が持つ属性と同名なので、
スタブ上は代入の型が合わない（実行時はメタクラスがフィールドとして取り出す）。
"""

from rest_framework import serializers

from announcements.models import Announcement
from streamer.fixed_rooms import MAX_LOOKUP_CODES
from streamer.models import (
    DEFAULT_FIXED_ROOM_ICON,
    FIXED_ROOM_ICON_MAX_LENGTH,
    FIXED_ROOM_NAME_MAX_LENGTH,
    SERVICES,
)


class ApiMessageSerializer(serializers.Serializer):
    message = serializers.CharField()


class VersionCheckResultSerializer(serializers.Serializer):
    is_possible = serializers.BooleanField(
        help_text="拡張機能のバージョンが backend の要求を満たすか。"
    )


class RoomSerializer(serializers.Serializer):
    room_id = serializers.UUIDField(help_text="ルームの id。WebSocket の入室に使う。")
    code = serializers.CharField(
        help_text="共有 URL（`/room?code=...`）に載せるコード。"
    )
    service = serializers.ChoiceField(
        choices=[service.slug for service in SERVICES],
        help_text="ルームの動画配信サービス。",
    )
    title = serializers.CharField(
        allow_blank=True, help_text="作品名。古い拡張機能が作ったルームでは空文字。"
    )
    meta = serializers.DictField(
        help_text=(
            "再生している話。形はサービスごとに違う（dアニメストアは `part_id`、"
            "DMM TV は `season` と `content`）。"
        )
    )
    redirect_url = serializers.URLField(
        help_text="配信サービス（dアニメストア / DMM TV）の再生ページの URL。"
    )


_SERVICE_SLUGS = [service.slug for service in SERVICES]
_META_HELP = "話。形はサービスごとに違う（dアニメストアは `part_id`、DMM TV は `season` と `content`）。"


class FixedRoomBookmarkSerializer(serializers.Serializer):
    service = serializers.ChoiceField(
        choices=_SERVICE_SLUGS, help_text="動画配信サービス。"
    )
    meta = serializers.DictField(help_text=_META_HELP)
    title = serializers.CharField(
        allow_blank=True, help_text="話の題名（拡張機能が送ったもの）。"
    )
    position = serializers.FloatField(
        help_text="続きから始める位置（秒）。集まりが閉じたときの位置の少し手前。"
    )
    bookmarked_at = serializers.DateTimeField(help_text="しおりを書いた時刻。")


class FixedRoomHistoryEntrySerializer(serializers.Serializer):
    service = serializers.ChoiceField(
        choices=_SERVICE_SLUGS, help_text="動画配信サービス。"
    )
    meta = serializers.DictField(help_text=_META_HELP)
    title = serializers.CharField(allow_blank=True, help_text="話の題名。")
    watched_at = serializers.DateTimeField(
        help_text="この話を見始めた時刻（同じ話を続けて始め直したら、新しい方）。"
    )
    url = serializers.URLField(
        help_text="この話の再生ページ（ルームには入らない。ロビーが別タブで開くリンク）。"
    )


class FixedRoomSerializer(serializers.Serializer):
    code = serializers.CharField(
        help_text="共有 URL（`/room?code=...`）に載せるコード（12 文字）。"
    )
    name = serializers.CharField(help_text="常設ルームの名前。")
    icon = serializers.CharField(
        help_text=(
            "常設ルームのアイコン（react-icons の Font Awesome 6 のキー。`FaCouch` など）。"
            "知らないキーは既定の絵で表示する。"
        )
    )
    state = serializers.ChoiceField(
        choices=["empty", "idle", "live"],
        help_text=(
            "`empty`: 何も読み込まれていない。`idle`: 誰もいない（しおりから続きを始められる）。"
            "`live`: 集まりが続いている。"
        ),
    )
    members = serializers.IntegerField(
        help_text="集まりにいる人数（`live` でなければ 0）。"
    )
    load_by_owner_only = serializers.BooleanField(
        help_text="作品を読み込めるのはオーナーだけか。"
    )
    bookmark = FixedRoomBookmarkSerializer(
        allow_null=True,
        help_text="しおり（最後に見ていた話と位置。`live` では今見ている話）。`empty` では null。",
    )


class FixedRoomDetailSerializer(FixedRoomSerializer):
    history = FixedRoomHistoryEntrySerializer(
        many=True,
        help_text=(
            "視聴履歴の最初のページ（新しい順。100 件まで）。続きは `history_next_cursor` を"
            "`GET /fixed-rooms/{code}/history` の `cursor` に渡して読む。"
        ),
    )
    history_next_cursor = serializers.CharField(
        allow_null=True, help_text="視聴履歴の続きを読むカーソル。続きが無ければ null。"
    )
    room = RoomSerializer(
        allow_null=True,
        help_text="続いている集まり（`live` のとき。`code` は常設ルームのコード）。",
    )


class FixedRoomHistoryPageSerializer(serializers.Serializer):
    entries = FixedRoomHistoryEntrySerializer(
        many=True, help_text="視聴履歴の 1 ページ（新しい順。100 件まで）。"
    )
    next_cursor = serializers.CharField(
        allow_null=True, help_text="続きを読むカーソル。続きが無ければ null。"
    )


class FixedRoomListResultSerializer(serializers.Serializer):
    data = FixedRoomSerializer(many=True)  # type: ignore[assignment]


class FixedRoomCreateRequestSerializer(serializers.Serializer):
    name = serializers.CharField(
        max_length=FIXED_ROOM_NAME_MAX_LENGTH,
        help_text="常設ルームの名前（1〜30 文字。改行などの制御文字は使えない）。",
    )
    icon = serializers.CharField(
        required=False,
        max_length=FIXED_ROOM_ICON_MAX_LENGTH,
        help_text=f"アイコン（react-icons のキー。英数字だけ）。省略すると `{DEFAULT_FIXED_ROOM_ICON}`。",
    )


class FixedRoomUpdateRequestSerializer(serializers.Serializer):
    name = serializers.CharField(
        required=False,
        max_length=FIXED_ROOM_NAME_MAX_LENGTH,
        help_text="新しい名前。",
    )
    icon = serializers.CharField(
        required=False,
        max_length=FIXED_ROOM_ICON_MAX_LENGTH,
        help_text="新しいアイコン（react-icons のキー。英数字だけ）。",
    )
    load_by_owner_only = serializers.BooleanField(
        required=False, help_text="作品を読み込めるのをオーナーだけにするか。"
    )


FIXED_ROOM_LOOKUP_HELP = (
    f"常設ルームのコード。繰り返して {MAX_LOOKUP_CODES} 個まで渡せる。"
)


class CountSerializer(serializers.Serializer):
    count = serializers.IntegerField()


class CountResultSerializer(serializers.Serializer):
    data = CountSerializer()  # type: ignore[assignment]


class PerDayCountSerializer(serializers.Serializer):
    day = serializers.DateField()
    count = serializers.IntegerField()


class PerDayResultSerializer(serializers.Serializer):
    data = PerDayCountSerializer(many=True)  # type: ignore[assignment]


class HourlyAverageSerializer(serializers.Serializer):
    hour = serializers.IntegerField(
        min_value=0,
        max_value=23,
        help_text="時間帯（0〜23 時。サーバのタイムゾーン）。",
    )
    average = serializers.FloatField(
        help_text="その時間帯に入室したユーザー数の 1 日あたりの平均。"
    )


class HourlyAverageResultSerializer(serializers.Serializer):
    data = HourlyAverageSerializer(many=True)  # type: ignore[assignment]


class WeekdayAverageSerializer(serializers.Serializer):
    weekday = serializers.IntegerField(
        min_value=0,
        max_value=6,
        help_text="曜日（0 が月曜、6 が日曜。サーバのタイムゾーン）。",
    )
    average = serializers.FloatField(
        help_text="その曜日に入室したユーザー数の 1 日あたりの平均。"
    )


class WeekdayAverageResultSerializer(serializers.Serializer):
    data = WeekdayAverageSerializer(many=True)  # type: ignore[assignment]


class ReactionTypeCountSerializer(serializers.Serializer):
    count = serializers.IntegerField()
    reaction_type = serializers.CharField()


class ReactionTypeCountResultSerializer(serializers.Serializer):
    data = ReactionTypeCountSerializer(many=True)  # type: ignore[assignment]


class EffectTypeCountSerializer(serializers.Serializer):
    count = serializers.IntegerField()
    effect_type = serializers.CharField(
        help_text="エフェクトの種類（配信の effect_type と同じ。例 fireworks）。"
    )


class EffectTypeCountResultSerializer(serializers.Serializer):
    data = EffectTypeCountSerializer(many=True)  # type: ignore[assignment]


class AnnouncementSerializer(serializers.ModelSerializer):
    class Meta:
        model = Announcement
        fields = ("id", "message", "level", "starts_at", "ends_at")
        # 応答専用。read_only にするとスキーマで全項目が必須になる。
        read_only_fields = fields
        # 管理画面向けの help_text の代わりに、クライアント向けの説明をスキーマに載せる。
        extra_kwargs = {
            "message": {
                "help_text": (
                    "本文（管理画面で入力した生の文字列）。Markdown のインラインリンク "
                    "`[テキスト](URL)` を含むことがある（ほかの Markdown は含めない）。"
                    "リンクとして描画してよいのは、URL が https:// で始まってホストがあり、"
                    "空白・制御文字・バックスラッシュ・ユーザー情報を含まず、テキストが空でない"
                    "ものだけ。それ以外は元の文字列のまま出す。HTML として解釈しないこと。"
                )
            }
        }


class AnnouncementListResultSerializer(serializers.Serializer):
    data = AnnouncementSerializer(many=True)  # type: ignore[assignment]
