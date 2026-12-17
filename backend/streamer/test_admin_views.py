"""管理画面の一覧とアクションを、実際に描画・実行して確かめるテスト。"""

import datetime

import pytest
from django.contrib.auth.models import User
from django.urls import reverse
from django.utils import timezone

from . import closing, fixed_rooms, presence, repository
from .factories import AnimeRoomFactory, DmmRoomFactory, enter, leave_room
from .fixed_rooms import Episode
from .models import ANIME_STORE, FixedRoom, FixedRoomHistory, Room, RoomEntryStat

pytestmark = pytest.mark.django_db


@pytest.fixture
def admin_client(client):
    client.force_login(User.objects.create_superuser(username="root"))
    return client


@pytest.mark.parametrize(
    "url_name",
    [
        "admin:streamer_room_changelist",
        "admin:auth_user_changelist",
        "admin:auth_group_changelist",
    ],
)
def test_changelist_renders(admin_client, url_name):
    room = AnimeRoomFactory()
    enter(room, is_host=True)
    dmm_room = DmmRoomFactory(
        part_id="4wkcznqei1bwdh0axu7zyojaa/5kx6qgf15fhe80w4ndxppnyb7"
    )
    enter(dmm_room, is_host=True)

    response = admin_client.get(reverse(url_name))

    assert response.status_code == 200


def _owner() -> str:
    owner = fixed_rooms.hash_owner_key("k" * 43)
    assert owner is not None
    return owner


def _watching(name: str) -> tuple[FixedRoom, Room]:
    """集まりが続いている（1 人が見ている）常設ルーム。"""
    fixed = fixed_rooms.create(_owner(), name, "FaMoon")
    _, room, _ = fixed_rooms.load(
        fixed.code, "", Episode(ANIME_STORE, {"part_id": "1"}, "第1話")
    )
    enter(room, is_host=True)
    return fixed, room


@pytest.fixture
def notified(monkeypatch):
    """``room_deleted`` を配ったルームとサービス。"""
    sent: list = []
    monkeypatch.setattr(
        closing,
        "notify_room_deleted",
        lambda room_id, *, service: sent.append((room_id, service)),
    )
    return sent


def test_fixed_room_changelist_shows_who_is_in_the_session(admin_client):
    _, room = _watching("金曜アニメ会")
    enter(room)
    fixed_rooms.create(_owner(), "家族用")

    response = admin_client.get(reverse("admin:streamer_fixedroom_changelist"))

    assert response.status_code == 200
    rows = {row.name: row for row in response.context["cl"].result_list}
    admin_view = response.context["cl"].model_admin
    assert admin_view.in_room(rows["金曜アニメ会"]) == 2
    assert admin_view.in_room(rows["家族用"]) is None
    assert "FaMoon" in response.content.decode()


class TestFixedRoomChangelistOrder:
    """常設ルームの一覧の既定の並び。"""

    def test_the_last_used_comes_first_and_the_unused_follow(self, admin_client):
        """最後に使ったのが新しい順。まだ使っていないものは後ろに、作ったのが新しい順で並べる。"""
        now = timezone.now()
        day = datetime.timedelta(days=1)
        for name, created, used in [
            ("前に使った", now - 3 * day, now - 2 * day),
            ("未使用・古い", now - 5 * day, None),
            ("最近使った", now - 4 * day, now - day / 24),
            ("未使用・新しい", now - day, None),
        ]:
            fixed = fixed_rooms.create(_owner(), name)
            FixedRoom.objects.filter(pk=fixed.pk).update(
                created_at=created, last_used_at=used
            )

        response = admin_client.get(reverse("admin:streamer_fixedroom_changelist"))

        assert response.status_code == 200
        assert [row.name for row in response.context["cl"].result_list] == [
            "最近使った",
            "前に使った",
            "未使用・新しい",
            "未使用・古い",
        ]


def test_fixed_room_code_is_read_only(admin_client):
    """コードは共有 URL として配られている。変えるのはオーナーの「URL の作り直し」だけ。"""
    fixed = fixed_rooms.create(_owner(), "家族用")

    response = admin_client.get(
        reverse("admin:streamer_fixedroom_change", args=[fixed.pk])
    )

    assert response.status_code == 200
    fields = response.context["adminform"].form.fields
    assert "code" not in fields
    assert "name" in fields
    assert fixed.code in response.content.decode()


