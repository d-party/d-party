"""開発用のサーバー（``DEBUG=1`` のとき ``entrypoint.sh`` から起動する）。

本番の gunicorn の worker と同じ uvicorn で動かし、lifespan（離席者の掃除）と WebSocket の
1 メッセージの上限も本番に揃える。違うのは、ソースを保存したら読み直すことと、1 プロセスなこと。
"""

import uvicorn

from d_party.workers import WS_MAX_SIZE


def main() -> None:
    uvicorn.run(
        "d_party.asgi:application",
        # コンテナの中で動かし、ポートは compose が loopback にだけ公開する。
        host="0.0.0.0",  # noqa: S104
        port=8000,
        reload=True,
        lifespan="on",
        ws_max_size=WS_MAX_SIZE,
        # HTTP のアクセスログは nginx が持つ（本番の gunicorn も出さない）。
        access_log=False,
    )


if __name__ == "__main__":
    main()
