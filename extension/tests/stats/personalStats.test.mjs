// 個人の実績（chrome.storage.sync）の読み書き。同期のテストとは別に、node --test で走る。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeStats,
  PERSONAL_EFFECT_STATS_STORAGE_KEY,
  PERSONAL_STATS_STORAGE_KEY,
  statsFromStorage,
  totalEffects,
} from "../../src/domain/personalStats.ts";
import { ChromePersonalStatsRepository } from "../../src/infrastructure/storage/ChromePersonalStatsRepository.ts";

/**
 * `chrome.storage.sync` の get / set だけを持つ偽物。`items` が保存されている中身で、`items.writes` に
 * set のたびに書いたキーを残す。
 */
function fakeSyncStorage(t, initial) {
  const items = structuredClone(initial);
  const writes = [];
  Object.defineProperty(items, "writes", { value: writes, enumerable: false });
  const previousChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      sync: {
        get: async (keys) =>
          Object.fromEntries(
            keys
              .filter((k) => k in items)
              .map((k) => [k, structuredClone(items[k])]),
          ),
        set: async (values) => {
          writes.push(Object.keys(values).sort());
          Object.assign(items, structuredClone(values));
        },
      },
    },
  };
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  });
  return items;
}

test("旧データや不正なエフェクトの回数を補正し、既存の実績を保つ", () => {
  // エフェクトを数える前の版が保存したもの（エフェクトのキーが無い）。
  const old = statsFromStorage({
    [PERSONAL_STATS_STORAGE_KEY]: {
      roomsCreated: 3,
      reactionsByType: { fav: 4 },
    },
  });
  assert.equal(old.roomsCreated, 3);
  assert.equal(old.reactionsByType.fav, 4);
  assert.equal(totalEffects(old), 0);

  const stats = normalizeStats(
    {},
    { fireworks: 3, clap: -1, party: "2", cracker: Infinity, unknown: 5 },
  );
  assert.equal(totalEffects(stats), 3);
  assert.equal(stats.effectsByType.clap, 0);
  assert.equal(stats.effectsByType.party, 0);
  assert.equal(stats.effectsByType.cracker, 0);
});

test("エフェクトの回数を別のキーに保存し、リセットする", async (t) => {
  const items = fakeSyncStorage(t, {
    [PERSONAL_STATS_STORAGE_KEY]: {
      roomsCreated: 2,
      reactionsByType: { fav: 5 },
    },
  });

  const repo = new ChromePersonalStatsRepository();
  await Promise.all([
    repo.incrementEffect("fireworks"),
    repo.incrementEffect("fireworks"),
    repo.incrementEffect("clap"),
  ]);
  const stats = await repo.getAll();
  assert.equal(stats.roomsCreated, 2);
  assert.equal(stats.reactionsByType.fav, 5);
  assert.equal(stats.effectsByType.fireworks, 2);
  assert.equal(stats.effectsByType.clap, 1);
  // personal_stats は旧版の知っている形のまま（エフェクトの数を持たない）。
  assert.equal("effectsByType" in items[PERSONAL_STATS_STORAGE_KEY], false);
  assert.equal(items[PERSONAL_EFFECT_STATS_STORAGE_KEY].byType.fireworks, 2);
  assert.equal(
    items[PERSONAL_EFFECT_STATS_STORAGE_KEY].since,
    items[PERSONAL_STATS_STORAGE_KEY].since,
  );

  await repo.reset();
  const reset = await repo.getAll();
  assert.equal(totalEffects(reset), 0);
  assert.equal(reset.roomsCreated, 0);
});

test("同期している別の端末の旧版が personal_stats を書き戻しても、エフェクトの数は残る", async (t) => {
  const items = fakeSyncStorage(t, {});
  const repo = new ChromePersonalStatsRepository();
  await repo.incrementEffect("missile");
  await repo.incrementReaction("smile");

  // 旧版は personal_stats を、知っている項目だけで書き戻す（リアクションを 1 つ数えた）。
  const { roomsCreated, roomsJoined, reactionsByType, connectionMs, since } =
    items[PERSONAL_STATS_STORAGE_KEY];
  items[PERSONAL_STATS_STORAGE_KEY] = {
    roomsCreated,
    roomsJoined,
    reactionsByType: { ...reactionsByType, smile: reactionsByType.smile + 1 },
    connectionMs,
    since,
  };

  const stats = await repo.getAll();
  assert.equal(stats.reactionsByType.smile, 2);
  assert.equal(stats.effectsByType.missile, 1);
});

test("同期している別の端末の旧版がリセットしたら、エフェクトの数も 0 から数え直す", async (t) => {
  const items = fakeSyncStorage(t, {});
  const repo = new ChromePersonalStatsRepository();
  await repo.incrementEffect("clap");
  await repo.incrementEffect("clap");

  // 旧版のリセットは personal_stats だけを空に戻す（since も null）。
  items[PERSONAL_STATS_STORAGE_KEY] = {
    roomsCreated: 0,
    roomsJoined: 0,
    reactionsByType: {
      fav: 0,
      thumbs_up: 0,
      smile: 0,
      cry: 0,
      middle_finger: 0,
    },
    connectionMs: 0,
    since: null,
  };
  assert.equal(totalEffects(await repo.getAll()), 0);

  // その後に数えた分だけになる。
  await repo.incrementEffect("party");
  const stats = await repo.getAll();
  assert.equal(stats.effectsByType.clap, 0);
  assert.equal(stats.effectsByType.party, 1);
  assert.notEqual(stats.since, null);
});

test("書くのは値が変わったキーだけ", async (t) => {
  const items = fakeSyncStorage(t, {});
  const repo = new ChromePersonalStatsRepository();

  // 最初の 1 回は計測の開始（since）が両方のキーに入る。
  await repo.incrementReaction("fav");
  await repo.incrementEffect("missile");
  await repo.incrementRoomsJoined();
  await repo.addConnectionMs(1000);
  assert.deepEqual(items.writes, [
    [PERSONAL_EFFECT_STATS_STORAGE_KEY, PERSONAL_STATS_STORAGE_KEY].sort(),
    [PERSONAL_EFFECT_STATS_STORAGE_KEY],
    [PERSONAL_STATS_STORAGE_KEY],
    [PERSONAL_STATS_STORAGE_KEY],
  ]);
});