def test_deleting_a_fixed_room_closes_its_session(
    admin_client, notified, django_capture_on_commit_callbacks
):
    """オーナーが消すときと同じく、続いている集まりを閉じて、いた人へ知らせる。

    管理画面の削除はトランザクションで包まれているので、閉じるのは常設ルームを消したことがコミットされた後。
    """
    fixed, room = _watching("金曜アニメ会")

    with django_capture_on_commit_callbacks() as callbacks:
        response = admin_client.post(
            reverse("admin:streamer_fixedroom_delete", args=[fixed.pk]),
            {"post": "yes"},
        )
    # コミットの前は、まだ閉じていない（常設ルームの行を持ったままルームの行を待たない）。
    assert Room.objects.alive().filter(pk=room.pk).exists()
    for callback in callbacks:
        callback()

    assert response.status_code == 302
    assert not FixedRoom.objects.exists()
    assert not FixedRoomHistory.objects.exists()
    assert not Room.objects.alive().filter(pk=room.pk).exists()
    assert not presence.room_exists(room.room_id)
    assert notified == [(room.room_id, "anime_store")]


def test_deleting_fixed_rooms_in_bulk_closes_only_their_sessions(
    admin_client, notified, django_capture_on_commit_callbacks
):
    deleted, deleted_room = _watching("金曜アニメ会")
    idle = fixed_rooms.create(_owner(), "家族用")
    kept, kept_room = _watching("深夜の映画部")

    with django_capture_on_commit_callbacks(execute=True):
        response = admin_client.post(
            reverse("admin:streamer_fixedroom_changelist"),
            {
                "action": "delete_selected",
                "_selected_action": [str(deleted.pk), str(idle.pk)],
                "post": "yes",
            },
        )

    assert response.status_code == 302
    assert list(FixedRoom.objects.all()) == [kept]
    assert list(Room.objects.alive()) == [kept_room]
    assert notified == [(deleted_room.room_id, "anime_store")]


def test_sidebar_links_to_the_rooms(admin_client):
    content = admin_client.get(reverse("admin:index")).content.decode()

    assert reverse("admin:streamer_room_changelist") in content


def test_room_changelist_filters_by_service(admin_client):
    AnimeRoomFactory()
    dmm_room = DmmRoomFactory()

    response = admin_client.get(
        reverse("admin:streamer_room_changelist"), {"service__exact": "dmm_tv"}
    )

    assert list(response.context["cl"].result_list) == [dmm_room]


@pytest.mark.parametrize(("value", "expected"), [("1", "open"), ("0", "closed")])
def test_room_changelist_filters_by_active(admin_client, value, expected):
    rooms = {"open": AnimeRoomFactory(), "closed": DmmRoomFactory()}
    rooms["closed"].delete()

    response = admin_client.get(
        reverse("admin:streamer_room_changelist"), {"active": value}
    )

    assert list(response.context["cl"].result_list) == [rooms[expected]]


def test_room_changelist_shows_every_room_without_the_active_filter(admin_client):
    AnimeRoomFactory().delete()
    AnimeRoomFactory()

    response = admin_client.get(reverse("admin:streamer_room_changelist"))

    assert len(response.context["cl"].result_list) == 2


def test_room_code_is_read_only(admin_client):
    room = AnimeRoomFactory()

    response = admin_client.get(reverse("admin:streamer_room_change", args=[room.pk]))

    assert response.status_code == 200
    assert "code" not in response.context["adminform"].form.fields
    assert room.code in response.content.decode()


def test_room_changelist_shows_closed_rooms_and_people_counts(admin_client):
    room = AnimeRoomFactory(title="生きているルーム")
    enter(room)
    leave_room(room.room_id, enter(room).user_id)
    closed = AnimeRoomFactory(title="終了したルーム", open=False)
    closed.delete()

    response = admin_client.get(reverse("admin:streamer_room_changelist"))

    rows = {row.pk: row for row in response.context["cl"].result_list}
    assert set(rows) == {room.pk, closed.pk}
    # 在室人数は在室情報（Redis）から引く。退室した人は数えない。
    num_people = response.context["cl"].model_admin.num_people
    assert num_people(rows[room.pk]) == 1
    assert num_people(rows[closed.pk]) == 0
    content = response.content.decode()
    assert "生きているルーム" in content
    assert "終了したルーム" in content


def test_room_changelist_shows_how_many_entered(
    admin_client, django_assert_num_queries
):
    """延べ人数は、続いているルームは在室情報（Redis）から、閉じたルームは DB から引く。"""
    room = AnimeRoomFactory()
    enter(room, is_host=True)
    leave_room(room.room_id, enter(room).user_id)
    closed = AnimeRoomFactory()
    for _ in range(3):
        enter(closed)
    repository.close_room_now(closed.room_id)
    # 在室情報が消えたルームは、延べ人数が分からない。
    lost = AnimeRoomFactory(open=False)
    # 管理画面で戻したルーム（在室情報は無い）は、閉じたときに残した分を出す。
    revived = AnimeRoomFactory(open=False)
    RoomEntryStat.objects.create(room=revived, count=4)

    response = admin_client.get(reverse("admin:streamer_room_changelist"))

    rows = {row.pk: row for row in response.context["cl"].result_list}
    num_entries = response.context["cl"].model_admin.num_entries
    # 閉じたルームの分は一覧と一緒に引いてあり、行ごとに DB を引かない。
    with django_assert_num_queries(0):
        counts = {pk: num_entries(row) for pk, row in rows.items()}
    assert counts == {room.pk: 2, closed.pk: 3, lost.pk: None, revived.pk: 4}
    assert "Total joined" in response.content.decode()


