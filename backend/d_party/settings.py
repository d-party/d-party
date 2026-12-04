"""Django settings for the d-party backend. All deployment values come from env vars."""

import os
import tomllib
from pathlib import Path

from django.templatetags.static import static
from django.urls import reverse_lazy
from django.utils.csp import CSP
from django.utils.translation import gettext_lazy as _

from d_party.logs import build_logging_config

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ["SECRET_KEY"]

DEBUG = os.environ["DEBUG"] == "1"

# デプロイしている版（``pyproject.toml`` の ``version``）。管理画面の環境バッジに出す。
# イメージはプロジェクトを install しない（``uv sync --no-install-project``）ので、
# importlib.metadata ではなくファイルから読む。版は Release ワークフローが書き換える。
with (BASE_DIR / "pyproject.toml").open("rb") as _pyproject:
    APP_VERSION: str = tomllib.load(_pyproject)["project"]["version"]

# 公開サイトのドメインと、拡張機能が動く動画配信サービス（dアニメストア・DMM TV）のドメイン。
MY_DOMAIN = os.environ["MY_DOMAIN"]
D_ANIME_STORE_DOMAIN = os.environ["D_ANIME_STORE_DOMAIN"]
DMM_TV_DOMAIN = os.environ.get("DMM_TV_DOMAIN", "tv.dmm.com")

# これより古い拡張機能にはロビーで更新を促す（``x.y.z``）。
CHROME_EXTENSION_REQUIRED_VERSION = os.environ.get("CHROME_EXTENSION_REQUIRED_VERSION")

# 統計 API のレスポンスをキャッシュする秒数。
STATS_CACHE_SECONDS = int(os.environ.get("STATS_CACHE_SECONDS", "300"))

# ログの閾値（logging のレベル名）。形は d_party/logs.py で決める。本番は 1 行 1 JSON を
# stdout へ、dev はテキスト。
LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO")
LOGGING = build_logging_config(debug=DEBUG, level=LOG_LEVEL)

ALLOWED_HOSTS = [MY_DOMAIN, f"www.{MY_DOMAIN}", "django"]
if DEBUG:
    # ``["*"]`` にしない。DEBUG=1 のまま本番に出ても Host ヘッダを偽装させないため。
    ALLOWED_HOSTS += ["localhost", "127.0.0.1", "[::1]", "testserver"]
# TLS は nginx / Cloudflare が終端し Django からは http に見えるので、https の Origin を
# 明示的に信頼する。``*.`` で全サブドメインを信頼しない（別のサービスを載せたサブドメイン
# から管理画面へ CSRF できてしまう）。
CSRF_TRUSTED_ORIGINS = [f"https://{MY_DOMAIN}", f"https://www.{MY_DOMAIN}"]

if not DEBUG:
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    # nginx がクライアントの値を上書きして付ける X-Forwarded-Proto を信頼する。
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")


INSTALLED_APPS = [
    "daphne",
    # django.contrib.admin より前に置く。
    "unfold",
    "unfold.contrib.filters",
    "unfold.contrib.forms",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "channels",
    "rest_framework",
    "drf_spectacular",
    "axes",
    "django_otp",
    "django_otp_webauthn",
    "streamer",
    "announcements",
    "api",
]
if DEBUG:
    # shell_plus などの開発用コマンド。本番では読み込まない。
    INSTALLED_APPS += ["django_extensions"]

# OpenAPI スキーマは `manage.py spectacular` でファイル（backend/openapi.json）に書き出す。
# スキーマを配信する URL は持たない。
REST_FRAMEWORK = {
    # REST API はすべて公開（認証・権限なし）。スキーマにも認証を載せない。
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    # JSON だけを返す。既定に入っている Browsable API（HTML の画面とフォーム）は出さない。
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    # 受け取るのも JSON だけ（フォームやファイルのアップロードは受けない）。
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "d-party backend API",
    # パス（/api/v1/）の版。リリースの版とは連動させない。
    "VERSION": "1.0.0",
    # 選択肢の型名（TypeScript の型名になる）。既定の ``LevelEnum`` では何の種別か分からない。
    "ENUM_NAME_OVERRIDES": {
        "AnnouncementLevelEnum": "announcements.models.AnnouncementLevel",
    },
}

AUTHENTICATION_BACKENDS = [
    "axes.backends.AxesBackend",
    "django.contrib.auth.backends.ModelBackend",
    # パスキーでのログイン。検証済みの credential から user を引くだけで、パスワードは見ない。
    "django_otp_webauthn.backends.WebAuthnBackend",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.csp.ContentSecurityPolicyMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    # AuthenticationMiddleware の後に置く（user.is_verified() を生やす）。
    "django_otp.middleware.OTPMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "axes.middleware.AxesMiddleware",
]

