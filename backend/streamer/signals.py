"""管理画面のアカウントまわりの監査ログ（シグナルの受け手）。``apps.py`` の ``ready`` で読む。

パスキーの登録は django-otp-webauthn の API（``/admin/passkey/``）で行われ、管理画面の
履歴（LogEntry）に残らない。管理画面へ入れる鍵が増えた・減ったことは後から追えるようにする。
ログイン成否は django-axes、パスキーの検証失敗は django-otp-webauthn が自分でログに出す。
"""

import logging

from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django_otp_webauthn.utils import get_credential_model

logger = logging.getLogger(__name__)

WebAuthnCredential = get_credential_model()


def _passkey_fields(event: str, credential) -> dict:
    return {
        "event": event,
        "credential_id": credential.pk,
        "admin_user_id": credential.user_id,
    }


@receiver(post_save, sender=WebAuthnCredential)
def log_passkey_registered(sender, instance, created, **kwargs) -> None:
    # 認証のたびに sign_count などで保存されるので、作られたときだけ記録する。
    if not created:
        return
    logger.info(
        "passkey registered for %s",
        instance.user.get_username(),
        extra=_passkey_fields("passkey_registered", instance),
    )


@receiver(post_delete, sender=WebAuthnCredential)
def log_passkey_removed(sender, instance, **kwargs) -> None:
    # ユーザーごと消したとき（カスケード）は user が先に消えていることがあるので id だけ使う。
    logger.info(
        "passkey removed for user %s",
        instance.user_id,
        extra=_passkey_fields("passkey_removed", instance),
    )
