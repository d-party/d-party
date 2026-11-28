import multiprocessing

# gunicorn は設定ファイルを読む前に cwd（backend/）を sys.path に足すので、ここから import できる。
from d_party.logs import gunicorn_logging_config

wsgi_app = "d_party.asgi:application"

bind = "0.0.0.0:8000"

# Helm では GUNICORN_CMD_ARGS の --workers で上書きする（values.django.gunicornWorkers）。
workers = multiprocessing.cpu_count() * 1 + 1

# uvicorn の WebSocket の上限を足した UvicornWorker（d_party/workers.py）。
worker_class = "d_party.workers.PartyUvicornWorker"

# 制御ソケットは $HOME に作ろうとするが、ホームの無い非 root ユーザーでは失敗するので切る。
control_socket_disable = True

# gunicorn 自身のログも django と同じ 1 行 JSON にする（d_party/logs.py）。これを置くと
# --log-level は効かない（gunicorn.error は INFO 固定）。アプリ側の閾値は env の LOG_LEVEL。
logconfig_dict = gunicorn_logging_config()
