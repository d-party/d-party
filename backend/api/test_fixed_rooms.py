"""常設ルームの REST API（``api/fixed_room_views.py``）のテスト。"""

import datetime
import secrets

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from api import fixed_room_views
from streamer import closing, fixed_rooms, presence, repository
from streamer.factories import enter
from streamer.fixed_rooms import Episode
from streamer.models import ANIME_STORE, DMM_TV, FixedRoom, FixedRoomHistory, Room

pytestmark = pytest.mark.django_db

BASE = "/api/v1/fixed-rooms"


def _key() -> str:
    return secrets.token_urlsafe(32)


def _client(key: str | None = None) -> APIClient:
    client = APIClient()
    if key is not None:
        client.credentials(HTTP_X_OWNER_KEY=key)
    return client


def _create(key: str, name: str = "金曜アニメ会") -> dict:
    response = _client(key).post(BASE, {"name": name}, format="json")
    assert response.status_code == 201, response.json()
    return response.json()


def _load(code: str, part_id: str = "1", title: str = "第1話") -> Room:
    _, room, _ = fixed_rooms.load(
        code, "", Episode(ANIME_STORE, {"part_id": part_id}, title, 42.0)
    )
    return room


# --- 作る ------------------------------------------------------------------------------


def test_creating_needs_an_owner_key():
    for client in (_client(), _client("short")):
        response = client.post(BASE, {"name": "部屋"}, format="json")
        assert response.status_code == 401


@pytest.mark.parametrize("body", [{}, {"name": ""}, {"name": "a" * 31}, ["x"]])
def test_creating_needs_a_name(body):
    response = _client(_key()).post(BASE, body, format="json")

    assert response.status_code == 400


class TestUnstorableName:
    """名前の組の無いサロゲート（JSON の ``"\\ud800"``）は DB に書けない。500 ではなく 400 で断り、書き込まない。"""

    @pytest.mark.parametrize("creating", [True, False], ids=["create", "rename"])
    def test_refused(self, creating):
        """作るときも、名前を変えるときも同じ（どちらも ``clean_name`` を通る）。"""
        key = _key()
        names = [] if creating else [_create(key)["name"]]
        client = _client(key)
        send = client.post if creating else client.patch
        path = BASE if creating else f"{BASE}/{FixedRoom.objects.get().code}"

        response = send(
            path, data='{"name": "a\\ud800"}', content_type="application/json"
        )

        assert response.status_code == 400
        assert list(FixedRoom.objects.values_list("name", flat=True)) == names


def test_a_new_fixed_room_is_empty():
    created = _create(_key())

    assert created == {
        "code": created["code"],
        "name": "金曜アニメ会",
        "icon": "FaCouch",
        "state": "empty",
        "members": 0,
        "load_by_owner_only": False,
        "bookmark": None,
    }
    assert len(created["code"]) == 12


def test_creating_with_an_icon():
    response = _client(_key()).post(
        BASE, {"name": "家族用", "icon": "FaCat"}, format="json"
    )

    assert response.status_code == 201
    assert response.json()["icon"] == "FaCat"


@pytest.mark.parametrize("icon", ["", "Fa Cat", "__proto__", "a" * 65, 1, None])
def test_creating_with_a_bad_icon_is_refused(icon):
    response = _client(_key()).post(
        BASE, {"name": "家族用", "icon": icon}, format="json"
    )

    assert response.status_code == 400
    assert FixedRoom.objects.count() == 0


def test_the_sixth_fixed_room_is_refused():
    key = _key()
    for n in range(5):
        _create(key, f"部屋{n}")

    response = _client(key).post(BASE, {"name": "6 つ目"}, format="json")

    assert response.status_code == 409
    assert response.json() == {"message": "常設ルームは 5 つまで作れます"}


def test_the_collection_lists_the_keys_own_rooms():
    key = _key()
    mine = [_create(key, "A")["code"], _create(key, "B")["code"]]
    _create(_key(), "C")

    response = _client(key).get(BASE)

    assert response.status_code == 200
    assert [room["code"] for room in response.json()["data"]] == mine
    # コードも鍵も無ければ、誰の常設ルームか分からない。
    assert _client().get(BASE).status_code == 401
    assert _client("short").get(BASE).status_code == 401


