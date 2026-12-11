/**
 * 動いている backend（本物の Django Channels + Redis）へ、本物の `RoomSession` を何人分もつないで
 * 同期を確かめる。`pnpm test` には入らない（名前が `*.test.mjs` ではない）。手で走らせる。
 *
 *   docker compose up -d   # または .claude/skills/develop/scripts/dev.sh up
 *   node --import ./tests/register.mjs tests/sync/live.mjs
 *
 * 環境変数:
 *   SYNC_LIVE_URL      接続先（既定 ws://localhost/anime-store/party/）
 *   SYNC_LIVE_CLIENTS  人数（既定 100）
 *   SYNC_LIVE_RESTART  途中で走らせるコマンド（例 "docker restart django"）。Pod の入れ替えのまねで、
 *                      全員の接続が切れ、再接続して揃い直すことを確かめる
 *   SYNC_SEED          乱数の種
 *
 * プレイヤーは `harness.mjs` の偽物（反映の遅れ · シークにかかる時間が 1 人ずつ違う）、回線の遅れは
 * 送受信を遅らせて付ける。サーバーと Redis と時計は本物なので、偽のサーバーでは確かめられない所
 * （実際の配信の順序 · 同時に届いた操作の直列化 · 流量の上限 · 再接続）を見られる。
 */
import { execSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "./harness.mjs";

const URL = process.env.SYNC_LIVE_URL ?? "ws://localhost/anime-store/party/";
const CLIENTS = Number(process.env.SYNC_LIVE_CLIENTS ?? 100);
const RESTART = process.env.SYNC_LIVE_RESTART ?? "";
const SEED = Number(process.env.SYNC_SEED ?? 20261210);
/** 揃ったとみなす幅（秒）。`simulation.test.mjs` と同じ。 */
const TOLERANCE = 1.0;

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 本物の WebSocket に、上り · 下りの遅れを足した `PartySocket`。届いたものを数える。 */
class LiveSocket {
  constructor(world, { up = 5, down = 5 } = {}) {
    this.world = world;
    this.up = up;
    this.down = down;
    this.socket = null;
  }

  /** 順番を保ったまま遅らせる。 */
  later(queue, delayMs, run) {
    const at = Math.max(Date.now() + delayMs, queue.last + 1);
    queue.last = at;
    setTimeout(run, at - Date.now());
  }

  connect(handlers) {
    this.abandon();
    const socket = new WebSocket(URL);
    this.socket = socket;
    const inbound = { last: 0 };
    this.outbound = { last: 0 };
    const current = () => this.socket === socket;
    socket.onopen = () => {
      if (current()) handlers.onOpen?.();
    };
    socket.onmessage = (event) => {
      this.later(inbound, this.down, () => {
        if (!current()) return;
        const message = JSON.parse(event.data);
        this.world.count(message);
        handlers.onMessage(message);
      });
    };
    socket.onclose = (event) => {
      this.later(inbound, this.down, () => {
        if (current()) handlers.onClose(event.code);
      });
    };
    socket.onerror = () => {};
  }

  send(message) {
    const socket = this.socket;
    if (!socket || socket.readyState > WebSocket.OPEN) {
      throw new Error("socket not writable");
    }
    this.world.sent[message.action] =
      (this.world.sent[message.action] ?? 0) + 1;
    const data = JSON.stringify(message);
    this.later(this.outbound, this.up, () => {
      if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
        socket.send(data);
      }
    });
  }

  close() {
    this.socket?.close();
  }

  abandon() {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}

/** `harness.mjs` の `World` の代わり。時間は本物で、サーバーは外にある。 */
class LiveWorld {
  constructor() {
    this.random = prng(SEED);
    this.roomId = null;
    this.clients = [];
    /** 届いたメッセージの数（`video_operation` は操作ごと）。 */
    this.received = {};
    this.sent = {};
    this.failures = [];
    globalThis.window = globalThis;
  }

  between(low, high) {
    return low + this.random() * (high - low);
  }

  socket(net) {
    return new LiveSocket(this, net);
  }

  count(message) {
    const key =
      message.action === "video_operation"
        ? `video_operation:${message.operation}`
        : message.action === "server_message"
          ? `server_message:${message.message_type}`
          : message.action;
    this.received[key] = (this.received[key] ?? 0) + 1;
    if (message.action === "create") this.roomId = message.room_id;
  }

  client(name, options) {
    const client = new Client(this, name, options);
    this.clients.push(client);
    return client;
  }

  /** いまの全員のプレイヤーを比べる。基準は中央値（サーバーの状態は外から見えない）。 */
  check(label, expect = {}) {
    const snapshots = this.clients.map((client) => ({
      name: client.name,
      ...client.player.read(),
    }));
    const times = snapshots.map((s) => s.time).sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    const majority = (field) => {
      const counts = new Map();
      for (const s of snapshots)
        counts.set(s[field], (counts.get(s[field]) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    };
    const room = {
      partId: majority("partId"),
      paused: majority("paused"),
      rate: majority("rate"),
    };
    const problems = [];
    for (const [field, value] of Object.entries(expect)) {
      if (room[field] !== value) {
        problems.push(`ルームの ${field} が ${room[field]}（期待は ${value}）`);
      }
    }
    for (const s of snapshots) {
      if (s.partId !== room.partId)
        problems.push(`${s.name}: 話が違う（${s.partId}）`);
      else if (s.paused !== room.paused && !s.ended)
        problems.push(`${s.name}: 再生 / 停止が違う`);
      else if (s.rate !== room.rate)
        problems.push(`${s.name}: 速度が違う（${s.rate}）`);
      else if (!s.ended && Math.abs(s.time - median) > TOLERANCE) {
        problems.push(
          `${s.name}: 位置が ${(s.time - median).toFixed(2)} 秒ずれている`,
        );
      }
    }
    const spread = times.at(-1) - times[0];
    const verdict = problems.length === 0 ? "OK  " : "FAIL";
    console.log(
      `${verdict} ${label}: 話 ${room.partId} · ${room.paused ? "停止" : "再生"} · x${room.rate} · ` +
        `位置 ${median.toFixed(1)} 秒（最大差 ${spread.toFixed(2)} 秒）`,
    );
    for (const problem of problems.slice(0, 8))
      console.log(`       ${problem}`);
    if (problems.length > 8)
      console.log(`       … ほか ${problems.length - 8} 件`);
    if (problems.length > 0) this.failures.push(label);
  }

  /** `label` の数が期待どおりか。 */
  expectCount(label, actual, expected) {
    const ok = actual === expected;
    console.log(
      `${ok ? "OK  " : "FAIL"} ${label}: ${actual}（期待は ${expected}）`,
    );
    if (!ok) this.failures.push(label);
  }

  operations() {
    return Object.entries(this.received)
      .filter(
        ([key]) =>
          key.startsWith("video_operation:") && key !== "video_operation:sync",
      )
      .reduce((sum, [, count]) => sum + count, 0);
  }
}

const world = new LiveWorld();
const others = CLIENTS - 1;

const host = world.client("host", {
  net: { up: 5, down: 5 },
  player: { time: 60, hints: true, loadTime: 500 },
});
host.create();
for (let waited = 0; world.roomId === null; waited += 100) {
  if (waited > 10_000) {
    console.error(`${URL} でルームを作れなかった。backend は動いているか。`);
    process.exit(2);
  }
  await sleep(100);
}
console.log(`ルーム ${world.roomId} · ${CLIENTS} 人 · ${URL}`);

const guests = [];
for (let i = 1; i <= others; i += 1) {
  // 5 人に 1 人は、回線も端末もかなり遅い。
  const slow = i % 5 === 0;
  const guest = world.client(`guest${i}`, {
    net: {
      up: slow ? world.between(300, 800) : world.between(20, 150),
      down: slow ? world.between(300, 800) : world.between(20, 150),
    },
    player: {
      hints: true,
      applyDelay: slow ? world.between(500, 3000) : world.between(0, 200),
      seekCost: slow ? world.between(800, 2500) : world.between(50, 400),
      eventDelay: slow ? world.between(100, 600) : world.between(1, 30),
      loadTime: slow ? world.between(2000, 5000) : world.between(300, 1500),
    },
  });
  guest.join();
  guests.push(guest);
  await sleep(30);
}
await sleep(6000);
world.expectCount("入室した人数", world.received.join ?? 0, others);
world.check("入室の後", { paused: true });

/** 1 つの操作をして、ほかの全員へ 1 回ずつ届いたこと（増幅していないこと）と、揃ったことを見る。 */
async function operate(label, act, waitMs, expect) {
  const before = world.operations();
  act();
  await sleep(waitMs);
  world.expectCount(`${label}: 配信の数`, world.operations() - before, others);
  world.check(label, expect);
}

await operate("ホストが再生", () => host.player.userPlay(), 12_000, {
  paused: false,
});
await operate("ゲストがシーク", () => guests[6].player.userSeek(600), 12_000, {
  paused: false,
});
await operate("遅いゲストが停止", () => guests[19].player.userPause(), 10_000, {
  paused: true,
});
await operate(
  "ゲストが再生",
  () => guests[41 % others].player.userPlay(),
  12_000,
  { paused: false },
);
await operate(
  "ゲストが 1.5 倍速",
  () => guests[2].player.userRate(1.5),
  10_000,
  { rate: 1.5 },
);
await operate("ホストが等速へ", () => host.player.userRate(1), 10_000, {
  rate: 1,
});

// 同時に操作が重なる（3 人が同じ瞬間に別々の位置へシーク）。最後に当たったものへ全員が揃う。
{
  const before = world.operations();
  guests[1].player.userSeek(300);
  guests[10].player.userSeek(900);
  host.player.userSeek(120);
  await sleep(15_000);
  const delivered = world.operations() - before;
  const ok = delivered <= 3 * others;
  console.log(
    `${ok ? "OK  " : "FAIL"} 同時のシーク: 配信の数 ${delivered}（${3 * others} 以下）`,
  );
  if (!ok) world.failures.push("同時のシーク: 配信の数");
  world.check("同時のシーク", { paused: false });
}

// 何もしない 20 秒。届くのはホストの定期報告だけ（操作がループしていないこと）。
{
  const before = world.operations();
  await sleep(20_000);
  world.expectCount(
    "何もしない 20 秒: 配信された操作",
    world.operations() - before,
    0,
  );
  world.check("何もしない 20 秒", { paused: false });
}

if (RESTART) {
  console.log(`$ ${RESTART}`);
  const joined = world.received.join ?? 0;
  execSync(RESTART, { stdio: "ignore" });
  await sleep(45_000);
  world.expectCount(
    "再接続した人数",
    (world.received.join ?? 0) - joined,
    CLIENTS,
  );
  world.check("サーバーの入れ替えの後", { paused: false });
  await operate(
    "入れ替えの後にゲストが停止",
    () => guests[3].player.userPause(),
    10_000,
    { paused: true },
  );
  await operate(
    "入れ替えの後にホストが再生",
    () => host.player.userPlay(),
    12_000,
    { paused: false },
  );
}

// 話の切り替え（dアニメストアの「次の話」）。ルームを移すのは最初の 1 人の loaded だけ。
{
  const before = world.received["video_operation:loaded"] ?? 0;
  host.clickNext();
  await sleep(20_000);
  world.expectCount(
    "次の話: loaded の配信",
    (world.received["video_operation:loaded"] ?? 0) - before,
    others,
  );
  world.check("次の話", { partId: "2" });
  const reloads = world.clients.filter(
    (client) => client.reloads.length > 0,
  ).length;
  world.expectCount("次の話: 読み込み直した人", reloads, 0);
}

for (const client of world.clients) client.session.leave();
await sleep(1000);

console.log("\n届いたメッセージ（全員の合計）");
for (const [key, count] of Object.entries(world.received).sort()) {
  console.log(`  ${key.padEnd(34)} ${count}`);
}
console.log("送ったメッセージ（全員の合計）");
for (const [key, count] of Object.entries(world.sent).sort()) {
  console.log(`  ${key.padEnd(34)} ${count}`);
}
if (world.failures.length > 0) {
  console.log(`\nFAIL: ${world.failures.join(" / ")}`);
  process.exit(1);
}
console.log("\nすべて揃った。");
process.exit(0);
