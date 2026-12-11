/**
 * 100 人のルームのシミュレーション。回線の遅れ · 時計のずれ · 端末の遅さが 1 人ずつ違う参加者を、
 * 本物の `RoomSession` で動かし、次を確かめる。
 *
 * - 操作がループしない: サーバーへ届く操作は、利用者が実際に操作した回数だけ
 * - 配信は人数に比例する: 1 つの操作は、ほかの 99 人へ 1 回ずつ（人数の 2 乗にならない）
 * - 全員が同じ位置へ落ち着く
 * - backend の流量の上限（`throttle.py`）に、誰も当たらない
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { World } from "./harness.mjs";

const GUESTS = 99;
/**
 * 揃ったとみなす幅（秒）。合わせ直しの閾値（0.5 秒）に、時計の見積もりの誤差を足したもの。
 * 上りと下りの遅れが違う回線では、その差の半分までサーバー時刻を読み違える（遅い回線の人で
 * 0.25 秒ほど）。これは回線だけでは測れないので、それ以上は詰めない。
 */
const TOLERANCE = 1.0;
/** 乱数の種。`SYNC_SEED=7 pnpm test` で変えて、別の並びでも確かめられる。 */
const SEED = Number(process.env.SYNC_SEED ?? 20261210);

/** 1 人ずつ条件の違う参加者。5 人に 1 人は、回線も端末もかなり遅い。 */
function variedGuest(world, index, player = {}) {
  const slow = index % 5 === 0;
  return world.client(`guest${index}`, {
    net: {
      up: slow ? world.between(300, 800) : world.between(20, 150),
      down: slow ? world.between(300, 800) : world.between(20, 150),
    },
    player: {
      applyDelay: slow ? world.between(500, 3000) : world.between(0, 200),
      seekCost: slow ? world.between(800, 2500) : world.between(50, 400),
      eventDelay: slow ? world.between(100, 600) : world.between(1, 30),
      loadTime: slow ? world.between(2000, 5000) : world.between(300, 1500),
      ...player,
    },
  });
}

async function bigRoom(t, { player = {}, world: options } = {}) {
  const world = new World(t, { seed: SEED, ...options });
  const host = world.client("host", { player: { time: 60, ...player } });
  host.create();
  await world.advance(1000);
  const guests = [];
  for (let i = 1; i <= GUESTS; i += 1) {
    const guest = variedGuest(world, i, player);
    guest.join();
    guests.push(guest);
    // 入室は数十ミリ秒おきに続く。
    await world.advance(30);
  }
  await world.advance(5000);
  host.player.userPlay();
  await world.advance(15_000);
  return { world, host, guests };
}

/** 利用者の操作 1 つにつき、送り主以外の全員へ 1 回ずつ配られているか。 */
function assertLinear(world, operation, times) {
  assert.equal(
    world.server.countSent("video_operation", operation),
    times * GUESTS,
    `${operation} の配信`,
  );
}

test("100 人: 入室と最初の再生で、全員がホストの位置に揃う", async (t) => {
  const { world, host, guests } = await bigRoom(t);

  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assert.deepEqual(host.operations(), ["playing"]);
  assert.equal(world.operations().length, 1);
  assertLinear(world, "playing", 1);
  // 入室でホストへの問い合わせは飛ばない（以前は 99 往復）。
  assert.equal(world.server.countSent("sync_request"), 0);
  assert.equal(world.server.countSent("sync_response"), 0);
  assert.deepEqual(world.server.throttled, []);
  assert.equal(guests.length, GUESTS);
});

test("100 人: 操作がループせず、配信は人数に比例する", async (t) => {
  const { world, host, guests } = await bigRoom(t);

  guests[10].player.userPause();
  await world.advance(8000);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);

  guests[42].player.userSeek(600);
  await world.advance(1000);
  host.player.userPlay();
  await world.advance(12_000);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);

  guests[77].player.userRate(1.5);
  await world.advance(10_000);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);

  // サーバーへ届いた操作は、利用者が操作した 5 回だけ（最初の再生を含む）。
  assert.deepEqual(
    world.operations().map((entry) => entry.operation),
    ["playing", "pause", "seek", "playing", "ratechange"],
  );
  assertLinear(world, "playing", 2);
  assertLinear(world, "pause", 1);
  assertLinear(world, "seek", 1);
  assertLinear(world, "ratechange", 1);
  // 操作の通知も、受け付けられた操作の分だけ。
  assert.equal(world.server.countSent("operation_notification"), 5 * GUESTS);
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: 10 人が同時に別々の操作をしても、揃う", async (t) => {
  const { world, guests } = await bigRoom(t);
  const before = world.operations().length;

  for (let i = 0; i < 10; i += 1) {
    const player = guests[i * 9].player;
    if (i % 3 === 0) player.userPause();
    else if (i % 3 === 1) player.userSeek(100 + i * 50);
    else player.userRate(i % 2 === 0 ? 1.25 : 2);
  }
  await world.advance(25_000);

  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  // 10 人の操作が 1 回ずつ。行き違いを直すための送り直しや、反響は無い。
  assert.equal(world.operations().length - before, 10);
  assert.deepEqual(world.server.throttled, []);
});

