"""開発用のサーバー（``d_party/devserver.py``）のテスト。"""

import runpy

import pytest
import uvicorn

from d_party.workers import WS_MAX_SIZE


@pytest.fixture
def uvicorn_calls(monkeypatch):
    calls = []
    monkeypatch.setattr(
        uvicorn, "run", lambda *args, **kwargs: calls.append((args, kwargs))
    )
    return calls


def test_dev_server_matches_production_limits(uvicorn_calls):
    # entrypoint.sh と同じ ``python -m d_party.devserver``。
    runpy.run_module("d_party.devserver", run_name="__main__")

    [(args, kwargs)] = uvicorn_calls
    assert args == ("d_party.asgi:application",)
    # 本番（gunicorn の PartyUvicornWorker）と同じ上限と lifespan。
    assert kwargs["ws_max_size"] == WS_MAX_SIZE
    assert kwargs["lifespan"] == "on"
    assert kwargs["reload"] is True
    assert kwargs["access_log"] is False
    assert kwargs["port"] == 8000


def test_importing_does_not_start_the_server(uvicorn_calls):
    runpy.run_module("d_party.devserver")

    assert uvicorn_calls == []