def test_creating_points_at_the_new_fixed_room():
    response = _client(_key()).post(BASE, {"name": "金曜アニメ会"}, format="json")

    assert response.status_code == 201
    assert response["Location"] == f"{BASE}/{response.json()['code']}"
    assert _client().get(response["Location"]).status_code == 200


# --- 読む ------------------------------------------------------------------------------


def test_lookup_by_codes_returns_the_ones_that_exist_in_order():
    key = _key()
    first, second = _create(key, "A")["code"], _create(key, "B")["code"]

    response = _client().get(BASE, {"code": [second, "0" * 12, "bad", first]})

    assert response.status_code == 200
    assert [room["code"] for room in response.json()["data"]] == [second, first]
    # コードで引くのに鍵は要らない。鍵があっても、返すのは渡したコードのものだけ。
    other = _client(_key()).get(BASE, {"code": [first]})
    assert [room["code"] for room in other.json()["data"]] == [first]
    assert _client().get(BASE, {"code": ["bad"]}).json() == {"data": []}


def test_detail_follows_the_state_from_empty_to_live_to_idle():
    code = _create(_key())["code"]
    detail = _client().get(f"{BASE}/{code}").json()
    assert (detail["state"], detail["history"], detail["room"]) == ("empty", [], None)

    room = _load(code)
    enter(room, is_host=True)
    enter(room)
    detail = _client().get(f"{BASE}/{code}").json()
    assert detail["state"] == "live"
    assert detail["members"] == 2
    assert detail["bookmark"]["service"] == "anime-store"
    assert detail["bookmark"]["meta"] == {"part_id": "1"}
    assert detail["room"]["room_id"] == str(room.room_id)
    # ロビーが共有 URL として読むコードは、常設ルームのもの。
    assert detail["room"]["code"] == code
    assert "partId=1" in detail["room"]["redirect_url"]

    repository.close_room_now(room.room_id)
    detail = _client().get(f"{BASE}/{code}").json()
    assert detail["state"] == "idle"
    assert detail["members"] == 0
    assert detail["room"] is None
    assert detail["bookmark"]["title"] == "第1話"
    assert [(h["service"], h["title"]) for h in detail["history"]] == [
        ("anime-store", "第1話")
    ]


def test_detail_of_an_unknown_code_is_404():
    assert _client().get(f"{BASE}/{'0' * 12}").status_code == 404
    assert _client().get(f"{BASE}/nope").status_code == 404


def test_the_room_lookup_by_code_gives_the_current_session():
    code = _create(_key())["code"]
    assert _client().get("/api/v1/rooms", {"code": code}).status_code == 404

    room = _load(code)
    response = _client().get("/api/v1/rooms", {"code": code})

    assert response.status_code == 200
    assert response.json()["room_id"] == str(room.room_id)
    assert response.json()["code"] == code


# --- 続きから --------------------------------------------------------------------------


def test_resume_needs_a_bookmark():
    code = _create(_key())["code"]

    response = _client().post(f"{BASE}/{code}/session")

    assert response.status_code == 409
    assert _client().post(f"{BASE}/{'0' * 12}/session").status_code == 404


def test_resume_starts_one_session_and_returns_it_again():
    code = _create(_key())["code"]
    repository.close_room_now(_load(code).room_id)

    first = _client().post(f"{BASE}/{code}/session")
    second = _client().post(f"{BASE}/{code}/session")

    # 作ったら 201（始めた集まりの場所つき）、続いていれば 200 で同じ集まり。
    assert (first.status_code, second.status_code) == (201, 200)
    assert first.json() == second.json()
    location = first["Location"]
    assert location == f"/api/v1/rooms/{first.json()['room_id']}"
    assert _client().get(location).json()["room_id"] == first.json()["room_id"]
    assert "Location" not in second
    assert first.json()["code"] == code
    assert "party=join" in first.json()["redirect_url"]
    state, _ = presence.read_playback(first.json()["room_id"])
    assert state is not None
    assert (state.paused, state.time) == (True, 42.0)


# --- オーナーの操作 --------------------------------------------------------------------


