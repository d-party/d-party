"""ルームのコード（共有 URL に載せる短い文字列）。

ルームの主キー（UUID）とは別に持つ。コードを知っていることが入室の権利なので、推測できない
ように OS の乱数（``secrets``）から作る。base62 の 11 文字で 62^11 ≒ 5.2 × 10^19 通り
（約 65 bit）。1000 億ルームを作っても、新しいコードが既存のものと重なる確率は 1 回あたり
約 2 × 10^-9 で、重なったら一意制約で落ちるので引き直す。
"""

import re
import secrets
import string

ROOM_CODE_ALPHABET = string.digits + string.ascii_uppercase + string.ascii_lowercase
ROOM_CODE_LENGTH = 11
_ROOM_CODE_PATTERN = re.compile(rf"[{ROOM_CODE_ALPHABET}]{{{ROOM_CODE_LENGTH}}}")


def new_room_code() -> str:
    """新しいコード。``secrets.choice`` は偏りなく選ぶ。"""
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LENGTH))


def is_room_code(value: object) -> bool:
    """``value`` がコードの形をしているか（そのルームがあるかは見ない）。"""
    return isinstance(value, str) and _ROOM_CODE_PATTERN.fullmatch(value) is not None
