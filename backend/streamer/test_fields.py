"""``EncryptedCharField``（以前のマイグレーションが参照するフィールド）のテスト。"""

from .fields import EncryptedCharField


def test_round_trip():
    field = EncryptedCharField(max_length=20)
    ciphertext = field.get_prep_value("たんじろう")

    assert ciphertext != "たんじろう"
    assert field.from_db_value(ciphertext, None, None) == "たんじろう"


def test_same_plaintext_encrypts_to_different_tokens():
    """暗号文から同名のユーザーを突き合わせられない（Fernet は IV を毎回変える）。"""
    field = EncryptedCharField(max_length=20)

    assert field.get_prep_value("user") != field.get_prep_value("user")


def test_none_passes_through():
    field = EncryptedCharField(max_length=20, null=True)

    assert field.get_prep_value(None) is None
    assert field.from_db_value(None, None, None) is None


def test_column_is_text():
    """暗号文は max_length より長いので、列は varchar(20) ではなく text にする。"""
    assert EncryptedCharField(max_length=20).get_internal_type() == "TextField"
