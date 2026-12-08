from importlib import import_module

from django.db import migrations
from django.db.migrations.loader import MigrationLoader

UNIFIED = ("streamer", "0011_unified_room_tables")

# 参照される側（ルーム）を先に並べる。戻すときはこの順に作る。
MODELS = (
    "AnimeRoom",
    "DmmRoom",
    "Setting",
    "DmmSetting",
    "AnimeRoomHistory",
    "DmmRoomHistory",
    "ReactionStat",
    "DmmReactionStat",
    "EntryStat",
    "DmmEntryStat",
)


def _models(connection):
    """0011 の時点のモデル（サービスごとのテーブルがまだある）。"""
    apps = MigrationLoader(connection).project_state(UNIFIED).apps
    return [apps.get_model("streamer", name) for name in MODELS]


def _unified():
    """0011 の SQL（関数 · トリガー）。モジュール名が数字で始まるので import 文では読めない。"""
    return import_module(f"streamer.migrations.{UNIFIED[1]}")


def drop(apps, schema_editor):
    tables = ", ".join(
        schema_editor.quote_name(model._meta.db_table)
        for model in _models(schema_editor.connection)
    )
    # トリガーはテーブルと一緒に消える。CASCADE は履歴 · 設定からルームへの外部キーのため。
    schema_editor.execute(f"DROP TABLE IF EXISTS {tables} CASCADE")
    schema_editor.execute(_unified().DROP_FUNCTIONS, params=None)


def restore(apps, schema_editor):
    """テーブル · 関数 · トリガーを作り直す。行は戻らない（空のテーブルになる）。"""
    unified = _unified()
    for model in _models(schema_editor.connection):
        schema_editor.create_model(model)
    schema_editor.execute(unified.FUNCTIONS, params=None)
    schema_editor.execute(unified.TRIGGERS, params=None)


class Migration(migrations.Migration):
    """サービスごとのテーブルと、共通のテーブルへ写すトリガー · 関数を DB から消す。

    モデルは 0012 で消してあり、アプリはもう読み書きしていない。**これを当てると、0012 より前の
    リリース（サービスごとのテーブルを読み書きする版）へは戻せない。** 逆向きの migrate は空の
    テーブルを作り直すだけで、行は戻らない（開発 · テストで前の migration へ戻るためのもの）。
    """

    dependencies = [
        ("streamer", "0012_stop_using_per_service_tables"),
    ]

    operations = [
        migrations.RunPython(drop, restore),
    ]
