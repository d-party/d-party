// 常設ルームの API の口（`infrastructure/api/fixedRooms.ts`）。backend へは `fetch` を差し替えて確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fetchFixedRoomOptions,
  loadTargetFor,
  reissueFixedRoomCode,
  clearFixedRoomBookmark,
  updateFixedRoom,
} from "../../src/infrastructure/api/fixedRooms.ts";

const KEY = "k".repeat(43);
const CODE = "abcdefghijkl";
const OTHER = "mnopqrstuvwx";

/** `chrome.storage.sync` と `fetch` の偽物。`calls` に呼んだ URL · メソッド · 鍵のヘッダー · 本文が残る。 */
function fake(t, { stored = {}, respond }) {
  const calls = [];
  const previous = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  globalThis.chrome = {
    storage: {
      sync: {
        get: async (key) => (key in stored ? { [key]: stored[key] } : {}),
      },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      path: new URL(url).pathname + new URL(url).search,
      method: init.method,
      key: new Headers(init.headers).get("X-Owner-Key"),
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status, data } = respond(call);
    return new Response(data === undefined ? null : JSON.stringify(data), {
      status,
    });
  };
  t.after(() => Object.assign(globalThis, previous));
  return calls;
}

const room = (code, fields = {}) => ({
  code,
  name: code,
  icon: "FaCouch",
  state: "empty",
  members: 0,
  load_by_owner_only: false,
  bookmark: null,
  ...fields,
});

test("鍵は、自分がオーナーの常設ルームへ読み込むときだけ付ける", async (t) => {
  fake(t, {
    stored: { fixed_room_owner_key: KEY },
    respond: () => ({ status: 500 }),
  });

  assert.deepEqual(await loadTargetFor({ code: CODE, owned: true }), {
    code: CODE,
    ownerKey: KEY,
  });
  assert.deepEqual(await loadTargetFor({ code: OTHER, owned: false }), {
    code: OTHER,
  });
});

test("一覧は 1 つのリソースから引く（鍵だけならオーナーのもの、コードなら入ったことのあるもの）", async (t) => {
  const calls = fake(t, {
    stored: {
      fixed_room_owner_key: KEY,
      fixed_rooms_visited: [
        { code: OTHER, at: 5 },
        { code: CODE, at: 9 },
      ],
    },
    respond: ({ key }) => ({
      status: 200,
      // オーナーのものは、入ったことのある一覧にも入っていることがある。
      data: { data: key ? [room(CODE)] : [room(OTHER), room(CODE)] },
    }),
  });

  const options = await fetchFixedRoomOptions();

  assert.deepEqual(
    calls.map((call) => [call.method, call.path, call.key]).sort(),
    [
      ["GET", "/api/v1/fixed-rooms", KEY],
      ["GET", `/api/v1/fixed-rooms?code=${OTHER}&code=${CODE}`, null],
    ].sort(),
  );
  // 最後に使った順。オーナーのものは 1 回だけ出る。
  assert.deepEqual(
    options.map((option) => [option.code, option.owned, option.visitedAt]),
    [
      [CODE, true, 9],
      [OTHER, false, 5],
    ],
  );
});

test("取れなければ null、鍵も覚えている常設ルームも無ければ取りに行かない", async (t) => {
  const failing = fake(t, {
    stored: { fixed_room_owner_key: KEY },
    respond: () => ({ status: 503 }),
  });
  assert.equal(await fetchFixedRoomOptions(), null);
  assert.equal(failing.length, 1);

  const idle = fake(t, { respond: () => ({ status: 500 }) });
  assert.deepEqual(await fetchFixedRoomOptions(), []);
  assert.equal(idle.length, 0);
});

test("オーナーの操作は、リソースとメソッドで表す", async (t) => {
  const calls = fake(t, {
    stored: { fixed_room_owner_key: KEY },
    respond: ({ method, path }) => ({
      status: method === "DELETE" ? 204 : path.endsWith("/codes") ? 201 : 200,
      data: method === "DELETE" ? undefined : room(CODE),
    }),
  });

  assert.equal(await updateFixedRoom(CODE, { loadByOwnerOnly: true }), true);
  assert.equal(await updateFixedRoom(CODE, { name: "新しい名前" }), true);
  assert.equal(await clearFixedRoomBookmark(CODE), true);
  assert.equal(await reissueFixedRoomCode(CODE), true);

  assert.deepEqual(
    calls.map((call) => [call.method, call.path, call.key, call.body]),
    [
      [
        "PATCH",
        `/api/v1/fixed-rooms/${CODE}`,
        KEY,
        { load_by_owner_only: true },
      ],
      ["PATCH", `/api/v1/fixed-rooms/${CODE}`, KEY, { name: "新しい名前" }],
      ["DELETE", `/api/v1/fixed-rooms/${CODE}/bookmark`, KEY, undefined],
      ["POST", `/api/v1/fixed-rooms/${CODE}/codes`, KEY, undefined],
    ],
  );
});

test("鍵が無ければ、オーナーの操作は送らずに失敗にする", async (t) => {
  const calls = fake(t, { respond: () => ({ status: 200 }) });

  assert.equal(await reissueFixedRoomCode(CODE), false);
  assert.equal(calls.length, 0);
});
