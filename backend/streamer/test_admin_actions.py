"""論理削除の管理画面アクション（``logically_delete`` / ``revive``）の権限と監査ログのテスト。

どちらも ``deleted_at`` を書き換える書き込みなので、閲覧権限だけの staff には
出さない。変更権限か削除権限のどちらかを持っていれば、両方とも使える。
"""

import logging

import pytest
from django.contrib import admin
from django.contrib.auth.models import Permission, User
from django.test import RequestFactory
from django.urls import reverse

from .factories import AnimeRoomFactory
from .models import AnimeReaction, AnimeRoom, AnimeUser

MODELS = [AnimeRoom, AnimeUser, AnimeReaction]
LOGICAL_ACTIONS = {"logically_delete", "revive"}


def _staff_with(model, *actions):
    user = User.objects.create_user(username="staff", is_staff=True)
    codenames = [f"{action}_{model._meta.model_name}" for action in actions]
    user.user_permissions.set(
        Permission.objects.filter(
            content_type__app_label=model._meta.app_label,
            codename__in=codenames,
        )
    )
    # 権限のキャッシュを捨てるため取り直す。
    return User.objects.get(pk=user.pk)


def _actions_for(model, user):
    request = RequestFactory().get("/")
    request.user = user
    return set(admin.site._registry[model].get_actions(request))


@pytest.mark.django_db
@pytest.mark.parametrize("model", MODELS)
def test_view_only_staff_gets_no_logical_deletion_actions(model):
    user = _staff_with(model, "view")
    request = RequestFactory().get("/")
    request.user = user

    # 一覧は開ける（＝アクションのフォームが出る画面に届く）が、アクションは出ない。
    assert admin.site._registry[model].has_view_permission(request)
    assert _actions_for(model, user).isdisjoint(LOGICAL_ACTIONS)


@pytest.mark.django_db
@pytest.mark.parametrize("model", MODELS)
def test_view_and_change_staff_gets_both_actions(model):
    user = _staff_with(model, "view", "change")

    assert _actions_for(model, user) >= LOGICAL_ACTIONS


@pytest.mark.django_db
@pytest.mark.parametrize("model", MODELS)
def test_view_and_delete_staff_gets_both_actions(model):
    user = _staff_with(model, "view", "delete")

    assert _actions_for(model, user) >= LOGICAL_ACTIONS


@pytest.mark.django_db
@pytest.mark.parametrize("model", MODELS)
def test_superuser_gets_both_actions(model):
    user = User.objects.create_superuser(username="root")

    assert _actions_for(model, user) >= LOGICAL_ACTIONS


# --- 監査ログ（独自アクションは管理画面の履歴に残らないので、ログに残す） -----------------


def _audit_events(caplog, event: str) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == "streamer.admin" and getattr(r, "event", None) == event
    ]


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("action", "event"),
    [("logically_delete", "admin_logically_deleted"), ("revive", "admin_revived")],
)
def test_logical_deletion_actions_are_logged_with_who_and_what(
    client, caplog, action, event
):
    caplog.set_level(logging.INFO, logger="streamer.admin")
    root = User.objects.create_superuser(username="root")
    client.force_login(root)
    rooms = [AnimeRoomFactory(), AnimeRoomFactory()]
    AnimeRoomFactory()  # 選んでいない行は載らない。

    response = client.post(
        reverse("admin:streamer_animeroom_changelist"),
        {"action": action, "_selected_action": [str(r.pk) for r in rooms]},
    )

    assert response.status_code == 302
    (record,) = _audit_events(caplog, event)
    assert record.levelno == logging.INFO
    assert record.model == "streamer.AnimeRoom"
    assert record.count == 2
    assert sorted(record.pks) == sorted(str(r.pk) for r in rooms)
    assert record.admin_user_id == root.pk
    assert "root" in record.getMessage()


@pytest.mark.django_db
def test_the_logged_pks_are_capped(monkeypatch, caplog):
    from . import admin as streamer_admin

    caplog.set_level(logging.INFO, logger="streamer.admin")
    monkeypatch.setattr(streamer_admin, "MAX_LOGGED_PKS", 2)
    AnimeRoomFactory.create_batch(3)
    request = RequestFactory().post("/")
    request.user = User.objects.create_superuser(username="root")

    streamer_admin.logically_delete(None, request, AnimeRoom.objects.all())

    (record,) = _audit_events(caplog, "admin_logically_deleted")
    assert (record.count, len(record.pks)) == (3, 2)
    assert AnimeRoom.objects.alive().count() == 0
