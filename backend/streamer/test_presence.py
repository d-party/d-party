"""在室情報（``presence.py``。Redis）の操作。conftest が、テストごとに空の偽の Redis を差し込む。

WebSocket を張らずに関数を直に呼び、Redis の上の約束（入室順 · ホストの決め方 · WATCH / MULTI で
1 つだけ成立させる競合 · 期限）を確かめる。consumer から見た離席と再接続は ``test_reconnect.py``、
再生状態を当てる規則そのものは ``test_playback.py`` が受け持つ。
"""

import datetime
import json
import uuid
from dataclasses import asdict

import pytest
import redis

from . import presence
from .management.commands.close_expired_rooms import DEFAULT_MAX_AGE_HOURS
from .playback import Outcome, Playback, Status
from .presence import ROOM_TTL_SECONDS as ROOM_TTL
from .presence import Member, RoomLostError

DAY = datetime.date(2026, 1, 2)
NEXT_DAY = datetime.date(2026, 1, 3)
# 掃除の時刻（UNIX 秒）。離席の期限はこれと比べるだけなので、小さな数で足りる。
DEADLINE = 100.0
# ルームのキー（AGENTS.md の「在室情報」）。どれにも期限を付ける。
ROOM_KEYS = {"meta", "members", "order", "reactions", "effects", "playback"}


def _member(room_id, name="user", *, is_host=False) -> Member:
    """まだ入室していない参加者（トークンなし）。"""
    return Member(
        room_id=room_id,
        user_id=uuid.uuid4(),
        user_name=name,
        user_icon="icon",
        is_host=is_host,
    )


def _room() -> uuid.UUID:
    """開いた（目印のある）空のルーム。"""
    room_id = uuid.uuid4()
    presence.open_room(room_id, "1")
    return room_id


def _enter(room_id, name="user", *, conn="conn-1", is_host=False) -> Member:
    """再接続のトークンを持たせて、接続 ``conn`` で入室させる。"""
    member = _member(room_id, name, is_host=is_host)
    member.token = f"{member.user_id}.secret-{name}"
    presence.add_member(member, conn)
    return member


def _names(room_id) -> list[str]:
    """在室者の名前（入室順）。"""
    return [user["user_name"] for user in presence.list_members(room_id)]


def _playing(rev: int = 1) -> Playback:
    """話 ``"1"`` の 10 秒から等速で再生中の状態。"""
    return Playback(rev=rev, part_id="1", time=10.0, paused=False, rate=1.0, at=1000)


def _apply(room_id, playback: Playback) -> None:
    """``playback`` を再生状態として保存する（判定は飛ばす）。"""
    presence.update_playback(
        room_id,
        uuid.uuid4(),
        lambda *_: Outcome(Status.APPLIED, playback, store=True),
    )


def _room_keys(room_id) -> dict[str, str]:
    """ルームについて Redis にあるキー。``meta`` などの種類 → キー。"""
    prefix = f"dparty:room:{room_id}:"
    return {
        str(key).removeprefix(prefix): str(key)
        for key in presence._client().keys(f"{prefix}*")
    }


class TestRoom:
    """ルームの目印（``alive``）と、閉じるときの後片付け。目印の無いルームは終わったものとして扱う。"""

    def test_a_room_is_here_only_from_opening_until_closing(self):
        """開いてから閉じるまでだけ、ルームがここに在る。"""
        room_id = uuid.uuid4()
        assert presence.room_exists(room_id) is False

        presence.open_room(room_id, "1")
        assert presence.room_exists(room_id) is True

        presence.close_room(room_id)
        assert presence.room_exists(room_id) is False

    def test_state_of_a_room_that_is_not_here_raises(self):
        """目印の無いルームを読むと ``RoomLostError``（Redis の再起動で消えた · もう閉じた）。"""
        with pytest.raises(RoomLostError):
            presence.state(uuid.uuid4(), uuid.uuid4())

    def test_closing_a_room_removes_everything_of_the_room(self):
        """閉じると、在室者 · 再生状態 · 数えていたリアクションとエフェクトまで、ルームのキーを残さない。"""
        room_id = _room()
        presence.add_member(_member(room_id, is_host=True))
        presence.set_part_id(room_id, "2")
        presence.count_reaction(room_id, DAY, "S")
        presence.count_effect(room_id, DAY, "fireworks")
        _apply(room_id, _playing())
        other = _room()
        presence.add_member(_member(other))
        assert set(_room_keys(room_id)) == ROOM_KEYS

        presence.close_room(room_id)

        assert _room_keys(room_id) == {}
        assert presence.read_playback(room_id)[0] is None
        # ほかのルームには触らない。
        assert presence.count_members(other) == 1