def test_only_the_owner_changes_a_fixed_room():
    key = _key()
    code = _create(key)["code"]

    assert (
        _client().patch(f"{BASE}/{code}", {"name": "x"}, format="json").status_code
        == 401
    )
    assert (
        _client(_key())
        .patch(f"{BASE}/{code}", {"name": "x"}, format="json")
        .status_code
        == 403
    )
    assert (
        _client(key)
        .patch(f"{BASE}/{'0' * 12}", {"name": "x"}, format="json")
        .status_code
        == 404
    )

    response = _client(key).patch(
        f"{BASE}/{code}",
        {"name": "土曜の部", "icon": "FaMoon", "load_by_owner_only": True},
        format="json",
    )

    assert response.status_code == 200
    body = response.json()
    assert (body["name"], body["icon"], body["load_by_owner_only"]) == (
        "土曜の部",
        "FaMoon",
        True,
    )


def test_changing_only_the_icon_keeps_the_name():
    key = _key()
    code = _create(key)["code"]

    response = _client(key).patch(f"{BASE}/{code}", {"icon": "FaDog"}, format="json")

    assert (response.json()["name"], response.json()["icon"]) == (
        "金曜アニメ会",
        "FaDog",
    )


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"icon": "Fa-Cat"},
        {"icon": None},
        {"load_by_owner_only": "yes"},
        {"load_by_owner_only": 1},
    ],
)
def test_bad_changes_are_refused(body):
    key = _key()
    code = _create(key)["code"]

    response = _client(key).patch(f"{BASE}/{code}", body, format="json")

    assert response.status_code == 400


def test_clearing_the_bookmark_empties_the_room_but_keeps_its_history():
    key = _key()
    code = _create(key)["code"]
    repository.close_room_now(_load(code).room_id)

    # しおりは属性ではないので、PATCH では外せない（知らない項目として無視する）。
    patched = _client(key).patch(
        f"{BASE}/{code}", {"clear_bookmark": True}, format="json"
    )
    assert (patched.status_code, patched.json()["state"]) == (200, "idle")
    assert patched.json()["bookmark"] is not None
    assert _client(_key()).delete(f"{BASE}/{code}/bookmark").status_code == 403

    response = _client(key).delete(f"{BASE}/{code}/bookmark")

    assert response.status_code == 204
    detail = _client().get(f"{BASE}/{code}").json()
    assert (detail["state"], detail["bookmark"]) == ("empty", None)
    assert len(detail["history"]) == 1


def test_clearing_the_history_keeps_the_bookmark():
    key = _key()
    code = _create(key)["code"]
    repository.close_room_now(_load(code).room_id)

    assert _client(key).delete(f"{BASE}/{code}/history").status_code == 204
    detail = _client().get(f"{BASE}/{code}").json()
    assert detail["history"] == []
    assert detail["state"] == "idle"
    assert _client(_key()).delete(f"{BASE}/{code}/history").status_code == 403


def test_issuing_a_new_code_gives_a_new_url_and_retires_the_old_one():
    key = _key()
    code = _create(key)["code"]

    assert _client(_key()).post(f"{BASE}/{code}/codes").status_code == 403
    response = _client(key).post(f"{BASE}/{code}/codes")

    assert response.status_code == 201
    new_code = response.json()["code"]
    assert new_code != code
    assert response["Location"] == f"{BASE}/{new_code}"
    assert _client().get(f"{BASE}/{code}").status_code == 404
    assert _client().get(f"{BASE}/{new_code}").status_code == 200


def test_issuing_a_new_code_ends_the_live_session(monkeypatch):
    """続いていた集まりは閉じて知らせる。しおりは残り、新しいコードの「続きから」で再開できる。

    集まりを続けると、その ``room_id`` を控えていた人が入り直し、入室の応答で新しいコードを受け取れる。
    応答は閉じた後の常設ルーム（誰もいない · しおりあり）。
    """
    notified = []
    monkeypatch.setattr(
        closing,
        "notify_room_deleted",
        lambda room_id, *, service: notified.append(str(room_id)),
    )
    key = _key()
    code = _create(key)["code"]
    room = _load(code)
    enter(room, is_host=True)

    response = _client(key).post(f"{BASE}/{code}/codes")

    assert response.status_code == 201
    body = response.json()
    assert (body["state"], body["members"]) == ("idle", 0)
    assert body["bookmark"]["title"] == "第1話"
    assert not Room.objects.alive().filter(pk=room.pk).exists()
    assert not presence.room_exists(room.room_id)
    assert notified == [str(room.room_id)]
    assert FixedRoom.objects.get(code=body["code"]).session is None
    assert _client().post(f"{BASE}/{body['code']}/session").status_code == 201