/**
 * 100 人がばらばらの時刻にばらばらの操作を `ms` の間続ける。`during(elapsed)` は途中で起こすこと
 * （サーバーの入れ替えなど）。利用者の操作の回数を返す。
 */
async function chaos(world, everyone, ms, during = () => {}) {
  let userActions = 0;
  const start = Date.now();
  while (Date.now() - start < ms) {
    during(Date.now() - start);
    const { player } = everyone[Math.floor(world.random() * everyone.length)];
    const roll = world.random();
    if (roll < 0.3) {
      if (player.paused) player.userPlay();
      else player.userPause();
      userActions += 1;
    } else if (roll < 0.7) {
      // 終わりまで再生しない所へ（見終えた知らせは利用者の操作ではないので、数が合わなくなる）。
      player.userSeek(world.between(0, 1000));
      userActions += 1;
    } else if (roll < 0.85) {
      player.userRate([1, 1.25, 1.5, 2][Math.floor(world.random() * 4)]);
      userActions += 1;
    } else {
      // 利用者の操作ではない: 読み込みが詰まる。
      player.stall(world.between(500, 4000));
    }
    await world.advance(world.between(200, 1500));
  }
  return userActions;
}

/** 操作をやめた後、落ち着いてから 30 秒間なにも流れず、全員が揃っているか。 */
async function assertQuietAndInSync(world, before, userActions) {
  await world.advance(30_000);
  const settled = world.operations().length;
  await world.advance(30_000);

  // 何もしない 30 秒の間、操作はひとつも流れない（反響が反響を呼ぶループが無い）。
  assert.equal(world.operations().length, settled);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  // 流れた操作は、利用者の操作の数を超えない（反響 · 送り直し · 合わせ直しで増えない）。
  const sent = settled - before;
  assert.ok(
    sent <= userActions,
    `操作 ${sent} 件 / 利用者の操作 ${userActions} 回`,
  );
  assert.deepEqual(world.server.throttled, []);
}

test("100 人: ばらばらの操作が 1 分続いても、操作をやめたら何も流れなくなり、全員が揃う", async (t) => {
  // ループしないことの本質: 利用者が操作をやめたら、ルームに流れる操作も止まる。
  const { world, host, guests } = await bigRoom(t);
  const before = world.operations().length;

  const userActions = await chaos(world, [host, ...guests], 60_000);

  await assertQuietAndInSync(world, before, userActions);
});

test("100 人: サーバーが遅く、途中で Pod が入れ替わっても、操作をやめたら何も流れなくなり、全員が揃う", async (t) => {
  const { world, host, guests } = await bigRoom(t);
  const before = world.operations().length;
  // 1 件の処理に 0〜2 秒かかる時間帯が続く。
  world.serverDelay = () => world.between(0, 2000);
  let restarted = false;

  const userActions = await chaos(
    world,
    [host, ...guests],
    60_000,
    (elapsed) => {
      if (!restarted && elapsed >= 30_000) {
        restarted = true;
        world.server.restart();
      }
    },
  );
  world.serverDelay = () => 1;

  assert.ok(restarted);
  await assertQuietAndInSync(world, before, userActions);
  assert.equal(world.server.members.size, GUESTS + 1);
  assert.equal(host.session.isHost, true);
});