def test_user_change_form_has_no_name_fields(admin_client):
    user = User.objects.get(username="root")

    response = admin_client.get(reverse("admin:auth_user_change", args=[user.pk]))

    assert response.status_code == 200
    fields = response.context["adminform"].form.fields
    assert "email" in fields
    assert "first_name" not in fields
    assert "last_name" not in fields


def _run_action(admin_client, action: str, rooms) -> None:
    response = admin_client.post(
        reverse("admin:streamer_room_changelist"),
        {"action": action, "_selected_action": [str(room.pk) for room in rooms]},
    )
    assert response.status_code == 302


def test_logically_delete_action_closes_only_the_selected_rooms(admin_client):
    selected = AnimeRoomFactory()
    other = AnimeRoomFactory()

    _run_action(admin_client, "logically_delete", [selected])

    assert list(Room.objects.alive()) == [other]
    assert Room.objects.count() == 2


def test_revive_action_reopens_the_selected_rooms(admin_client):
    selected = AnimeRoomFactory()
    other = AnimeRoomFactory()
    Room.objects.all().delete()

    _run_action(admin_client, "revive", [selected])

    assert list(Room.objects.alive()) == [selected]
    assert Room.objects.get(pk=other.pk).is_dead()


def _history(fixed: FixedRoom, count: int) -> list[FixedRoomHistory]:
    start = timezone.now() - datetime.timedelta(days=1)
    return FixedRoomHistory.objects.bulk_create(
        FixedRoomHistory(
            fixed_room=fixed,
            service=ANIME_STORE.key,
            meta={"part_id": str(n)},
            title=f"{fixed.name} 第{n}話",
            watched_at=start + datetime.timedelta(minutes=n),
        )
        for n in range(1, count + 1)
    )


class TestFixedRoomHistoryAdmin:
    """視聴履歴は常設ルームの編集画面に並べず、ページ送りのある一覧へリンクする。

    常設ルームごとに最大 1000 行あり、編集画面に inline で並べると行ごとのフォームの項目で保存の上限
    （``DATA_UPLOAD_MAX_NUMBER_FIELDS``）を超え、常設ルームを保存できなくなる。
    """

    def test_the_fixed_room_page_links_to_its_history(self, admin_client):
        """上限の 1000 行があっても、編集画面は inline を持たず、件数と絞った一覧へのリンクだけを出す。"""
        fixed = fixed_rooms.create(_owner(), "家族用")
        _history(fixed, fixed_rooms.HISTORY_LIMIT)

        response = admin_client.get(
            reverse("admin:streamer_fixedroom_change", args=[fixed.pk])
        )

        assert response.status_code == 200
        assert response.context["inline_admin_formsets"] == []
        content = response.content.decode()
        changelist = reverse("admin:streamer_fixedroomhistory_changelist")
        assert f"{changelist}?fixed_room={fixed.pk}" in content
        assert f"{fixed_rooms.HISTORY_LIMIT} entries" in content

    def test_the_list_shows_one_fixed_room_newest_first(self, admin_client):
        """リンクの先（``?fixed_room=``）は、その常設ルームの行だけを新しい順に出す。"""
        family, friends = (
            fixed_rooms.create(_owner(), n) for n in ("家族用", "友だち")
        )
        _history(family, 3)
        _history(friends, 2)

        response = admin_client.get(
            reverse("admin:streamer_fixedroomhistory_changelist"),
            {"fixed_room": family.pk},
        )

        assert response.status_code == 200
        assert [row.title for row in response.context["cl"].result_list] == [
            "家族用 第3話",
            "家族用 第2話",
            "家族用 第1話",
        ]

    def test_rows_can_be_deleted_but_not_edited(self, admin_client):
        """行は読むのと消すのだけ（編集の項目は無い）。消しても常設ルームは残る。"""
        fixed = fixed_rooms.create(_owner(), "家族用")
        (row,) = _history(fixed, 1)

        page = admin_client.get(
            reverse("admin:streamer_fixedroomhistory_change", args=[row.pk])
        )
        deleted = admin_client.post(
            reverse("admin:streamer_fixedroomhistory_delete", args=[row.pk]),
            {"post": "yes"},
        )

        assert page.status_code == 200
        assert page.context["adminform"].form.fields == {}
        assert deleted.status_code == 302
        assert not FixedRoomHistory.objects.filter(pk=row.pk).exists()
        assert FixedRoom.objects.filter(pk=fixed.pk).exists()
