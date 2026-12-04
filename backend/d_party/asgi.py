"""ASGI entrypoint: HTTP goes to Django, WebSocket to the Channels party consumer."""

import logging
import os

from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "d_party.settings")

django_asgi_app = get_asgi_application()

from channels.routing import ProtocolTypeRouter, URLRouter
from channels.security.websocket import OriginValidator
from django.conf import settings

import streamer.routing

logger = logging.getLogger(__name__)

# ログに載せる Origin の長さの上限（ヘッダーはクライアントが決める）。
MAX_LOGGED_ORIGIN_LENGTH = 200


class LoggingOriginValidator(OriginValidator):
    """拒否した Origin を WARNING で記録する ``OriginValidator``。

    拒否は 403 で閉じるだけで、サーバには何も残らない。配信サービスがドメインを変えると
    拡張機能が黙ってつながらなくなるので、どの Origin を弾いたかを残す。
    """

    def valid_origin(self, parsed_origin):
        valid = super().valid_origin(parsed_origin)
        if not valid:
            origin = None
            if parsed_origin is not None:
                origin = parsed_origin.geturl()[:MAX_LOGGED_ORIGIN_LENGTH]
            logger.warning(
                "websocket origin rejected: %s",
                origin,
                extra={"event": "origin_rejected", "origin": origin},
            )
        return valid


# 拡張機能は動画配信サービス（dアニメストア・DMM TV）のページに注入した content script から、
# タイマー画面は公開サイトからつなぐ。content script の WebSocket の Origin は注入先のページになる。
# OriginValidator は scheme を省いた値をホスト名として照合し、既定ポートも同一視する。
allowed_origins = [
    settings.D_ANIME_STORE_DOMAIN,
    settings.DMM_TV_DOMAIN,
    settings.MY_DOMAIN,
    f"www.{settings.MY_DOMAIN}",
]
if settings.DEBUG:
    allowed_origins.append("*")


async def lifespan(scope, receive, send):
    """ワーカーの起動と停止（uvicorn の lifespan）。離席者の掃除を起動時から回す。"""
    from streamer import consumers  # noqa: PLC0415 - アプリの読み込み後に

    while True:
        message = await receive()
        if message["type"] == "lifespan.startup":
            consumers.ensure_sweeper()
            await send({"type": "lifespan.startup.complete"})
        else:  # lifespan.shutdown
            consumers.stop_sweeper()
            await send({"type": "lifespan.shutdown.complete"})
            return


application = ProtocolTypeRouter(
    {
        "lifespan": lifespan,
        "http": django_asgi_app,
        # 認証を使わないので AuthMiddlewareStack は挟まない。
        "websocket": LoggingOriginValidator(
            URLRouter(streamer.routing.websocket_urlpatterns), allowed_origins
        ),
    }
)