class TestMembers:
    """入退室と、在室者の一覧 · 人数。一覧は入室順で、再接続用の秘密値は載せない。"""

    def test_members_are_listed_in_the_order_they_entered(self):
        """一覧は入室順（時計ではなくルームごとの連番）で、ホストの印が付く。"""
        room_id = _room()
        host = _member(room_id, "ねずこ", is_host=True)
        guests = [_member(room_id, f"guest{i}") for i in range(12)]
        for member in [host, *guests]:
            presence.add_member(member)

        listed = presence.list_members(room_id)

        assert [user["user_name"] for user in listed] == [
            "ねずこ",
            *(f"guest{i}" for i in range(12)),
        ]
        assert listed[0] == {
            "user_id": str(host.user_id),
            "user_name": "ねずこ",
            "user_icon": "icon",
            "is_host": True,
        }
        assert not any(user["is_host"] for user in listed[1:])
        assert presence.count_members(room_id) == 13

    def test_an_empty_room_lists_nobody(self):
        """誰もいないルームの一覧は空。"""
        assert presence.list_members(_room()) == []

    def test_the_resume_token_is_never_listed(self):
        """一覧（ほかの人へ配る形）には ``token`` · ``conn`` を載せない。"""
        room_id = _room()
        _enter(room_id, is_host=True)

        (listed,) = presence.list_members(room_id)

        assert set(listed) == {"user_id", "user_name", "user_icon", "is_host"}

    def test_state_tells_the_host_and_the_part_being_played(self):
        """``state`` は、その人がホストかと、再生中の話を返す。"""
        room_id = _room()
        host, guest = _member(room_id, is_host=True), _member(room_id)
        presence.add_member(host)
        presence.add_member(guest)
        presence.set_part_id(room_id, "2")

        assert presence.state(room_id, host.user_id) == (True, "2")
        assert presence.state(room_id, guest.user_id) == (False, "2")

    def test_removing_a_member_reports_who_is_left(self):
        """退室は残った人数を返し、もういない人の退室は ``None``（後始末を 2 回しない）。"""
        room_id = _room()
        first, second = _member(room_id), _member(room_id)
        presence.add_member(first)
        presence.add_member(second)

        assert presence.remove_member(room_id, first.user_id) == 1
        assert [user["user_id"] for user in presence.list_members(room_id)] == [
            str(second.user_id)
        ]
        assert presence.remove_member(room_id, second.user_id) == 0
        assert presence.remove_member(room_id, second.user_id) is None

    def test_a_member_who_left_while_listing_is_skipped(self):
        """一覧を読む間に退室した人（順序にだけ残っている）は載せない。"""
        room_id = _room()
        gone, here = _member(room_id), _member(room_id)
        presence.add_member(gone)
        presence.add_member(here)
        presence._client().hdel(presence._members(room_id), str(gone.user_id))

        assert [user["user_id"] for user in presence.list_members(room_id)] == [
            str(here.user_id)
        ]

    def test_counts_of_several_rooms_keep_their_order(self):
        """複数のルームの人数は、渡した順に返す。"""
        rooms = [_room() for _ in range(3)]
        presence.add_member(_member(rooms[0]))
        presence.add_member(_member(rooms[2]))
        presence.add_member(_member(rooms[2]))

        assert presence.count_members_of(rooms) == [1, 0, 2]
        assert presence.count_members_of([]) == []

    def test_entries_count_everyone_who_entered_but_not_a_resume(self):
        """延べ人数は入室順の採番。退室しても減らず、再接続で戻っても増えない。"""
        room_id = _room()
        host = _enter(room_id, "host", is_host=True)
        guest = _enter(room_id, "guest", conn="conn-2")
        presence.remove_member(room_id, guest.user_id)
        assert presence.mark_away(room_id, host.user_id, "conn-1", DEADLINE)
        assert presence.resume(room_id, host.token, "conn-9") is not None

        assert presence.count_entries(room_id) == 2
        assert presence.count_entries(uuid.uuid4()) == 0


