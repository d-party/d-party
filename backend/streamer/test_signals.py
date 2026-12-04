"""パスキーの登録・削除の監査ログ（``signals.py``）のテスト。"""

import logging

import pytest
from django.contrib.auth.models import User
from django_otp_webauthn.models import WebAuthnCredential

pytestmark = pytest.mark.django_db

LOGGER = "streamer.signals"


@pytest.fixture(autouse=True)
def capture_info(caplog):
    caplog.set_level(logging.INFO, logger=LOGGER)


def _events(caplog, event: str) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == LOGGER and getattr(r, "event", None) == event
    ]


def _credential(user: User) -> WebAuthnCredential:
    return WebAuthnCredential.objects.create(
        user=user, name="laptop", credential_id=b"id", public_key=b"key"
    )


def test_registering_a_passkey_is_logged(caplog):
    root = User.objects.create_superuser(username="root")

    credential = _credential(root)

    (record,) = _events(caplog, "passkey_registered")
    assert record.levelno == logging.INFO
    assert (record.credential_id, record.admin_user_id) == (credential.pk, root.pk)
    assert record.getMessage() == "passkey registered for root"
    # 名前（スタッフが付けたラベル）は載せない。
    assert "laptop" not in caplog.text


def test_using_a_passkey_is_not_logged_as_a_registration(caplog):
    credential = _credential(User.objects.create_superuser(username="root"))
    caplog.clear()

    credential.sign_count = 1
    credential.save()

    assert _events(caplog, "passkey_registered") == []


def test_removing_a_passkey_is_logged(caplog):
    root = User.objects.create_superuser(username="root")
    credential = _credential(root)
    pk = credential.pk

    credential.delete()

    (record,) = _events(caplog, "passkey_removed")
    assert (record.credential_id, record.admin_user_id) == (pk, root.pk)


def test_removing_the_user_logs_the_removal_of_its_passkeys(caplog):
    root = User.objects.create_superuser(username="root")
    _credential(root)
    user_id = root.pk

    root.delete()

    (record,) = _events(caplog, "passkey_removed")
    assert record.admin_user_id == user_id
