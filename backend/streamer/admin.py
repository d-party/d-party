import logging

from django.contrib import admin
from django.contrib.auth.admin import GroupAdmin as BaseGroupAdmin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin
from django.contrib.auth.models import Group, User
from django.utils.translation import gettext_lazy as _
from django_otp_webauthn.admin import (
    WebAuthnCredentialAdmin as BaseWebAuthnCredentialAdmin,
)
from django_otp_webauthn.models import WebAuthnCredential
from unfold.admin import ModelAdmin
from unfold.forms import AdminPasswordChangeForm, UserChangeForm, UserCreationForm

from . import presence
from .models import (
    AnimeReaction,
    AnimeRoom,
    DmmReaction,
    DmmRoom,
    DmmSetting,
    Setting,
)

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


class LogicalDeletionModelAdmin(ModelAdmin):
    """Admin base for models using logical deletion (django-unfold themed)."""

    actions = [logically_delete, revive]
    readonly_fields = ("deleted_at",)
    ordering = ("-created_at",)

    def get_queryset(self, request):
        # Show every row (including logically deleted) in the admin.
        return self.model.objects.get_queryset()


class RoomModelAdmin(LogicalDeletionModelAdmin):
    """ルーム一覧の共通 Admin。dアニメ（``AnimeRoom``）と DMM（``DmmRoom``）で共用する。

    在室人数はルームのカラムではなく、在室情報（Redis。``presence.py``）から引く。
    """

    list_display = (
        "room_id",
        "title",
        "part_id",
        "num_people",
        "created_at",
        "deleted_at",
    )

    @admin.display(description=_("in room"))
    def num_people(self, obj):
        """現在の在室人数。終了したルームは 0。"""
        return presence.count_members(obj.room_id)


@admin.register(AnimeRoom)
class AnimeRoomAdmin(RoomModelAdmin):
    pass


class ReactionModelAdmin(LogicalDeletionModelAdmin):
    """リアクション一覧の共通 Admin（``AnimeReaction`` / ``DmmReaction``）。"""

    list_display = ("reaction_id", "reaction_type", "created_at", "deleted_at")


class SettingModelAdmin(ModelAdmin):
    """ルーム設定一覧の共通 Admin（``Setting`` / ``DmmSetting``）。"""

    list_display = (
        "room",
        "one_way",
        "owner_leave_delete",
        "disable_reaction",
        "updated_at",
    )
    ordering = ("-created_at",)


@admin.register(AnimeReaction)
class AnimeReactionAdmin(ReactionModelAdmin):
    pass


@admin.register(Setting)
class SettingAdmin(SettingModelAdmin):
    pass


# ---------------------------------------------------------------------------
# DMM TV
# ---------------------------------------------------------------------------


@admin.register(DmmRoom)
class DmmRoomAdmin(RoomModelAdmin):
    pass


@admin.register(DmmReaction)
class DmmReactionAdmin(ReactionModelAdmin):
    pass


@admin.register(DmmSetting)
class DmmSettingAdmin(SettingModelAdmin):
    pass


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