class TestHost:
    """ホストの決め方。最も早く入った、離席していない在室者を選び、2 人をホストにしない。"""

    def test_the_earliest_member_left_becomes_the_host(self):
        """委譲は、残った人のうち最も早く入った人へ。"""
        room_id = _room()
        host, second, third = (
            _member(room_id, is_host=True),
            _member(room_id),
            _member(room_id),
        )
        for member in (host, second, third):
            presence.add_member(member)
        presence.remove_member(room_id, host.user_id)

        assert presence.promote_next_host(room_id) == second.user_id
        assert presence.state(room_id, second.user_id)[0] is True
        assert presence.state(room_id, third.user_id)[0] is False

    def test_nobody_is_promoted_in_an_empty_room(self):
        """誰もいなければ委譲しない。"""
        assert presence.promote_next_host(_room()) is None

    def test_promotion_picks_again_when_the_members_change_meanwhile(self, monkeypatch):
        """選んでから昇格させるまでに抜けた人を、ホストにしない（選び直す）。"""
        room_id = _room()
        leaving, staying = _member(room_id), _member(room_id)
        presence.add_member(leaving)
        presence.add_member(staying)
        pipeline_class = type(presence._client().pipeline())
        original = pipeline_class.multi
        interrupted = []

        def multi(self):
            if not interrupted:
                interrupted.append(1)
                # 別の接続が、選ばれた人を退室させる。
                presence.remove_member(room_id, leaving.user_id)
            return original(self)

        monkeypatch.setattr(pipeline_class, "multi", multi)

        assert presence.promote_next_host(room_id) == staying.user_id
        assert presence.state(room_id, staying.user_id)[0] is True

    def test_the_host_goes_to_someone_present_before_someone_away(self):
        """離席していない人を、先に入った離席者より優先する。全員が離席なら最も早く入った人。"""
        room_id = _room()
        host = _enter(room_id, "host", is_host=True)
        away = _enter(room_id, "away", conn="conn-2")
        present = _enter(room_id, "present", conn="conn-3")
        presence.mark_away(room_id, away.user_id, "conn-2", DEADLINE)
        presence.remove_member(room_id, host.user_id)

        assert presence.promote_next_host(room_id) == present.user_id

        # 全員が離席なら、最も早く入った人（戻ってくればその人がホスト）。
        presence.mark_away(room_id, present.user_id, "conn-3", DEADLINE)
        assert presence.promote_next_host(room_id) == away.user_id

    def test_a_room_without_a_host_gets_one_when_someone_enters(self):
        """``ensure_host`` は、ホストが在室していないときだけ決める（全員が抜けた後に入った人）。"""
        room_id = _room()
        host = _enter(room_id, is_host=True)
        guest = _enter(room_id)
        assert presence.ensure_host(room_id) is None
        presence.remove_member(room_id, host.user_id)
        presence.remove_member(room_id, guest.user_id)
        assert presence.ensure_host(room_id) is None

        back = _enter(room_id)
        assert back.is_host is False
        assert presence.ensure_host(room_id) == back.user_id
        _enter(room_id)

        assert presence.ensure_host(room_id) is None
        assert presence.state(room_id, back.user_id)[0] is True

    def test_an_away_host_stays_the_host_for_those_who_enter(self):
        """ホストが離席している間に入った人はホストにならない（委譲は猶予が切れたとき）。"""
        room_id = _room()
        host = _enter(room_id, "host", is_host=True)
        presence.mark_away(room_id, host.user_id, "conn-1", DEADLINE)
        late = _enter(room_id, "late", conn="conn-2")

        assert presence.ensure_host(room_id) is None
        assert presence.state(room_id, host.user_id)[0] is True
        assert presence.state(room_id, late.user_id)[0] is False

    def test_entering_before_the_host_is_handed_over_picks_the_same_host(self):
        """ホストが抜けてから委譲されるまでの間に入った人ではなく、委譲と同じ人を選ぶ。"""
        room_id = _room()
        host = _enter(room_id, is_host=True)
        oldest = _enter(room_id)
        presence.remove_member(room_id, host.user_id)

        _enter(room_id)

        assert presence.ensure_host(room_id) == oldest.user_id
        assert presence.promote_next_host(room_id) == oldest.user_id