test("100 人: サーバーの処理が遅い間に操作が重なっても、揃う", async (t) => {
  const { world, host, guests } = await bigRoom(t);
  // 1 件の処理に 0〜3 秒かかる（Redis や DB が詰まっている）。
  world.serverDelay = () => world.between(0, 3000);
  const before = world.operations().length;

  host.player.userPause();
  await world.advance(700);
  guests[3].player.userSeek(900);
  await world.advance(700);
  guests[50].player.userRate(1.5);
  await world.advance(40_000);

  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assert.equal(world.operations().length - before, 3);
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: Pod の入れ替えで全員が切れても、何も送らずに戻る", async (t) => {
  const { world, host, guests } = await bigRoom(t);
  const before = world.operations().length;
  const received = world.server.received.length;

  world.server.restart();
  await world.advance(40_000);

  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assert.equal(world.server.members.size, GUESTS + 1);
  assert.equal(host.session.isHost, true);
  assert.equal(world.operations().length, before);
  // 戻るのに要るのは、1 人につき join 1 回と時計合わせの ping だけ。ホストへの問い合わせは無い。
  assert.equal(world.server.countSent("sync_request"), 0);
  const rejoin = world.server.received.slice(received);
  const joins = rejoin.filter(({ message }) => message.action === "join");
  assert.equal(joins.length, GUESTS + 1);
  assert.equal(world.server.countSent("video_operation", "loaded"), 0);
  assert.deepEqual(world.server.throttled, []);
  assert.ok(guests.every((guest) => guest.statuses.at(-1) === "connected"));
});

test("100 人: dアニメストアの「次の話」で、全員が同じ話へ移る", async (t) => {
  const { world, guests } = await bigRoom(t, {
    player: { hints: true, autoplay: true },
  });

  guests[5].clickNext();
  await world.advance(40_000);

  assert.equal(world.server.state.part_id, "2");
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assertLinear(world, "next", 1);
  // loaded は移り終えた人が送るが、ルームを移して配られるのは最初の 1 件だけ。
  assertLinear(world, "loaded", 1);
  assert.ok(world.clients.every((client) => client.reloads.length === 0));
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: DMM TV で誰かが別の話を選んだら、全員がそこへ移る", async (t) => {
  const { world, guests } = await bigRoom(t, {
    player: { router: true, autoplay: true },
  });

  guests[8].player.userNavigate("12");
  await world.advance(40_000);

  assert.equal(world.server.state.part_id, "12");
  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assertLinear(world, "loaded", 1);
  assert.ok(world.clients.every((client) => client.reloads.length === 0));
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: 最後まで再生して全員が次の話へ進んでも、1 回の切り替えで済む", async (t) => {
  const { world } = await bigRoom(t, {
    player: { duration: 100, autoAdvance: 2000, autoplay: true, router: true },
  });

  // 60 秒から再生を始めたので、約 40 秒後に終わる。
  await world.advance(75_000);

  assert.equal(world.server.state.part_id, "2");
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assertLinear(world, "loaded", 1);
  assert.ok(world.clients.every((client) => client.reloads.length === 0));
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: 全員が見終えたら、タイムラインは終わりで 1 回だけ止まる", async (t) => {
  // 見終えても次の話へ進まない動画（最終話など）。
  const { world } = await bigRoom(t, { player: { duration: 100 } });

  // 60 秒から再生を始めたので、約 40 秒後に終わる。
  await world.advance(60_000);

  assert.equal(world.server.state.paused, true);
  assert.ok(Math.abs(world.server.state.time - 100) < 0.01);
  assertLinear(world, "ended", 1);
  // 100 人が続けて見終えても、止める操作として配られるのは最初の 1 人の分だけ。
  assert.equal(world.server.countSent("video_operation", "pause"), 0);
  // 全員が自分で最後まで再生し切っている（手前で止められた人がいない）。
  const cut = world.clients.filter((client) => !client.player.ended);
  assert.deepEqual(
    cut.map((client) => `${client.name} ${client.player.currentTime()}`),
    [],
  );
  assert.deepEqual(world.server.throttled, []);
});

test("100 人: 読み込みが詰まる人が何人いても、ルームは巻き込まれない", async (t) => {
  const { world, guests } = await bigRoom(t);
  const before = world.operations().length;

  // 20 人が、ばらばらの時刻に数秒ずつ止まる。
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 20; i += 1) {
      guests[i * 4 + round].player.stall(world.between(1000, 8000));
      await world.advance(150);
    }
    await world.advance(10_000);
  }
  await world.advance(35_000);

  assert.deepEqual(world.outOfSync(TOLERANCE), []);
  assert.equal(world.operations().length, before);
  assert.deepEqual(world.server.throttled, []);
});
