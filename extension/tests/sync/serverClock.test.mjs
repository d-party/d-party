import assert from "node:assert/strict";
import { test } from "node:test";

import { ServerClock } from "@/application/ServerClock";

/** 手元の時計 `mono` と、それより `offset` 進んだサーバーの時計。 */
function setup(offset = 1_000_000) {
  let mono = 500;
  const clock = new ServerClock(() => mono);
  return {
    clock,
    offset,
    advance: (ms) => {
      mono += ms;
    },
    /** 上り `up` ms · 下り `down` ms の ping を 1 往復させる。 */
    ping(up, down) {
      const sentAt = mono;
      mono += up;
      const serverTime = mono + offset;
      mono += down;
      clock.addSample(sentAt, serverTime);
    },
    truth: () => mono + offset,
  };
}

test("手がかりが無いうちは、サーバーの今は分からない", () => {
  const { clock } = setup();

  assert.equal(clock.now(), null);
  assert.equal(clock.synced, false);
  assert.equal(clock.roundTrip, null);
});

test("入室の応答の時刻は、pong が届くまでのつなぎになる", () => {
  const { clock, truth, advance } = setup();

  clock.seed(truth());
  advance(700);

  assert.equal(clock.now(), truth());
  assert.equal(clock.synced, false);
});

test("上りと下りが同じなら、サーバーの今をぴったり当てる", () => {
  const { clock, ping, truth, advance } = setup();

  ping(120, 120);
  advance(5000);

  assert.equal(clock.now(), truth());
  assert.equal(clock.roundTrip, 240);
  assert.equal(clock.synced, true);
});

test("上りと下りが違っても、誤差は往復の半分までに収まる", () => {
  const { clock, ping, truth } = setup();

  ping(700, 100);

  assert.ok(Math.abs(clock.now() - truth()) <= 400);
});

test("往復がいちばん短かった回を使う（遅かった回に引きずられない）", () => {
  const { clock, ping, truth } = setup();

  ping(900, 100);
  ping(20, 30);
  ping(100, 1500);

  assert.equal(clock.roundTrip, 50);
  assert.ok(Math.abs(clock.now() - truth()) <= 25);
});

test("古い回は捨てる（直近の 8 回だけを見る）", () => {
  const { clock, ping } = setup();

  ping(5, 5);
  for (let i = 0; i < 8; i += 1) ping(200, 200);

  assert.equal(clock.roundTrip, 400);
});

test("読めない値や、長すぎる往復は使わない", () => {
  const { clock, ping, advance } = setup();

  clock.addSample(0, Number.NaN);
  clock.seed(Number.NaN);
  ping(20_000, 10);
  advance(10);
  clock.addSample(1_000_000, 5);

  assert.equal(clock.synced, false);
  assert.equal(clock.now(), null);
});

test("reset で見積もりを捨てる", () => {
  const { clock, ping, truth } = setup();
  clock.seed(truth());
  ping(10, 10);

  clock.reset();

  assert.equal(clock.now(), null);
  assert.equal(clock.synced, false);
});