class TestAway:
    """離席と再接続。離席者は在室者のまま戻りを待ち、再接続と掃除はどちらか一方だけが成立する。"""

    def test_an_away_member_stays_listed_and_resumes_as_the_same_member(self):
        """離席しても一覧 · 人数に残り、トークンで同じ参加者（ホストならホスト）として戻る。"""
        room_id = _room()
        host = _enter(room_id, "host", is_host=True)
        _enter(room_id, "guest", conn="conn-2")

        assert presence.mark_away(room_id, host.user_id, "conn-1", DEADLINE)

        assert _names(room_id) == ["host", "guest"]
        assert presence.count_members(room_id) == 2
        assert presence.expired_away(DEADLINE - 1) == []
        resumed = presence.resume(room_id, host.token, "conn-9")
        assert resumed is not None
        member, previous = resumed
        assert (member.user_id, member.user_name, member.is_host) == (
            host.user_id,
            "host",
            True,
        )
        assert (member.token, previous) == (host.token, "conn-1")
        # 戻ったので、期限が来ても掃除されない。
        assert presence.expired_away(DEADLINE * 10) == []
        assert presence.expire_away(str(room_id), str(host.user_id), DEADLINE) is None

    @pytest.mark.parametrize(
        "token",
        ["", "not-a-uuid.secret", "{user_id}.wrong", "{other}.secret-user"],
        ids=["empty", "not-a-uuid", "wrong-secret", "someone-not-here"],
    )
    def test_a_wrong_token_resumes_nobody(self, token):
        """合わないトークンでは誰も戻さない（持ち主の接続も書き換えない）。"""
        room_id = _room()
        member = _enter(room_id)
        token = token.format(user_id=member.user_id, other=uuid.uuid4())

        assert presence.resume(room_id, token, "conn-9") is None
        # 持ち主の接続はそのまま（その接続の退室が効く）。
        assert presence.remove_member(room_id, member.user_id, "conn-1") == 0

    def test_a_member_written_before_reconnecting_existed_cannot_be_resumed(self):
        """前の版が書いた在室者（token も conn も無い）は、戻せず · 離席にもならず、退室はできる。

        Pod の入れ替え中は、前の版が書いた在室者が混ざる。
        """
        room_id = _room()
        member = _enter(room_id)
        presence._client().hset(
            presence._members(room_id),
            str(member.user_id),
            json.dumps({"user_name": "old", "user_icon": ""}),
        )

        assert presence.resume(room_id, f"{member.user_id}.x", "conn") is None
        assert presence.mark_away(room_id, member.user_id, "conn", 0) is False
        assert presence.remove_member(room_id, member.user_id, "conn") is None
        assert presence.remove_member(room_id, member.user_id) == 0

    def test_a_member_who_already_left_is_not_made_away(self):
        """退室した後に届いた切断では、離席の印を付けない（掃除が幽霊を退室させない）。"""
        room_id = _room()
        member = _enter(room_id)
        presence.remove_member(room_id, member.user_id)

        assert presence.mark_away(room_id, member.user_id, "conn-1", DEADLINE) is False
        assert presence.expired_away(float("inf")) == []

    def test_a_connection_that_was_superseded_cannot_touch_the_member(self):
        """再接続に取って代わられた古い接続の後始末は、戻った参加者を離席にも退室にもしない。"""
        room_id = _room()
        member = _enter(room_id, conn="old")
        assert presence.resume(room_id, member.token, "new") is not None

        assert presence.mark_away(room_id, member.user_id, "old", 0.0) is False
        assert presence.remove_member(room_id, member.user_id, "old") is None

        assert presence.expired_away(float("inf")) == []
        assert presence.count_members(room_id) == 1
        assert presence.remove_member(room_id, member.user_id, "new") == 0

    def test_an_away_member_who_does_not_come_back_is_removed_once(self):
        """期限が切れた離席者は 1 回だけ退室させる（掃除が重なっても 2 回目は何もしない）。"""
        room_id = _room()
        host = _enter(room_id, "host", is_host=True)
        _enter(room_id, "guest", conn="conn-2")
        presence.mark_away(room_id, host.user_id, "conn-1", DEADLINE)

        assert presence.expired_away(DEADLINE) == [(str(room_id), str(host.user_id))]
        # 期限の前には消さない。
        assert (
            presence.expire_away(str(room_id), str(host.user_id), DEADLINE - 1) is None
        )
        gone = presence.expire_away(str(room_id), str(host.user_id), DEADLINE)

        assert gone is not None
        assert (gone.user_id, gone.user_name, gone.is_host) == (
            host.user_id,
            "host",
            True,
        )
        assert _names(room_id) == ["guest"]
        assert presence.expire_away(str(room_id), str(host.user_id), DEADLINE) is None
        assert presence.expired_away(float("inf")) == []
        # 掃除された後のトークンでは戻れない。
        assert presence.resume(room_id, host.token, "conn-9") is None

    def test_the_away_mark_of_a_closed_room_is_just_dropped(self):
        """ルームごと閉じていた離席者は、印だけを消す（退室させる人はいない）。"""
        room_id = _room()
        member = _enter(room_id)
        presence.mark_away(room_id, member.user_id, "conn-1", DEADLINE)
        presence.close_room(room_id)

        assert presence.expire_away(str(room_id), str(member.user_id), DEADLINE) is None
        assert presence.expired_away(float("inf")) == []

    def test_a_resume_racing_the_sweep_wins_or_loses_as_a_whole(self, monkeypatch):
        """掃除が読んでから消すまでの間に戻ってきたら、掃除はやり直して何もしない。"""
        room_id = _room()
        member = _enter(room_id)
        presence.mark_away(room_id, member.user_id, "conn-1", DEADLINE)
        pipeline_class = type(presence._client().pipeline())
        original = pipeline_class.multi
        interrupted = []

        def multi(self):
            if not interrupted:
                interrupted.append(1)
                assert presence.resume(room_id, member.token, "conn-9") is not None
            return original(self)

        monkeypatch.setattr(pipeline_class, "multi", multi)

        assert presence.expire_away(str(room_id), str(member.user_id), DEADLINE) is None
        assert presence.count_members(room_id) == 1
        assert presence.expired_away(float("inf")) == []