@pytest.mark.parametrize(
    ("method", "path", "expected"),
    [
        # 一覧の絞り込みをパスにしたもの · 動詞のパスは無い（``owned`` はコードの形でないので、無い常設ルーム）。
        ("get", "/owned", 404),
        ("post", "/{code}/rotate", 404),
        # リソースに無いメソッド。
        ("get", "/{code}/codes", 405),
        ("get", "/{code}/bookmark", 405),
        ("get", "/{code}/session", 405),
        ("post", "/{code}/history", 405),
        ("put", "/{code}", 405),
        ("delete", "", 405),
    ],
)
def test_paths_are_resources_and_methods_are_the_operations(method, path, expected):
    key = _key()
    code = _create(key)["code"]

    response = getattr(_client(key), method)(BASE + path.format(code=code))

    assert response.status_code == expected


def test_deleting_closes_the_session_and_forgets_everything(
    monkeypatch, django_capture_on_commit_callbacks
):
    notified = []
    monkeypatch.setattr(
        closing,
        "notify_room_deleted",
        lambda room_id, *, service: notified.append(str(room_id)),
    )
    key = _key()
    code = _create(key)["code"]
    room = _load(code)

    assert _client(_key()).delete(f"{BASE}/{code}").status_code == 403
    # 集まりを閉じるのは、常設ルームを消したことがコミットされた後。
    with django_capture_on_commit_callbacks(execute=True):
        response = _client(key).delete(f"{BASE}/{code}")

    assert response.status_code == 204
    assert not FixedRoom.objects.filter(code=code).exists()
    assert not Room.objects.alive().filter(pk=room.pk).exists()
    assert notified == [str(room.room_id)]
    assert _client().get(f"{BASE}/{code}").status_code == 404


def test_writes_are_throttled_per_client(monkeypatch):
    monkeypatch.setattr(fixed_room_views.FixedRoomWriteThrottle, "rate", "2/hour")
    key = _key()

    statuses = [
        _client(key).post(BASE, {"name": f"部屋{n}"}, format="json").status_code
        for n in range(3)
    ]

    assert statuses == [201, 201, 429]
    # 読むのは数えない。
    assert _client(key).get(BASE).status_code == 200


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("patch", ""),
        ("delete", ""),
        ("post", "/codes"),
        ("delete", "/bookmark"),
        ("delete", "/history"),
    ],
)
def test_every_owner_write_is_throttled(monkeypatch, method, path):
    key = _key()
    code = _create(key)["code"]
    # 作るのと同じ上限で数える（もう 1 回使ってある）。
    monkeypatch.setattr(fixed_room_views.FixedRoomWriteThrottle, "rate", "1/hour")

    response = getattr(_client(key), method)(f"{BASE}/{code}{path}")

    assert response.status_code == 429


def test_continuing_is_throttled_on_its_own(monkeypatch):
    monkeypatch.setattr(fixed_room_views.FixedRoomSessionThrottle, "rate", "1/hour")
    code = _create(_key())["code"]

    statuses = [_client().post(f"{BASE}/{code}/session").status_code for _ in range(2)]

    # 1 回目は数に入る（何も読み込まれていないので 409）。2 回目は止める。
    assert statuses == [409, 429]


# --- 視聴履歴 --------------------------------------------------------------------------


def _fill_history(code: str, count: int) -> None:
    """``count`` 行の履歴を足す（第1話 が一番古い。新しい順に読むと 第<count>話 から）。"""
    fixed = FixedRoom.objects.get(code=code)
    start = timezone.now() - datetime.timedelta(days=2)
    FixedRoomHistory.objects.bulk_create(
        FixedRoomHistory(
            fixed_room=fixed,
            service=ANIME_STORE.key,
            meta={"part_id": f"{n:08d}"},
            title=f"第{n}話",
            watched_at=start + datetime.timedelta(minutes=n),
        )
        for n in range(1, count + 1)
    )


