from django.apps import AppConfig


class StreamerConfig(AppConfig):
    name = "streamer"

    def ready(self) -> None:
        # シグナルの受け手を登録する。
        from . import signals  # noqa: F401, PLC0415 - apps の準備ができてから読む