class TestPlayback:
    """再生状態（タイムライン）の読み書き。書くのは判定の結果だけで、競合したら新しい状態からやり直す。"""

    def test_a_room_has_no_playback_until_it_is_started(self):
        """最初の操作が届くまで、再生状態は無い（時刻は返す）。"""
        state, now_ms = presence.read_playback(_room())

        assert state is None
        assert now_ms > 0

    def test_a_room_started_from_a_bookmark_has_its_playback_before_anyone_enters(
        self,
    ):
        """``start_playback`` で始めた状態（常設ルームの「続きから」）を、最初の操作がそのまま読む。"""
        room_id = _room()
        presence.start_playback(room_id, _playing(1))
        seen = []

        def step(state, now_ms, is_host):
            seen.append(state)
            return Outcome(Status.NOOP, state)

        presence.update_playback(room_id, uuid.uuid4(), step)

        assert seen == [_playing(1)]
        assert presence.read_playback(room_id)[0] == _playing(1)

    def test_playback_stored_by_the_previous_release_is_read_and_carried_on(self):
        """前の版が書いた ``changed`` 付きの状態も読んで続ける（デプロイの途中は新旧の Pod が並ぶ）。"""
        room_id = _room()
        raw = json.dumps({**asdict(_playing(4)), "changed": 1000})
        presence._client().set(presence._playback(room_id), raw)

        assert presence.read_playback(room_id)[0] == _playing(4)
        outcome, _, _ = presence.update_playback(
            room_id,
            uuid.uuid4(),
            lambda state, *_: Outcome(
                Status.APPLIED, _playing(state.rev + 1), store=True
            ),
        )
        assert outcome.state == _playing(5)
        assert presence.read_playback(room_id)[0] == _playing(5)

    def test_update_playback_tells_the_step_who_the_host_is_and_stores_the_result(
        self,
    ):
        """判定には今の状態 · サーバー時刻 · ホストかを渡し、``store`` の結果を保存する。"""
        room_id = _room()
        host, guest = _member(room_id, is_host=True), _member(room_id)
        presence.add_member(host)
        presence.add_member(guest)
        seen = []

        def step(state, now_ms, is_host):
            seen.append((state, is_host))
            return Outcome(
                Status.APPLIED, _playing((state.rev if state else 0) + 1), store=True
            )

        first, now_ms, by_host = presence.update_playback(room_id, host.user_id, step)
        second, _, by_guest = presence.update_playback(room_id, guest.user_id, step)

        assert (by_host, by_guest) == (True, False)
        assert seen == [(None, True), (_playing(1), False)]
        assert (first.state.rev, second.state.rev) == (1, 2)
        assert presence.read_playback(room_id)[0] == _playing(2)
        # 時刻は Redis の TIME（read_playback と同じ時計）。
        assert abs(presence.read_playback(room_id)[1] - now_ms) < 60_000

    def test_update_playback_leaves_the_state_alone_unless_told_to_store(self):
        """``store`` の無い結果（``NOOP`` など）は、状態を書き換えない。"""
        room_id = _room()
        _apply(room_id, _playing())

        presence.update_playback(
            room_id, uuid.uuid4(), lambda *_: Outcome(Status.NOOP, _playing(9))
        )

        assert presence.read_playback(room_id)[0] == _playing(1)

    def test_update_playback_retries_when_another_operation_gets_in_first(self):
        """読んでから書くまでに別の操作が入ったら、新しい状態からやり直す（rev が飛ばない）。"""
        room_id = _room()
        calls = []

        def step(state, now_ms, is_host):
            calls.append(state)
            if len(calls) == 1:
                # 判定している間に、別の接続の操作が先に書いた。
                presence._client().set(presence._playback(room_id), _playing(7).dumps())
            return Outcome(
                Status.APPLIED, _playing((state.rev if state else 0) + 1), store=True
            )

        outcome, _, _ = presence.update_playback(room_id, uuid.uuid4(), step)

        assert calls == [None, _playing(7)]
        assert outcome.state.rev == 8
        assert presence.read_playback(room_id)[0] == _playing(8)

    def test_update_playback_does_not_leave_a_state_behind_a_room_closed_meanwhile(
        self,
    ):
        """初めての操作を判定している間にルームが閉じられたら、閉じたルームに再生状態を書かない。"""
        room_id = _room()

        def step(state, now_ms, is_host):
            # 判定している間に、別の接続がルームを閉じた（まだ無い :playback の DEL は何も変えない）。
            presence.close_room(room_id)
            return Outcome(Status.APPLIED, _playing(), store=True)

        with pytest.raises(RoomLostError):
            presence.update_playback(room_id, uuid.uuid4(), step)

        assert not presence._client().exists(presence._playback(room_id))

    def test_update_playback_in_a_lost_room_raises(self):
        """目印の無いルームへの操作は ``RoomLostError``（状態を作り直さない）。"""
        room_id = uuid.uuid4()

        with pytest.raises(RoomLostError):
            presence.update_playback(
                room_id, uuid.uuid4(), lambda *_: Outcome(Status.NOOP, None)
            )

        assert presence.read_playback(room_id)[0] is None