class TestHistory:
    """視聴履歴は、常設ルームの応答に最初の 100 件、続きは ``GET .../history`` でカーソルごとに 100 件ずつ。"""

    def test_the_detail_carries_the_first_page_and_a_cursor(self):
        """常設ルームの応答には最初の 100 件と続きのカーソルだけを載せる（ロビーは待つ間これを読み直す）。"""
        code = _create(_key())["code"]
        _fill_history(code, 250)

        detail = _client().get(f"{BASE}/{code}").json()

        assert len(detail["history"]) == fixed_rooms.HISTORY_PAGE_SIZE == 100
        assert detail["history"][0]["title"] == "第250話"
        assert detail["history"][-1]["title"] == "第151話"
        assert detail["history_next_cursor"]

    def test_following_the_cursor_reads_the_rest_without_overlap(self):
        """コードを知っていれば誰でも読める（オーナーの鍵は要らない）。"""
        code = _create(_key())["code"]
        _fill_history(code, 250)
        cursor = _client().get(f"{BASE}/{code}").json()["history_next_cursor"]

        second = _client().get(f"{BASE}/{code}/history", {"cursor": cursor})
        third = _client().get(
            f"{BASE}/{code}/history", {"cursor": second.json()["next_cursor"]}
        )

        assert second.status_code == third.status_code == 200
        titles = [
            e["title"] for e in second.json()["entries"] + third.json()["entries"]
        ]
        assert titles == [f"第{n}話" for n in range(150, 0, -1)]
        assert third.json()["next_cursor"] is None

    def test_without_a_cursor_it_reads_the_first_page(self):
        """カーソルを省くと最初のページ。続きが無ければカーソルは null（常設ルームの応答でも）。"""
        code = _create(_key())["code"]
        _fill_history(code, 3)

        response = _client().get(f"{BASE}/{code}/history")

        assert response.status_code == 200
        assert [e["title"] for e in response.json()["entries"]] == [
            "第3話",
            "第2話",
            "第1話",
        ]
        assert response.json()["next_cursor"] is None
        assert _client().get(f"{BASE}/{code}").json()["history_next_cursor"] is None

    def test_each_entry_links_to_the_episode_without_joining_a_room(self, settings):
        """リンクはその話の再生ページ。ルームへは入らない（``party=join`` · ``room_id`` を付けない）。"""
        settings.D_ANIME_STORE_DOMAIN = "animestore.example"
        settings.DMM_TV_DOMAIN = "tv.example"
        code = _create(_key())["code"]
        fixed = FixedRoom.objects.get(code=code)
        now = timezone.now()
        FixedRoomHistory.objects.bulk_create(
            [
                FixedRoomHistory(
                    fixed_room=fixed,
                    service=ANIME_STORE.key,
                    meta={"part_id": "26571001"},
                    title="dアニメストアの話",
                    watched_at=now - datetime.timedelta(minutes=2),
                ),
                FixedRoomHistory(
                    fixed_room=fixed,
                    service=DMM_TV.key,
                    meta={"season": "s1", "content": "c1"},
                    title="DMM TV の話",
                    watched_at=now - datetime.timedelta(minutes=1),
                ),
                FixedRoomHistory(
                    fixed_room=fixed,
                    service=DMM_TV.key,
                    meta={"season": "", "content": "c2"},
                    title="season の無い話",
                    watched_at=now,
                ),
            ]
        )

        entries = _client().get(f"{BASE}/{code}/history").json()["entries"]

        assert [(e["service"], e["url"]) for e in entries] == [
            ("dmm-tv", "https://tv.example/vod/playback/on-demand/?content=c2"),
            (
                "dmm-tv",
                "https://tv.example/vod/playback/on-demand/?content=c1&season=s1",
            ),
            (
                "anime-store",
                "https://animestore.example/animestore/sc_d_pc?partId=26571001",
            ),
        ]

    @pytest.mark.parametrize(
        "cursor", ["", "%%%", "x" * 300], ids=["empty", "garbage", "long"]
    )
    def test_a_bad_cursor_is_refused(self, cursor):
        """形の違うカーソルは 400 で断る（問い合わせは落とさない）。"""
        code = _create(_key())["code"]

        response = _client().get(f"{BASE}/{code}/history", {"cursor": cursor})

        assert response.status_code == 400
        assert response.json() == {"message": "履歴のカーソルの形が違います"}

    def test_an_unknown_room_is_not_found(self):
        """無い常設ルーム · コードの形でないものは 404（ほかの常設ルームの口と同じ）。"""
        assert _client().get(f"{BASE}/{'a' * 12}/history").status_code == 404
        assert _client().get(f"{BASE}/short/history").status_code == 404
