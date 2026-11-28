"""ログの形。``settings.LOGGING`` と ``gunicorn.conf.py`` の両方がここから組み立てる。

本番（``DEBUG=0``）は 1 行 1 JSON を stdout に書く。``kubectl logs`` / ``docker compose logs``
でそのまま読め、あとで収集基盤（Loki · OTLP など）に載せるときも形を変えずに済む。
dev（``DEBUG=1``）は人が読むテキスト。

出し先は stdout の 1 本にまとめる。HTTP のアクセスログは nginx が持つので、ここでは出さない。
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Any

from django.core.exceptions import ImproperlyConfigured

# LogRecord が標準で持つ属性。``extra=`` で渡された値だけを拾うための除外集合。
# ``message`` / ``asctime`` は Formatter が後から足す。``color_message`` は uvicorn が
# 端末向けに付ける ANSI 付きの重複（内容は ``message`` と同じ）。
_STANDARD_ATTRS = frozenset(vars(logging.makeLogRecord({}))) | {
    "message",
    "asctime",
    "color_message",
}


class JsonFormatter(logging.Formatter):
    """1 レコードを 1 行の JSON にする。

    固定のキーは ``time``（UTC · ISO 8601）· ``level`` · ``logger`` · ``message`` · ``pid``。
    例外は ``exception``、``stack_info=True`` は ``stack``。``extra={...}`` で渡した値は
    トップレベルのキーになる（固定のキーと同名なら固定の方が勝つ）。JSON にできない値は
    ``str()`` で落とす。
    """

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, tz=UTC).isoformat(
                timespec="milliseconds"
            ),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "pid": record.process,
        }
        for key, value in record.__dict__.items():
            if key in _STANDARD_ATTRS or key.startswith("_") or key in entry:
                continue
            entry[key] = value
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        if record.stack_info:
            entry["stack"] = self.formatStack(record.stack_info)
        return json.dumps(entry, ensure_ascii=False, default=str)


def build_logging_config(*, debug: bool, level: str) -> dict[str, Any]:
    """``logging.config.dictConfig`` に渡す設定。

    root に 1 本のハンドラを付けて全部をそこへ流す。Django の既定（``django`` ロガーは
    DEBUG のときだけ console、本番は ADMINS へメール）は使わない。``django.server``
    （runserver の 1 行アクセスログ）は Django の既定のまま。
    """
    level = level.upper()
    if level not in logging.getLevelNamesMapping():
        raise ImproperlyConfigured(
            f"LOG_LEVEL must be a logging level name, not {level!r}"
        )
    return {
        "version": 1,
        "disable_existing_loggers": False,
        "formatters": {
            "json": {"()": "d_party.logs.JsonFormatter"},
            "text": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"},
        },
        "handlers": {
            "console": {
                "class": "logging.StreamHandler",
                "stream": "ext://sys.stdout",
                "formatter": "text" if debug else "json",
            },
        },
        "root": {"handlers": ["console"], "level": level},
        "loggers": {
            # 自前のハンドラを外して root へ流す。閾値も root に従わせる。
            "django": {"handlers": [], "level": "NOTSET", "propagate": True},
        },
    }


def gunicorn_logging_config() -> dict[str, Any]:
    """gunicorn の ``logconfig_dict``。master / worker の起動・停止のログも同じ JSON にする。

    gunicorn は自分の既定とこの dict をトップレベルのキー単位で差し替えてから
    ``dictConfig`` する。``gunicorn.access`` はここで触らない（既定ではハンドラが無く、
    uvicorn のアクセスログもそこへ流れるので、触ると HTTP の 1 行が全部出る）。
    worker の中では Django が ``settings.LOGGING`` で root を組み直すが、``gunicorn.error``
    のハンドラはそのまま残る。gunicorn は本番（``DEBUG=0``）でしか使わないので常に JSON。
    """
    config = build_logging_config(debug=False, level="INFO")
    config["loggers"] = {
        "gunicorn.error": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
    }
    return config