class TestReactionCounts:
    """ルームごとのリアクション数 · エフェクト数。ルームが閉じるまで、日付と種類ごとに数えておく。"""

    def test_reactions_and_effects_are_counted_by_day_and_kind(self):
        """押された数を ``(日付, 種類)`` ごとに足す。リアクションとエフェクト、ルームどうしは混ざらない。"""
        room_id, other = _room(), _room()
        for day, kind in [(DAY, "S"), (DAY, "S"), (NEXT_DAY, "S"), (DAY, "G")]:
            presence.count_reaction(room_id, day, kind)
        presence.count_effect(room_id, DAY, "fireworks")

        assert presence.reaction_counts(room_id) == {
            (DAY, "S"): 2,
            (NEXT_DAY, "S"): 1,
            (DAY, "G"): 1,
        }
        assert presence.effect_counts(room_id) == {(DAY, "fireworks"): 1}
        assert presence.reaction_counts(other) == {}
        assert presence.effect_counts(other) == {}

    @pytest.mark.parametrize(
        "count",
        [
            pytest.param(
                lambda room_id: presence.count_reaction(room_id, DAY, "S"),
                id="reaction",
            ),
            pytest.param(
                lambda room_id: presence.count_effect(room_id, DAY, "fireworks"),
                id="effect",
            ),
        ],
    )
    def test_a_closed_room_is_not_counted(self, count):
        """閉じたルーム · 無いルームの数は足さず、キーも作らない。

        閉じたルームのキーは誰も消さない（72 時間残る）ので、作り直させると、閉じたルームへ送り続けるだけで
        Redis を埋められる。
        """
        closed, unknown = _room(), uuid.uuid4()
        presence.close_room(closed)

        for room_id in (closed, unknown):
            count(room_id)

            assert _room_keys(room_id) == {}


