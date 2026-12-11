import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeStats,
  PERSONAL_STATS_STORAGE_KEY,
  totalEffects,
} from "../../src/domain/personalStats.ts";
import { ChromePersonalStatsRepository } from "../../src/infrastructure/storage/ChromePersonalStatsRepository.ts";

test("旧データや不正なエフェクトの回数を補正し、既存の実績を保つ", () => {
  const old = normalizeStats({ roomsCreated: 3, reactionsByType: { fav: 4 } });
  assert.equal(old.roomsCreated, 3);
  assert.equal(old.reactionsByType.fav, 4);
  assert.equal(totalEffects(old), 0);

  const stats = normalizeStats({
    effectsByType: { fireworks: 3, clap: -1, party: "2", cracker: Infinity },
  });
  assert.equal(totalEffects(stats), 3);
  assert.equal(stats.effectsByType.clap, 0);
  assert.equal(stats.effectsByType.party, 0);
  assert.equal(stats.effectsByType.cracker, 0);
});

test("エフェクトの回数を保存し、リセットする", async (t) => {
  let stored = { roomsCreated: 2, reactionsByType: { fav: 5 } };
  const previousChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      sync: {
        get: async () => ({ [PERSONAL_STATS_STORAGE_KEY]: stored }),
        set: async (value) => {
          stored = structuredClone(value[PERSONAL_STATS_STORAGE_KEY]);
        },
      },
    },
  };
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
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
  assert.equal(totalEffects(stats), 3);

  await repo.reset();
  assert.equal(totalEffects(await repo.getAll()), 0);
});
