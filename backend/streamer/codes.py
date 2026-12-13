"""ルームのコード（共有 URL に載せる短い文字列）。

ルームの主キー（UUID）とは別に持つ。コードを知っていることが入室の権利なので、推測できない
ように OS の乱数（``secrets``）から作る。base62 の 11 文字で 62^11 ≒ 5.2 × 10^19 通り
（約 65 bit）。1000 億ルームを作っても、新しいコードが既存のものと重なる確率は 1 回あたり
約 2 × 10^-9 で、重なったら一意制約で落ちるので引き直す。

常設ルーム（``models.FixedRoom``）のコードは 12 文字にする。共有 URL（``/room?code=``）は
同じ形なので、長さでどちらの表を引くかが決まり、2 つの表のコードが重なることもない。
"""

import re
import secrets
import string
lazy from collections.abc import Callable

from django.db import IntegrityError, transaction

ROOM_CODE_ALPHABET = string.digits + string.ascii_uppercase + string.ascii_lowercase
ROOM_CODE_LENGTH = 11
FIXED_ROOM_CODE_LENGTH = 12
_ROOM_CODE_PATTERN = re.compile(rf"[{ROOM_CODE_ALPHABET}]{{{ROOM_CODE_LENGTH}}}")
_FIXED_ROOM_CODE_PATTERN = re.compile(
    rf"[{ROOM_CODE_ALPHABET}]{{{FIXED_ROOM_CODE_LENGTH}}}"
)


def _new_code(length: int) -> str:
    """``secrets.choice`` は偏りなく選ぶ。"""
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(length))


def new_room_code() -> str:
    """新しいルームのコード。"""
    return _new_code(ROOM_CODE_LENGTH)


def new_fixed_room_code() -> str:
    """新しい常設ルームのコード。"""
    return _new_code(FIXED_ROOM_CODE_LENGTH)


def is_room_code(value: object) -> bool:
    """``value`` がルームのコードの形をしているか（そのルームがあるかは見ない）。"""
    return isinstance(value, str) and _ROOM_CODE_PATTERN.fullmatch(value) is not None


def is_fixed_room_code(value: object) -> bool:
    """``value`` が常設ルームのコードの形をしているか（その常設ルームがあるかは見ない）。"""
    return (
        isinstance(value, str) and _FIXED_ROOM_CODE_PATTERN.fullmatch(value) is not None
    )


# 行を作るのを試す回数。コードが既存のものと重なったら引き直す（重なる確率は上のとおり）。
CODE_ATTEMPTS = 3


def insert_with_unique_code[T](insert: Callable[[], T]) -> T:
    """``insert``（毎回新しいコードで行を作る）を、コードの一意制約に当たったらやり直す。

    最後の 1 回は失敗をそのまま上げる。
    """
    for _ in range(CODE_ATTEMPTS - 1):
        try:
            # 失敗しても、外側のトランザクション（テストなど）を壊さない。
            with transaction.atomic():
                return insert()
        except IntegrityError:
            continue
    return insert()