class TestRoomCreations:
    """接続元ごとのルームを作った回数。最初の 1 回から窓の長さだけ数え、窓が過ぎたら数え直す。"""

    def test_creations_are_counted_per_client_up_to_the_limit(self):
        """上限までは通し、超えた分は断る（断った分も数える）。接続元どうしは混ざらない。"""
        taken = [presence.take_creation("203.0.113.7", 2, 60) for _ in range(4)]

        assert taken == [True, True, False, False]
        assert presence.take_creation("198.51.100.1", 2, 60) is True

    def test_the_count_lasts_for_the_window_from_the_first_creation(self):
        """期限は最初に数えたときに 1 度だけ付ける（数えるたびに延ばすと、作り続ける限り数え直されない）。"""
        client = presence._client()
        presence.take_creation("203.0.113.7", 2, 60)
        client.expire(presence._creations("203.0.113.7"), 30)

        presence.take_creation("203.0.113.7", 2, 60)

        assert 0 < client.ttl(presence._creations("203.0.113.7")) <= 30

    def test_a_new_window_starts_over(self):
        presence.take_creation("203.0.113.7", 1, 60)
        presence._client().delete(presence._creations("203.0.113.7"))

        assert presence.take_creation("203.0.113.7", 1, 60) is True


class TestExpiry:
    """どのキーにも期限を付け、閉じ損ねたルームのキーが Redis に残り続けないようにする。"""

    @pytest.mark.parametrize(
        "start",
        [
            pytest.param(_apply, id="by-an-operation"),
            pytest.param(presence.start_playback, id="from-a-bookmark"),
        ],
    )
    def test_every_key_expires(self, start):
        """ルームの 6 つのキーと、全ルーム共通の離席者の一覧の、どれにも期限がある。

        再生状態は、操作で書いたときも「続きから」で始めたときも期限を付ける。
        """
        room_id = _room()
        host = _member(room_id, is_host=True)
        presence.add_member(host, "conn-1")
        presence.set_part_id(room_id, "2")
        presence.count_reaction(room_id, DAY, "S")
        presence.count_effect(room_id, DAY, "fireworks")
        start(room_id, _playing())
        assert presence.mark_away(room_id, host.user_id, "conn-1", DEADLINE)

        keys = _room_keys(room_id)

        assert set(keys) == ROOM_KEYS
        client = presence._client()
        for key in [*keys.values(), presence.AWAY]:
            assert 0 < client.ttl(key) <= ROOM_TTL, key

    def test_the_keys_outlive_the_room(self):
        """期限は、ルームの寿命（作成から 24 時間 · 毎時の cron で閉じる）より長い。"""
        assert ROOM_TTL > (DEFAULT_MAX_AGE_HOURS + 1) * 60 * 60

    @pytest.mark.parametrize(
        "write",
        [
            pytest.param(lambda room_id: presence.set_part_id(room_id, "2"), id="part"),
            pytest.param(
                lambda room_id: presence.add_member(_member(room_id)), id="member"
            ),
        ],
    )
    def test_a_write_after_closing_does_not_leave_a_key_forever(self, write):
        """閉じた後に届いた書き込みで作り直されたキーにも期限があり、ルームは戻らない。"""
        room_id = _room()
        presence.close_room(room_id)

        write(room_id)

        keys = _room_keys(room_id)
        assert keys
        for key in keys.values():
            assert presence._client().ttl(key) > 0, key
        assert presence.room_exists(room_id) is False


class TestClient:
    """Redis の接続は、設定から 1 回だけ作ってプロセスで使い回す。"""

    def test_the_client_is_built_once_from_the_settings(self, monkeypatch, settings):
        """``PRESENCE_REDIS_URL`` の宛先と、応答しない Redis で塞がない時間切れで作る。"""
        settings.PRESENCE_REDIS_URL = "redis://presence.invalid:6380/2"
        monkeypatch.setattr(presence, "_redis", None)

        client = presence._client()

        assert isinstance(client, redis.Redis)
        kwargs = client.connection_pool.connection_kwargs
        assert (kwargs["host"], kwargs["port"], kwargs["db"]) == (
            "presence.invalid",
            6380,
            2,
        )
        assert kwargs["socket_timeout"] == presence.SOCKET_TIMEOUT_SECONDS
        assert kwargs["socket_connect_timeout"] == presence.SOCKET_TIMEOUT_SECONDS
        assert presence._client() is client
