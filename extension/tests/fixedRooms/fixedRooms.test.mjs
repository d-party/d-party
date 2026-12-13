// 常設ルームの domain（覚えておく一覧 · 状態の文言）。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_VISITED_FIXED_ROOMS,
  cleanFixedRoomName,
  describeFixedRoom,
  readVisited,
  rememberVisit,
} from "../../src/domain/fixedRooms.ts";

const CODE = "abcdefghijkl";
const option = (fields) => ({
  code: CODE,
  name: "金曜アニメ会",
  icon: "FaMoon",
  state: "idle",
  members: 0,
  loadByOwnerOnly: false,
  bookmark: null,
  owned: false,
  visitedAt: 0,
  ...fields,
});

test("覚えるのはコードと時刻だけで、前の版が書いた名前は読み捨てる", () => {
  const stored = [
    { code: CODE, name: "金曜アニメ会", at: 2 },
    { code: "short", at: 1 },
    { code: "mnopqrstuvwx", at: Number.NaN },
    "broken",
  ];

  assert.deepEqual(readVisited(stored), [{ code: CODE, at: 2 }]);
  assert.deepEqual(readVisited("broken"), []);
});

test("入り直した常設ルームは先頭に移り、数の上限を超えた分は古い方から落ちる", () => {
  const visited = Array.from({ length: MAX_VISITED_FIXED_ROOMS }, (_, i) => ({
    code: `room${String(i).padStart(8, "0")}`,
    at: i,
  }));

  const again = rememberVisit(visited, visited[3].code, 100);
  const added = rememberVisit(visited, CODE, 100);

  assert.deepEqual(again[0], { code: visited[3].code, at: 100 });
  assert.equal(again.length, MAX_VISITED_FIXED_ROOMS);
  assert.deepEqual(added[0], { code: CODE, at: 100 });
  assert.equal(added.length, MAX_VISITED_FIXED_ROOMS);
  assert.ok(!added.some((row) => row.code === visited.at(-1).code));
});

test("見ている人がいるときだけ、視聴中として出す", () => {
  const bookmark = { title: "月面喫茶 第1話", service: "dmm-tv" };

  assert.deepEqual(
    describeFixedRoom(option({ state: "live", members: 2, bookmark })),
    { text: "2人が視聴中：月面喫茶 第1話", watching: true },
  );
  // 「続きから」で始まったばかりの集まりは、続いていてもまだ誰もいない。
  assert.deepEqual(
    describeFixedRoom(option({ state: "live", members: 0, bookmark })),
    { text: "まだ誰もいません：月面喫茶 第1話", watching: false },
  );
  assert.deepEqual(describeFixedRoom(option({ state: "idle", bookmark })), {
    text: "前回：月面喫茶 第1話",
    watching: false,
  });
  assert.deepEqual(describeFixedRoom(option({ state: "empty" })), {
    text: "何も読み込まれていません",
    watching: false,
  });
});

test("名前は前後の空白を除いて 1〜30 文字で、制御文字 · 書式文字 · 組の無いサロゲートを含まない（backend の clean_name と同じ）", () => {
  assert.equal(cleanFixedRoomName("  金曜アニメ会 "), "金曜アニメ会");
  assert.equal(cleanFixedRoomName("a".repeat(30)), "a".repeat(30));
  // コードポイントで数えるので、組になったサロゲート（絵文字）は 1 文字。
  assert.equal(cleanFixedRoomName("😀".repeat(30)), "😀".repeat(30));
  for (const bad of [
    "a".repeat(31),
    "",
    "   ",
    "改行\nあり",
    "向き\u202eを変える",
    "組の無い\ud800サロゲート",
    "\udfff",
  ]) {
    assert.equal(cleanFixedRoomName(bad), null, JSON.stringify(bad));
  }
});
