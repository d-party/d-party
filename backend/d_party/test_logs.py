"""ログの形（d_party/logs.py）。"""

import json
import logging
import os
import subprocess
import sys
import uuid
from datetime import datetime
from pathlib import Path

import pytest
from django.core.exceptions import ImproperlyConfigured

from d_party.logs import (
    JsonFormatter,
    build_logging_config,
    gunicorn_logging_config,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _record(
    msg: str = "hello %s",
    args: tuple = ("world",),
    *,
    level: int = logging.INFO,
    exc_info=None,
    **extra,
) -> logging.LogRecord:
    record = logging.LogRecord(
        "streamer.consumers", level, __file__, 1, msg, args, exc_info
    )
    # ``logger.info(..., extra={...})`` と同じく属性として乗る。
    for key, value in extra.items():
        setattr(record, key, value)
    return record


def _format(record: logging.LogRecord) -> dict:
    line = JsonFormatter().format(record)
    assert "\n" not in line
    return json.loads(line)


def test_fixed_keys_come_first_and_the_message_is_interpolated():
    entry = _format(_record())
    assert list(entry)[:5] == ["time", "level", "logger", "message", "pid"]
    assert entry["level"] == "INFO"
    assert entry["logger"] == "streamer.consumers"
    assert entry["message"] == "hello world"
    assert entry["pid"] == os.getpid()


def test_time_is_utc_iso8601_with_milliseconds():
    record = _record()
    record.created = 1_700_000_000.123456
    assert _format(record)["time"] == "2023-11-14T22:13:20.123+00:00"
    assert (
        datetime.fromisoformat(_format(record)["time"]).utcoffset().total_seconds() == 0
    )


def test_extra_values_become_top_level_keys():
    entry = _format(_record(room_id="abc", count=3))
    assert entry["room_id"] == "abc"
    assert entry["count"] == 3


def test_extra_cannot_override_the_fixed_keys():
    record = _record(logger="spoofed", pid=0)
    record.level = "spoofed"  # ``extra={"level": ...}`` と同じ
    entry = _format(record)
    assert entry["level"] == "INFO"
    assert entry["logger"] == "streamer.consumers"
    assert entry["pid"] == os.getpid()


def test_standard_record_attributes_are_not_duplicated():
    entry = _format(_record())
    for attr in ("msg", "args", "levelno", "pathname", "created", "thread", "taskName"):
        assert attr not in entry


def test_uvicorn_color_message_is_dropped():
    entry = _format(_record(color_message="Started \x1b[36m%s\x1b[0m"))
    assert "color_message" not in entry


def test_values_that_are_not_json_fall_back_to_str():
    value = uuid.uuid4()
    assert _format(_record(room_id=value))["room_id"] == str(value)


def test_non_ascii_is_kept_as_is():
    line = JsonFormatter().format(_record("部屋 %s を閉じた", ("ほげ",)))
    assert "部屋 ほげ を閉じた" in line
    assert "\\u" not in line


def test_exception_and_stack_are_included():
    try:
        int("boom")
    except ValueError:
        record = _record("failed", (), level=logging.ERROR, exc_info=sys.exc_info())
    record.stack_info = "Stack (most recent call last):\n  ..."
    entry = _format(record)
    assert "ValueError: invalid literal" in entry["exception"]
    assert entry["exception"].startswith("Traceback")
    assert entry["stack"].startswith("Stack")


def test_no_exception_means_no_exception_key():
    assert "exception" not in _format(_record())


@pytest.mark.parametrize(("debug", "formatter"), [(True, "text"), (False, "json")])
def test_debug_selects_text_and_production_selects_json(debug, formatter):
    config = build_logging_config(debug=debug, level="INFO")
    assert config["handlers"]["console"]["formatter"] == formatter
    assert config["handlers"]["console"]["stream"] == "ext://sys.stdout"
    assert config["root"] == {"handlers": ["console"], "level": "INFO"}
    assert config["disable_existing_loggers"] is False


def test_the_level_is_normalised_to_upper_case():
    assert (
        build_logging_config(debug=False, level="warning")["root"]["level"] == "WARNING"
    )


def test_an_unknown_level_is_rejected_at_startup():
    with pytest.raises(ImproperlyConfigured, match="LOG_LEVEL"):
        build_logging_config(debug=False, level="VERBOSE")


def test_the_django_logger_is_routed_to_root_without_its_own_handlers():
    django = build_logging_config(debug=False, level="INFO")["loggers"]["django"]
    assert django == {"handlers": [], "level": "NOTSET", "propagate": True}


def test_gunicorn_config_is_json_and_leaves_the_access_log_alone():
    config = gunicorn_logging_config()
    assert config["handlers"]["console"]["formatter"] == "json"
    assert config["loggers"] == {
        "gunicorn.error": {"handlers": ["console"], "level": "INFO", "propagate": False}
    }
    assert "gunicorn.access" not in config["loggers"]


def test_the_production_config_applies_and_writes_one_json_line_per_record():
    """dictConfig は process 全体の状態を書き換えるので、別プロセスで本番の設定を当てる。"""
    script = """
import logging, logging.config
from d_party.logs import build_logging_config
logging.config.dictConfig(build_logging_config(debug=False, level="INFO"))
logging.getLogger("django.request").warning("Not Found: %s", "/x", extra={"status_code": 404})
logging.getLogger("streamer").debug("hidden")
try:
    1 / 0
except ZeroDivisionError:
    logging.getLogger("streamer").exception("boom")
"""
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", script],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stderr == ""
    lines = [json.loads(line) for line in result.stdout.splitlines()]
    assert [line["message"] for line in lines] == ["Not Found: /x", "boom"]
    assert lines[0]["logger"] == "django.request"
    assert lines[0]["status_code"] == 404
    assert "ZeroDivisionError" in lines[1]["exception"]


def test_the_debug_config_writes_plain_text():
    script = """
import logging, logging.config
from d_party.logs import build_logging_config
logging.config.dictConfig(build_logging_config(debug=True, level="INFO"))
logging.getLogger("streamer").info("hello")
"""
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", script],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.rstrip().endswith(" INFO streamer: hello")
    assert not result.stdout.startswith("{")
