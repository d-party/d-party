import logging
from typing import ClassVar

from django.contrib import admin
from django.contrib.auth.admin import GroupAdmin as BaseGroupAdmin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin
from django.contrib.auth.models import Group, User
from django.db.models import F
from django.urls import reverse
from django.utils.html import format_html
from django.utils.translation import gettext_lazy as _
from django_otp_webauthn.admin import (
    WebAuthnCredentialAdmin as BaseWebAuthnCredentialAdmin,
)
from django_otp_webauthn.models import WebAuthnCredential
from unfold.admin import ModelAdmin
from unfold.forms import AdminPasswordChangeForm, UserChangeForm, UserCreationForm

from . import closing, fixed_rooms, presence
from .models import FixedRoom, FixedRoomHistory, Room, RoomEntryStat

logger = logging.getLogger(__name__)

# 1 回のアクションでログに載せる主キーの上限（「すべて選択」で全行を選べるため）。
MAX_LOGGED_PKS = 100


def _log_admin_action(event: str, request, queryset) -> None:
    """独自のアクションは管理画面の履歴（LogEntry）に残らないので、誰が何をしたかをログに残す。"""
    pks = [str(pk) for pk in queryset.values_list("pk", flat=True)[:MAX_LOGGED_PKS]]
    count = queryset.count()
    logger.info(
        "%s %d %s by %s",
        event,
        count,
        queryset.model._meta.label,
        request.user.get_username(),
        extra={
            "event": event,
            "model": queryset.model._meta.label,
            "count": count,
            "pks": pks,
            "admin_user_id": request.user.pk,
        },
    )


@admin.action(
    description="Logically delete selected items",
    permissions=["change", "delete"],
)
def logically_delete(modeladmin, request, queryset):
    # 論理削除で alive() から外れる前に記録する。
    _log_admin_action("admin_logically_deleted", request, queryset)
    queryset.delete()


@admin.action(
    description="Revive selected items",
    permissions=["change", "delete"],
)
def revive(modeladmin, request, queryset):
    _log_admin_action("admin_revived", request, queryset)
    queryset.revive()


class ActiveFilter(admin.SimpleListFilter):
    """開いている行（``deleted_at`` が空）と、論理削除された行を分ける。"""

    title = _("status")
    parameter_name = "active"

    def lookups(self, request, model_admin):
        return (("1", _("Active")), ("0", _("Closed")))

    def queryset(self, request, queryset):
        if self.value() in ("0", "1"):
            return queryset.filter(deleted_at__isnull=self.value() == "1")
        return queryset


class LogicalDeletionModelAdmin(ModelAdmin):
    """Admin base for models using logical deletion (django-unfold themed)."""

    actions = [logically_delete, revive]
    readonly_fields: ClassVar[tuple[str, ...]] = ("deleted_at",)
    ordering = ("-created_at",)

    def get_queryset(self, request):
        # Show every row (including logically deleted) in the admin.
        return self.model.objects.get_queryset()


@admin.register(Room)
class RoomAdmin(LogicalDeletionModelAdmin):
    """ルーム一覧（全サービス）。

    在室人数はルームのカラムではなく、在室情報（Redis。``presence.py``）から引く。
    延べ人数は、続いているルームは在室情報から、閉じたルームは ``RoomEntryStat`` から引く。
    """

    list_display = (
        "room_id",
        "service",
        "title",
        "meta",
        "num_people",
        "num_entries",
        "one_way",
        "owner_leave_delete",
        "disable_reaction",
        "created_at",
        "deleted_at",
    )
    list_filter = (ActiveFilter, "service")
    # 閉じたルームの延べ人数を、行ごとに引かない。
    list_select_related = ("entry_stat",)
    # コードは作ったときに決まり、共有 URL として配られている。
    readonly_fields = (*LogicalDeletionModelAdmin.readonly_fields, "code")

    @admin.display(description=_("in room"))
    def num_people(self, obj):
        """現在の在室人数。終了したルームは 0。"""
        return presence.count_members(obj.room_id)

    @admin.display(description=_("total joined"))
    def num_entries(self, obj):
        """ルームに入った延べ人数（作成と参加。再接続で戻った分は数えない）。

        閉じたときに残した分と、続いている間に数えている分の和。どちらも無ければ（在室情報が
        消えたまま閉じた）分からないので空欄にする。
        """
        try:
            stored = obj.entry_stat.count
        except RoomEntryStat.DoesNotExist:
            stored = None
        # 閉じたルームの在室情報は消えているので、Redis を引かない。
        live = presence.count_entries(obj.room_id) if obj.deleted_at is None else 0
        if stored is None and not live:
            return None
        return (stored or 0) + live