# Content-Security-Policy。Django が HTML を返すのは管理画面だけ。
# まず Report-Only で出す（ブロックはせず、違反はブラウザのコンソールに出る）。違反が
# 出ないことを本番で確かめたら、同じ内容を SECURE_CSP へ移して強制する。
SECURE_CSP_REPORT_ONLY = {
    "default-src": [CSP.SELF],
    # 'unsafe-eval' は Unfold の Alpine.js が式を評価するのに要る。インラインの <script> は
    # 許さず、テンプレートで {% csp_nonce_attr %} を付けたものだけを通す。
    "script-src": [CSP.SELF, CSP.UNSAFE_EVAL, CSP.NONCE],
    # Unfold / htmx / Alpine.js が <style> と style 属性を使う。
    "style-src": [CSP.SELF, CSP.UNSAFE_INLINE],
    "img-src": [CSP.SELF, "data:"],
    "font-src": [CSP.SELF],
    "connect-src": [CSP.SELF],
    "object-src": [CSP.NONE],
    "base-uri": [CSP.SELF],
    "form-action": [CSP.SELF],
    "frame-ancestors": [CSP.NONE],
}

ROOT_URLCONF = "d_party.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        # unfold の admin/index.html をダッシュボードで上書きする。
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                # テンプレートの {% csp_nonce_attr %} に nonce を渡す。
                "django.template.context_processors.csp",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

REDIS_HOST = os.environ.get("REDIS_HOST", "redis")
REDIS_PORT = int(os.environ.get("REDIS_PORT", "6379"))
CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_redis.pubsub.RedisPubSubChannelLayer",
        "CONFIG": {"hosts": [f"redis://{REDIS_HOST}:{REDIS_PORT}/0"]},
    }
}

# 在室情報（streamer/presence.py。参加者・ホスト・再生中の話）。DB 2 を使う。
# 消えてよい値ではないので、Redis に maxmemory を付けるなら noeviction のままにする。
PRESENCE_REDIS_URL = f"redis://{REDIS_HOST}:{REDIS_PORT}/2"

# 統計 API のキャッシュ。channel layer（DB 0）と分けて DB 1 を使う。
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": f"redis://{REDIS_HOST}:{REDIS_PORT}/1",
        "KEY_PREFIX": "dparty",
    }
}