@admin.register(FixedRoomHistory)
class FixedRoomHistoryAdmin(ModelAdmin):
    """常設ルームの視聴履歴（常設ルームごとに最大 ``fixed_rooms.HISTORY_LIMIT`` 行）。読むのと消すのだけ。

    常設ルームの編集画面に inline で並べると、行ごとのフォームの項目で保存の上限
    （``DATA_UPLOAD_MAX_NUMBER_FIELDS``）を超えるので、ページ送りのある一覧に分けている。編集画面からは
    その常設ルームで絞った一覧へリンクする。サイドバーのナビゲーションには載せない（「すべてのアプリケーション」の
    一覧には出る）。
    """

    list_display = ("watched_at", "fixed_room", "service", "title")
    list_filter = ("service",)
    list_select_related = ("fixed_room",)
    list_per_page = 100
    search_fields = ("fixed_room__name", "title")
    ordering = ("-watched_at", "-id")
    readonly_fields = ("fixed_room", "service", "meta", "title", "watched_at")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(FixedRoom)
class FixedRoomAdmin(ModelAdmin):
    """常設ルーム。削除は論理削除ではなく、履歴ごと消える（利用者が消すときと同じ）。

    オーナーの鍵は SHA-256 しか持たないので、ここからオーナーを辿ることはできない。
    """

    list_display = (
        "name",
        "icon",
        "code",
        "in_room",
        "bookmark_service",
        "bookmark_title",
        "load_by_owner_only",
        "created_at",
        "last_used_at",
    )
    list_filter = ("bookmark_service", "load_by_owner_only")
    list_select_related = ("session",)
    search_fields = ("name", "code")
    # 最後に使った（読み込んだ · 続きから）のが新しい順。まだ使っていないものは後ろに、作ったのが新しい順で並べる。
    ordering = (F("last_used_at").desc(nulls_last=True), "-created_at")
    # コードは共有 URL として配られている（変えるのはオーナーの「URL を再発行」だけ）。
    readonly_fields = (
        "code",
        "owner_key_hash",
        "session",
        "created_at",
        "updated_at",
        "history_entries",
    )

    # 消すときは、オーナーが消すときと同じく続いている集まりも閉じ、いた人へ知らせる。
    def delete_model(self, request, obj):
        closing.delete_fixed_room(obj)

    def delete_queryset(self, request, queryset):
        for fixed in queryset.select_related("session"):
            closing.delete_fixed_room(fixed)

    @admin.display(description=_("watch history"))
    def history_entries(self, obj):
        """視聴履歴の行数と、この常設ルームで絞った履歴の一覧へのリンク。"""
        url = reverse("admin:streamer_fixedroomhistory_changelist")
        return format_html(
            '<a class="text-primary-600 dark:text-primary-500" href="{}?fixed_room={}">'
            "{} entries</a>",
            url,
            obj.pk,
            obj.history.count(),
        )

    @admin.display(description=_("in room"))
    def in_room(self, obj):
        """今の集まりの在室人数。集まりが無い（閉じた）なら空欄。"""
        current = fixed_rooms.status(obj)
        return current.members if current.session else None


# auth の User / Group を unfold のフォームで登録し直す。
admin.site.unregister(User)
admin.site.unregister(Group)


@admin.register(User)
class UserAdmin(BaseUserAdmin, ModelAdmin):
    form = UserChangeForm
    add_form = UserCreationForm
    change_password_form = AdminPasswordChangeForm

    list_display = ("username", "email", "is_staff")

    # 管理者アカウントの姓名は使わないので、一覧と編集画面から外す。
    fieldsets = (
        (None, {"fields": ("username", "password")}),
        (_("Personal info"), {"fields": ("email",)}),
        (
            _("Permissions"),
            {
                "fields": (
                    "is_active",
                    "is_staff",
                    "is_superuser",
                    "groups",
                    "user_permissions",
                ),
            },
        ),
        (_("Important dates"), {"fields": ("last_login", "date_joined")}),
    )


@admin.register(Group)
class GroupAdmin(BaseGroupAdmin, ModelAdmin):
    pass


# django-otp-webauthn は admin に登録しないので、unfold の見た目でここに登録する。
# 一覧の上に「パスキーを登録」ボタンを足している（templates/admin/django_otp_webauthn/）。
@admin.register(WebAuthnCredential)
class WebAuthnCredentialAdmin(BaseWebAuthnCredentialAdmin, ModelAdmin):
    # 持ち主を付け替えると、そのパスキーで他人としてログインできてしまう。
    readonly_fields = [*BaseWebAuthnCredentialAdmin.readonly_fields, "user"]