DATABASES = {
    "default": {
        "ENGINE": os.environ["DATABASE_ENGINE"],
        "NAME": os.environ["POSTGRES_DB"],
        "USER": os.environ["DATABASE_USER"],
        "PASSWORD": os.environ["POSTGRES_PASSWORD"],
        "HOST": os.environ["DATABASE_HOST"],
        "PORT": os.environ["DATABASE_PORT"],
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": f"django.contrib.auth.password_validation.{validator}"}
    for validator in (
        "UserAttributeSimilarityValidator",
        "MinimumLengthValidator",
        "CommonPasswordValidator",
        "NumericPasswordValidator",
    )
]

LANGUAGE_CODE = os.environ["LANGUAGE_CODE"]

TIME_ZONE = os.environ["TIME_ZONE"]

USE_I18N = True

USE_TZ = True

UNFOLD = {
    "SITE_TITLE": "d-party",
    "SITE_HEADER": "d-party",
    "SITE_SUBHEADER": _("同時視聴 管理コンソール"),
    "SITE_SYMBOL": "smart_display",
    "SITE_LOGO": {
        "light": lambda request: static("branding/dp-mini.png"),
        "dark": lambda request: static("branding/dp-mini.png"),
    },
    # 公開サイト（frontend/public/favicon/）と同じ画像を置いている
    "SITE_FAVICONS": [
        {
            "rel": "icon",
            "sizes": "32x32",
            "type": "image/png",
            "href": lambda request: static("branding/favicon-32x32.png"),
        },
        {
            "rel": "icon",
            "sizes": "16x16",
            "type": "image/png",
            "href": lambda request: static("branding/favicon-16x16.png"),
        },
        {
            "rel": "apple-touch-icon",
            "sizes": "180x180",
            "type": "image/png",
            "href": lambda request: static("branding/apple-touch-icon.png"),
        },
    ],
    "SHOW_HISTORY": True,
    "SHOW_VIEW_ON_SITE": True,
    "SHOW_BACK_BUTTON": False,
    "ENVIRONMENT": "d_party.dashboard.environment_callback",
    "DASHBOARD_CALLBACK": "d_party.dashboard.dashboard_callback",
    "COLORS": {
        "primary": {
            "50": "oklch(97.7% .014 308.299)",
            "100": "oklch(94.6% .033 307.174)",
            "200": "oklch(90.2% .063 306.703)",
            "300": "oklch(82.7% .119 306.383)",
            "400": "oklch(71.4% .203 305.504)",
            "500": "oklch(62.7% .265 303.9)",
            "600": "oklch(55.8% .288 302.321)",
            "700": "oklch(49.6% .265 301.924)",
            "800": "oklch(43.8% .218 303.724)",
            "900": "oklch(38.1% .176 304.987)",
            "950": "oklch(29.1% .149 302.717)",
        },
    },
    "SIDEBAR": {
        "show_search": True,
        "show_all_applications": True,
        "navigation": [
            {
                "title": _("ナビゲーション"),
                "separator": True,
                "items": [
                    {
                        "title": _("ダッシュボード"),
                        "icon": "dashboard",
                        "link": reverse_lazy("admin:index"),
                    },
                ],
            },
            {
                "title": _("同時視聴（dアニメストア）"),
                "separator": True,
                "collapsible": True,
                "items": [
                    {
                        "title": _("ルーム"),
                        "icon": "meeting_room",
                        "link": reverse_lazy("admin:streamer_animeroom_changelist"),
                    },
                    {
                        "title": _("リアクション"),
                        "icon": "favorite",
                        "link": reverse_lazy("admin:streamer_animereaction_changelist"),
                    },
                    {
                        "title": _("ルーム詳細設定"),
                        "icon": "tune",
                        "link": reverse_lazy("admin:streamer_setting_changelist"),
                    },
                ],
            },
            {
                "title": _("同時視聴（DMM TV）"),
                "separator": True,
                "collapsible": True,
                "items": [
                    {
                        "title": _("ルーム"),
                        "icon": "meeting_room",
                        "link": reverse_lazy("admin:streamer_dmmroom_changelist"),
                    },
                    {
                        "title": _("リアクション"),
                        "icon": "favorite",
                        "link": reverse_lazy("admin:streamer_dmmreaction_changelist"),
                    },
                    {
                        "title": _("ルーム詳細設定"),
                        "icon": "tune",
                        "link": reverse_lazy("admin:streamer_dmmsetting_changelist"),
                    },
                ],
            },
            {
                "title": _("お知らせ"),
                "separator": True,
                "collapsible": True,
                "items": [
                    {
                        "title": _("アナウンス"),
                        "icon": "campaign",
                        "link": reverse_lazy(
                            "admin:announcements_announcement_changelist"
                        ),
                    },
                ],
            },
            {
                "title": _("アカウント"),
                "separator": True,
                "collapsible": True,
                "items": [
                    {
                        "title": _("ユーザー（認証）"),
                        "icon": "person",
                        "link": reverse_lazy("admin:auth_user_changelist"),
                    },
                    {
                        "title": _("パスキー"),
                        "icon": "passkey",
                        "link": reverse_lazy(
                            "admin:django_otp_webauthn_webauthncredential_changelist"
                        ),
                    },
                    {
                        "title": _("グループ"),
                        "icon": "shield_person",
                        "link": reverse_lazy("admin:auth_group_changelist"),
                    },
                ],
            },
            {
                "title": _("外部リンク"),
                "separator": True,
                "collapsible": True,
                "items": [
                    {
                        "title": _("統計チャート"),
                        "icon": "bar_chart",
                        "link": "/stats",
                    },
                ],
            },
        ],
    },
}


STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "static"
# 公開ページは frontend が持つので、static は管理画面の素材だけ。
STATICFILES_DIRS = [BASE_DIR / "assets"]

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

ASGI_APPLICATION = "d_party.asgi.application"

# 管理画面のログイン試行制限（django-axes）。
AXES_FAILURE_LIMIT = 10
AXES_COOLOFF_TIME = 6
# ユーザー名と IP の組でロックする。ユーザー名だけだと、誰でもスタッフの名前で 10 回
# 間違えるだけで、そのスタッフを AXES_COOLOFF_TIME 時間締め出せる。
AXES_LOCKOUT_PARAMETERS = [["username", "ip_address"]]
# IP は Cloudflare の CF-Connecting-IP から取る（d_party/client_ip.py）。
AXES_CLIENT_IP_CALLABLE = "d_party.client_ip.client_ip"
AXES_RESET_ON_SUCCESS = True

if DEBUG:
    AXES_ENABLED = False

# パスキー（WebAuthn）。管理画面のログインにだけ使う。
# RP ID を変えると登録済みのパスキーはすべて使えなくなる（移行はできない）。
OTP_WEBAUTHN_RP_ID = os.environ["MY_DOMAIN"]
OTP_WEBAUTHN_RP_NAME = "d-party"
OTP_WEBAUTHN_ALLOWED_ORIGINS = [
    "https://" + os.environ["MY_DOMAIN"],
    "https://www." + os.environ["MY_DOMAIN"],
]
if DEBUG:
    # nginx 経由と runserver 直の両方から管理画面に入る。
    OTP_WEBAUTHN_ALLOWED_ORIGINS += ["http://localhost", "http://localhost:8000"]
# パスキーでログインした後の行き先（?next= が無いとき）。
LOGIN_REDIRECT_URL = "admin:index"
