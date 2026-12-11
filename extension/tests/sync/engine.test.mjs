/**
 * `SyncEngine` の規則を、1 つずつ確かめる。プレイヤーはテストが手で動かす（頼まれた操作は
 * 記録するだけで、いつ · どう反映されるかはテストが決める）ので、反映の遅れや行き違いを
 * 狙って作れる。ルーム全体の流れは `room.test.mjs` と `simulation.test.mjs`。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { SyncEngine } from "@/application/SyncEngine";

const SERVER_OFFSET = 50_000;

function setup({
  player = {},
  settle = false,
  target = {},
  start = true,
} = {}) {
  const ctx = {
    now: 1000,
    video: {
      partId: "1",
      time: 100,
      duration: 1440,
      paused: false,
      rate: 1,
      ready: true,
      seeking: false,
      ended: false,
      ...player,
    },
    gone: false,
    router: false,
    hints: true,
    reloads: true,
    active: false,
    blocked: false,
    host: false,
    synced: true,
    commands: [],
    sent: [],
    applied: [],
    blockedNotices: 0,
    failed: [],
    requests: 0,
  };
  let opId = 0;
  ctx.serverNow = () => ctx.now + SERVER_OFFSET;
  ctx.engine = new SyncEngine({
    player: {
      read: () => (ctx.gone ? null : { ...ctx.video }),
      getOption: () => ({}),
      getTitle: () => "",
      play: () => ctx.commands.push("play"),
      pause: () => ctx.commands.push("pause"),
      seek: (time) => ctx.commands.push(`seek:${time.toFixed(1)}`),
      setRate: (rate) => ctx.commands.push(`rate:${rate}`),
      navigate: (partId) => {
        ctx.commands.push(`navigate:${partId}`);
        return Promise.resolve(ctx.router);
      },
      applyHint: (hint) => {
        ctx.commands.push(`hint:${hint}`);
        return ctx.hints;
      },
      reloadTo: (partId) => {
        ctx.commands.push(`reload:${partId}`);
        return ctx.reloads;
      },
    },
    clock: {
      now: () => ctx.serverNow(),
      get synced() {
        return ctx.synced;
      },
    },
    mono: () => ctx.now,
    send: (operation) => {
      ctx.sent.push(operation);
      return true;
    },
    requestState: () => {
      ctx.requests += 1;
    },
    newOpId: () => `op${++opId}`,
    userActive: () => ctx.active,
    blocked: () => ctx.blocked,
    isHost: () => ctx.host,
    events: {
      onApplied: (kind, rate) => ctx.applied.push([kind, rate]),
      onBlocked: () => {
        ctx.blockedNotices += 1;
      },
      onFollowFailed: (partId) => ctx.failed.push(partId),
    },
  });
  /** ルームの再生状態。既定は、いまのプレイヤーと同じ所。 */
  ctx.state = (fields = {}) => ({
    rev: 1,
    part_id: "1",
    time: ctx.video.time,
    paused: ctx.video.paused,
    rate: 1,
    at: ctx.serverNow(),
    ...fields,
  });
  /** 時間を進める。再生中の video は進み、250 ms ごとに tick する。 */
  ctx.advance = async (ms) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 250) {
      const step = Math.min(250, ms - elapsed);
      ctx.now += step;
      const video = ctx.video;
      if (!video.paused && !video.seeking && video.ready && !video.stalled) {
        video.time += (step / 1000) * video.rate;
      }
      ctx.engine.tick();
      await Promise.resolve();
    }
  };
  ctx.kinds = () => ctx.sent.map((operation) => operation.kind);
  /** 直前に送った操作を、サーバーが受け付けた。 */
  ctx.ackLast = (status = "applied", fields = {}, reason = "") => {
    const operation = ctx.sent.at(-1);
    const next = ctx.state({ rev: operation.baseRev + 1, ...fields });
    ctx.engine.ack(operation.opId, status, reason, next);
    return next;
  };
  if (start) ctx.engine.start(ctx.state(target), { settle });
  return ctx;
}

// --- 手元の操作を見つける ------------------------------------------------------

test("利用者の停止は 1 回だけ送り、結果が返ったら通知する", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), ["pause"]);
  assert.equal(ctx.sent[0].baseRev, 1);
  assert.equal(ctx.sent[0].at, ctx.serverNow() - 1000);
  assert.deepEqual(ctx.applied, []);
  ctx.ackLast("applied", { paused: true });
  assert.deepEqual(ctx.applied, [["pause", 1]]);
  assert.deepEqual(ctx.commands, []);
});

test("届いた状態を当てたときのイベントは、どれだけ遅れて届いても送らない", async () => {
  const ctx = setup();

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: true }));
  assert.deepEqual(ctx.commands, ["pause"]);
  // 反映もイベントも 8 秒遅れる。
  await ctx.advance(8000);
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), []);
});

test("当てようとして失敗しても（自動再生の制限）、何も送らない", async () => {
  const ctx = setup({ player: { paused: true } });

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: false }));
  await ctx.advance(20_000);

  assert.ok(ctx.commands.includes("play"));
  assert.deepEqual(ctx.kinds(), []);
  // 間隔を空けて試す（1 → 2 → 4 → 8 秒…）。
  assert.ok(ctx.commands.filter((c) => c === "play").length <= 6);
});

test("頼んだ再生の反映が遅くても、重ねて頼まない（遅れて届いた 2 回目が利用者の停止を打ち消さない）", async () => {
  const ctx = setup({ player: { paused: true } });

  const plays = () => ctx.commands.filter((c) => c === "play").length;

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: false }));
  assert.equal(plays(), 1);
  // 遅い端末。2.5 秒たっても反映されない。dアニメストアのボタンは押すたびに切り替わるので、
  // ここで重ねて押すと元に戻る。
  await ctx.advance(2500);
  assert.equal(plays(), 1);
  ctx.video.paused = false;
  ctx.engine.playerEvent("playing");
  // 反映された直後に、利用者が止めた。
  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  await ctx.advance(3000);

  assert.deepEqual(ctx.kinds(), ["pause"]);
  assert.equal(plays(), 1);
});

test("当てた停止の反映が遅れ、その間にルームが再生へ戻っても、送り返さない", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: true }));
  await ctx.advance(500);
  // 停止がまだ反映されないうちに、ルームは再生へ戻った。
  ctx.engine.remoteState(ctx.state({ rev: 3, paused: false }));
  await ctx.advance(500);
  // ここで、さっき頼んだ停止がやっと反映される。
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");

  assert.deepEqual(ctx.kinds(), []);
  assert.deepEqual(ctx.commands, ["pause", "play"]);
});

test("頼んだ停止が反映された後に利用者が再生して止めたら、どちらも送る", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: true }));
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  await ctx.advance(1000);
  // 頼んだ停止はもう反映された。ここからの再生 / 停止は利用者の操作。
  ctx.video.paused = false;
  ctx.engine.playerEvent("playing");
  assert.deepEqual(ctx.kinds(), ["playing"]);
  ctx.ackLast();
  await ctx.advance(1000);
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");

  assert.deepEqual(ctx.kinds(), ["playing", "pause"]);
  // 利用者の停止を、頼んだ停止の遅れた反映と取り違えて再生へ戻さない。
  assert.deepEqual(ctx.commands, ["pause"]);
});

test("利用者の操作の直後でも、当てたシークは送り返さない", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 500 }));
  assert.deepEqual(ctx.commands, ["seek:500.0"]);
  ctx.video.time = 500;
  ctx.video.seeking = true;
  await ctx.advance(3000);
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), []);
});

test("当てたシークと同じ所へ利用者が戻ったら、手元のシークとして送る", async () => {
  const ctx = setup();

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 500 }));
  ctx.video.time = 500;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(5000);
  assert.deepEqual(ctx.kinds(), []);
  // 5 秒後に「5 秒戻る」を押すと、当てたシークと同じ所に着く。
  ctx.active = true;
  ctx.video.time = 500;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(500);

  assert.deepEqual(ctx.kinds(), ["seek"]);
});

test("当てたシークにプレイヤーが反応して起こしたシークは、送らない", async () => {
  const ctx = setup();

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 500 }));
  // キーフレームへ寄せて、少し違う位置へシークし直す。
  ctx.video.time = 497.2;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), []);
});

test("読み込み待ちの隙間を飛ばす小さなシークは、遅れている人でも送らない", async () => {
  const ctx = setup();
  // 読み込みが詰まって 5 秒遅れている。
  ctx.video.stalled = true;
  await ctx.advance(5000);
  ctx.video.stalled = false;
  ctx.sent.length = 0;

  ctx.video.time += 0.4;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(500);

  assert.deepEqual(ctx.kinds(), []);
});

test("利用者のシークは送る。シークバーを動かし続けても、送るのは間隔を空けて", async () => {
  const ctx = setup();
  ctx.active = true;

  // 0.1 秒ごとに 20 回（2 秒間）シークバーを動かす。
  for (let i = 0; i < 20; i += 1) {
    ctx.video.time = 300 + i * 10;
    ctx.video.seeking = true;
    ctx.engine.playerEvent("seeking");
    ctx.now += 100;
    ctx.video.seeking = false;
    ctx.engine.playerEvent("seeked");
  }
  await ctx.advance(1000);

  const seeks = ctx.kinds().filter((kind) => kind === "seek").length;
  assert.ok(seeks >= 2 && seeks <= 4, `seek ${seeks} 回`);
  assert.equal(ctx.kinds().length, seeks);
});

test("利用者の操作と分からない変化は、続けて 8 回までしか送らない", async () => {
  // 自動再生 · サイト側の一時停止 · PiP の窓のボタンやメディアキー（ページには操作と伝わらない）。
  const ctx = setup();

  for (let i = 0; i < 12; i += 1) {
    ctx.video.paused = !ctx.video.paused;
    ctx.engine.playerEvent(ctx.video.paused ? "pause" : "playing");
    if (ctx.sent.length > i)
      ctx.ackLast("applied", { paused: ctx.video.paused });
    // 送れなかった変化は、エンジンが手元を基準へ戻す。ここではプレイヤーがそれに従う。
    for (const command of ctx.commands.splice(0)) {
      if (command === "play") ctx.video.paused = false;
      if (command === "pause") ctx.video.paused = true;
    }
    ctx.now += 100;
  }

  assert.equal(ctx.sent.length, 8);

  // 時間がたつと、また送れる。
  await ctx.advance(10_500);
  ctx.commands.length = 0;
  ctx.video.paused = !ctx.video.paused;
  ctx.engine.playerEvent("pause");
  assert.equal(ctx.sent.length, 9);
});

test("当てた状態にプレイヤーが逆らい続けても、送るのは続けて 4 回まで", async () => {
  const ctx = setup();

  for (let round = 0; round < 8; round += 1) {
    // ほかの人の操作が届き、エンジンが当てる。プレイヤーは従った直後に、自分で元へ戻す。
    const paused = !ctx.video.paused;
    ctx.engine.remoteState(ctx.state({ rev: ctx.engine.rev + 1, paused }));
    ctx.video.paused = paused;
    ctx.engine.playerEvent(paused ? "pause" : "playing");
    const before = ctx.sent.length;
    ctx.video.paused = !paused;
    ctx.engine.playerEvent(paused ? "playing" : "pause");
    if (ctx.sent.length > before) ctx.ackLast();
    // 送れなかった分は、エンジンがもう一度当てる。ここではプレイヤーが従う。
    else ctx.video.paused = paused;
    ctx.commands.length = 0;
    ctx.now += 100;
  }

  assert.equal(ctx.sent.length, 4);
});

test("最後まで再生して止まったら、pause ではなく ended を 1 回だけ送る", async () => {
  const ctx = setup({ player: { time: 1439 } });

  ctx.video.time = 1440;
  ctx.video.paused = true;
  ctx.video.ended = true;
  ctx.engine.playerEvent("pause");
  ctx.engine.playerEvent("ended");
  assert.deepEqual(ctx.kinds(), ["ended"]);
  // タイムラインは終わりで止まる。
  ctx.ackLast();
  await ctx.advance(10_000);

  assert.deepEqual(ctx.kinds(), ["ended"]);
  // 止まって終わるのは操作ではないので、「停止」と通知しない。
  assert.deepEqual(ctx.applied, []);
  assert.deepEqual(ctx.commands, []);
});

test("先に見終えた人の ended が成立しなければ、ルームの位置へ戻って再生を続ける", async () => {
  const ctx = setup({ player: { time: 1400 } });

  // 手元だけ 40 秒先へ進んでいて、見終えた。ルームはまだ 1400 秒にいる。
  ctx.video.time = 1440;
  ctx.video.paused = true;
  ctx.video.ended = true;
  ctx.engine.playerEvent("ended");
  assert.deepEqual(ctx.kinds(), ["ended"]);
  ctx.engine.ack("op1", "noop", "", ctx.state({ time: 1400, paused: false }));
  await ctx.advance(500);

  assert.match(ctx.commands[0], /^seek:140\d\./);
  ctx.video.time = 1401;
  ctx.video.ended = false;
  await ctx.advance(250);
  assert.equal(ctx.commands[1], "play");
  assert.deepEqual(ctx.kinds(), ["ended"]);
});

test("ルームが動画の終わりで止まっても、もうすぐ見終える人は止めない", async () => {
  const ctx = setup({ player: { time: 1439 } });

  // 少し先を進んでいた人が見終えて、タイムラインが終わりで止まった。
  ctx.engine.remoteState(ctx.state({ rev: 2, time: 1440, paused: true }));
  await ctx.advance(500);
  // 止めも戻しもしない（止めると、ページが次の話へ自動で進まなくなる）。
  assert.deepEqual(ctx.commands, []);

  ctx.video.time = 1440;
  ctx.video.paused = true;
  ctx.video.ended = true;
  ctx.engine.playerEvent("pause");
  ctx.engine.playerEvent("ended");
  await ctx.advance(2000);

  assert.deepEqual(ctx.commands, []);
  assert.deepEqual(ctx.kinds(), []);
});

test("終わりで止まっているルームに後から入った人は、終わりの手前へ 1 回だけシークする", async () => {
  const ctx = setup({
    player: { time: 0, paused: true },
    target: { time: 1440, paused: true },
    settle: true,
  });

  await ctx.advance(500);
  assert.deepEqual(ctx.commands, ["seek:1439.5"]);
  ctx.video.time = 1439.5;
  await ctx.advance(60_000);

  // 再生は始めない。終わりの手前より先へはシークしないので、そこで合っている。
  assert.deepEqual(ctx.commands, ["seek:1439.5"]);
  assert.deepEqual(ctx.kinds(), []);
});

test("最後まで再生し終えた人も、ルームが手前へ戻ったら付いていく", async () => {
  // 全員が見終えて、タイムラインは終わりで止まっている。
  const ctx = setup({
    player: { time: 1440, paused: true, ended: true, ready: false },
  });
  await ctx.advance(1000);
  assert.deepEqual(ctx.commands, []);

  // ほかの人が 10 分の所へ戻して、再生を始めた。
  ctx.engine.remoteState(ctx.state({ rev: 2, time: 600, paused: false }));
  assert.deepEqual(ctx.commands, ["seek:600.0"]);
  ctx.video.time = 600;
  ctx.video.ended = false;
  ctx.video.ready = true;
  await ctx.advance(250);

  assert.deepEqual(ctx.commands.slice(0, 2), ["seek:600.0", "play"]);
  assert.deepEqual(ctx.kinds(), []);
});

test("見終えた動画で再生を押したら（頭へ戻る）、再生と一緒にシークも送る", async () => {
  const ctx = setup({ player: { time: 1440, paused: true, ended: true } });
  ctx.active = true;

  // Chrome は、見終えた動画の play() で頭へシークしてから再生を始める。
  ctx.video.time = 0;
  ctx.video.paused = false;
  ctx.video.ended = false;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.engine.playerEvent("play");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(500);

  // 再生だけを送ると、サーバーは離れた位置を採らないので、ルームは終わりのまま再生になり、
  // 押した本人だけが頭から見ることになる。
  assert.deepEqual(ctx.kinds(), ["playing", "seek"]);
});

test("止まっているルームでシークと再生が同時に起きても、シークを送る", async () => {
  const ctx = setup({ player: { time: 36, paused: true } });
  ctx.active = true;

  // 再生を押したのと同じ周で、600 秒へ飛んでいた（キー操作が続いた · イベントが遅れて届いた）。
  ctx.video.time = 600;
  ctx.video.paused = false;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("playing");
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  await ctx.advance(500);

  assert.deepEqual(ctx.kinds(), ["playing", "seek"]);
});

test("再生中に動画の終わりへシークしたら、ended ではなくシークとして送る", async () => {
  const ctx = setup({ player: { time: 600 } });
  ctx.active = true;

  // シークバーを右端まで動かした。プレイヤーは、位置が長さと同じなら見終えたものとして読む。
  ctx.video.time = 1440;
  ctx.video.ended = true;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  assert.deepEqual(ctx.kinds(), ["seek"]);
  ctx.ackLast();
  ctx.video.seeking = false;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  ctx.engine.playerEvent("ended");
  await ctx.advance(1000);

  // 着いた先で見終えたことは、続けて知らせる（タイムラインが終わりで止まる）。
  assert.deepEqual(ctx.kinds(), ["seek", "ended"]);
  // 元の位置へ引き戻さない。
  assert.deepEqual(ctx.commands, []);
});

test("止まっているルームで動画の終わりへシークしても、引き戻さずに送る", async () => {
  const ctx = setup({ player: { time: 600, paused: true } });
  ctx.active = true;

  ctx.video.time = 1440;
  ctx.video.ended = true;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  assert.deepEqual(ctx.kinds(), ["seek"]);
  ctx.ackLast();
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), ["seek"]);
  assert.deepEqual(ctx.commands, []);
});

test("止まっていたルームが再生に変わっても、見終えている人は ended を送り直さない", async () => {
  // 見終えた誰かが再生を押すと、頭へ戻るシークが届くまでの一瞬、ルームは終わりで再生になる。
  // ここで ended を送ると、その人の再生を止めてしまう。
  const ctx = setup({ player: { time: 1440, paused: true, ended: true } });
  await ctx.advance(500);

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 1440, paused: false }));
  await ctx.advance(500);

  assert.deepEqual(ctx.kinds(), []);
  assert.deepEqual(ctx.commands, []);
});

// --- 状態の受け取り ------------------------------------------------------------

test("古い rev の状態は当てない（届く順が入れ替わっても戻らない）", async () => {
  const ctx = setup();

  ctx.engine.remoteState(ctx.state({ rev: 5, paused: true }));
  ctx.video.paused = true;
  ctx.commands.length = 0;
  ctx.engine.remoteState(ctx.state({ rev: 4, paused: false }));
  ctx.engine.remoteState(ctx.state({ rev: 5, paused: false }));
  await ctx.advance(2000);

  assert.deepEqual(ctx.commands, []);
  assert.equal(ctx.engine.rev, 5);
});

test("自分の操作の結果を待つ間は、届いた状態を当てない", async () => {
  const ctx = setup();
  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");

  // 結果より先に、ほかの人の操作（行き違い）が届く。
  ctx.engine.remoteState(ctx.state({ rev: 2, time: 700 }));
  await ctx.advance(500);
  assert.deepEqual(ctx.commands, []);

  // サーバーは両方を当て終えた状態を返す。
  ctx.engine.ack(
    "op1",
    "applied",
    "",
    ctx.state({ rev: 3, time: 700, paused: true }),
  );
  assert.deepEqual(ctx.commands, ["seek:700.0"]);
});

test("結果が届かなければ、サーバーに聞き直して合わせる", async () => {
  const ctx = setup();
  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");

  await ctx.advance(4500);
  assert.equal(ctx.requests, 0);
  assert.deepEqual(ctx.commands, []);
  await ctx.advance(1000);

  assert.equal(ctx.requests, 1);
  // 送った操作は届いていなかった（ルームは再生中のまま）ので、手元を戻す。止まっていた分の
  // 位置も合わせる。
  assert.equal(ctx.commands[0], "play");
  assert.match(ctx.commands[1], /^seek:105/);
});

test("受け付けられなかった操作は、手元を基準へ戻す", async () => {
  const ctx = setup();
  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");

  ctx.engine.ack("op1", "rejected", "one_way", ctx.state({ rev: 1 }));

  assert.deepEqual(ctx.commands, ["play"]);
  assert.equal(ctx.blockedNotices, 1);
  assert.deepEqual(ctx.applied, []);
});

test("pong の rev が進んでいたら聞き直す（続けては聞かない）", async () => {
  const ctx = setup();

  ctx.engine.pong(1);
  assert.equal(ctx.requests, 0);
  ctx.engine.pong(3);
  ctx.engine.pong(3);
  assert.equal(ctx.requests, 1);
  await ctx.advance(6000);
  ctx.engine.pong(3);
  assert.equal(ctx.requests, 2);
});

// --- 合わせ直し ----------------------------------------------------------------

test("一瞬のずれではシークせず、続いたら 1 回だけシークする", async () => {
  const ctx = setup();

  ctx.video.time -= 3;
  ctx.engine.tick();
  assert.deepEqual(ctx.commands, []);
  await ctx.advance(600);

  assert.equal(ctx.commands.length, 1);
  assert.match(ctx.commands[0], /^seek:/);
});

test("シークしても直らないときは、間隔を空けて試す（連打しない）", async () => {
  const ctx = setup();
  // 遅い端末 · 回線。いくらシークしても 3 秒遅れたまま。
  ctx.video.stalled = true;

  await ctx.advance(120_000);

  const seeks = ctx.commands.filter((c) => c.startsWith("seek")).length;
  // 2 → 4 → 8 → 10 → 10 … 秒（上限は 10 秒）。
  assert.ok(seeks >= 12 && seeks <= 15, `seek ${seeks} 回`);
  assert.deepEqual(ctx.kinds(), []);
});

test("回線の詰まりが直った後、ずれたまま待つのは長くても 10 秒", async () => {
  const ctx = setup();
  const expected = () => 100 + (ctx.now - 1000) / 1000;
  // 70 秒詰まって、シークの間隔が上限まで延びた。
  ctx.video.stalled = true;
  await ctx.advance(70_000);
  // 回線が戻った。4 秒遅れたまま、実時間で再生が進む。
  ctx.video.stalled = false;
  ctx.video.time = expected() - 4;
  const before = ctx.commands.length;

  await ctx.advance(10_250);

  assert.ok(ctx.commands.length > before, "10 秒のうちにシークしていない");
  // ルームの今の位置（と、覚えた先読みの分）へシークしている。
  const to = Number(ctx.commands.at(-1).split(":")[1]);
  assert.ok(to >= expected() - 11 && to <= expected() + 3, `seek:${to}`);
  assert.deepEqual(ctx.kinds(), []);
});

test("シークが遅くて追い付けない端末は、10 秒ごとにシークし続けない（映像を止めるだけになる）", async () => {
  const ctx = setup();
  const expected = () => 100 + (ctx.now - 1000) / 1000;
  ctx.video.time -= 3;
  let seeks = 0;
  let landing = null;

  for (let elapsed = 0; elapsed < 300_000; elapsed += 250) {
    await ctx.advance(250);
    if (landing === null && ctx.commands.length > seeks) {
      // 頼まれたシーク。終わるまでに 5 秒かかり（先読みの上限 3 秒より遅い）、その間は止まる。
      seeks = ctx.commands.length;
      landing = {
        to: Number(ctx.commands.at(-1).split(":")[1]),
        at: ctx.now + 5000,
      };
      ctx.video.seeking = true;
      ctx.video.stalled = true;
      ctx.engine.playerEvent("seeking");
    }
    if (landing !== null && ctx.now >= landing.at) {
      // 着いたら、そこから実時間で再生が進む（遅れたまま）。
      ctx.video.time = landing.to;
      ctx.video.seeking = false;
      ctx.video.stalled = false;
      ctx.engine.playerEvent("seeked");
      landing = null;
    }
  }

  // 30 秒の上限なら 5 分で 12 回ほど。10 秒の上限のままだと 30 回近くになる。
  assert.ok(seeks <= 14, `seek ${seeks} 回`);
  assert.ok(
    expected() - ctx.video.time > 0.5,
    "追い付けない端末という前提が崩れている",
  );
  assert.deepEqual(ctx.kinds(), []);
});

test("シーク中に映像を持たなくなっても（readyState が下がる）、合わせ直しの間隔は戻さない", async () => {
  const ctx = setup();
  const expected = () => 100 + (ctx.now - 1000) / 1000;
  let seeks = 0;
  ctx.video.time -= 3;

  while (ctx.now < 61_000) {
    await ctx.advance(250);
    if (ctx.commands.length === seeks) continue;
    seeks = ctx.commands.length;
    // シークの間は今の位置の映像を持たない。終わっても 3 秒遅れたまま。
    ctx.video.seeking = true;
    ctx.video.ready = false;
    ctx.engine.playerEvent("seeking");
    await ctx.advance(500);
    ctx.video.seeking = false;
    ctx.video.ready = true;
    ctx.video.time = expected() - 3;
    ctx.engine.playerEvent("seeked");
  }

  // 2 → 4 → 8 → 10 → 10 … 秒。シークが終わるたびに数え直すと、1 秒ごとにシークし続ける。
  assert.ok(seeks >= 5 && seeks <= 9, `seek ${seeks} 回`);
  assert.deepEqual(ctx.kinds(), []);
});

test("シークにかかった時間の分だけ、先へシークする", async () => {
  const ctx = setup();
  const seekTo = () => Number(ctx.commands.at(-1).split(":")[1]);
  /** いまのタイムラインの位置。 */
  const expected = () => 100 + (ctx.now - 1000) / 1000;

  // 1 回目: 見込みが無いので、いまの位置へシークする。終わるまで 1.5 秒かかった。
  ctx.video.time -= 5;
  await ctx.advance(750);
  assert.ok(Math.abs(seekTo() - expected()) < 0.3);
  ctx.video.time = seekTo();
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  await ctx.advance(1500);
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");

  // 2 回目: 1.5 秒かかる見込みで、その分だけ先へ。
  while (ctx.commands.length < 2 && ctx.now < 20_000) await ctx.advance(250);
  assert.equal(ctx.commands.length, 2);
  assert.ok(Math.abs(seekTo() - (expected() + 1.5)) < 0.3, ctx.commands.at(-1));
});

test("先へシークしすぎたら、次のシークでは見込みを減らす", async () => {
  const ctx = setup();
  const seekTo = () => Number(ctx.commands.at(-1).split(":")[1]);
  const expected = () => 100 + (ctx.now - 1000) / 1000;
  const seekUntil = async (count) => {
    while (ctx.commands.length < count && ctx.now < 60_000)
      await ctx.advance(250);
    assert.equal(ctx.commands.length, count);
  };

  // 1 回目は 1.5 秒かかった。
  ctx.video.time -= 5;
  await seekUntil(1);
  ctx.video.time = seekTo();
  ctx.video.seeking = true;
  await ctx.advance(1500);
  ctx.video.seeking = false;
  // 2 回目（1.5 秒先へ）はすぐ終わり、1.5 秒進みすぎた。
  await seekUntil(2);
  ctx.video.time = seekTo();

  // 3 回目: 見込みは 1.5 秒と 0 秒の間。
  await seekUntil(3);
  assert.ok(
    Math.abs(seekTo() - (expected() + 0.75)) < 0.3,
    ctx.commands.at(-1),
  );
});

test("別のシークが挟まった結果からは、シークにかかる時間を学ばない", async () => {
  const ctx = setup();
  const seekTo = () => Number(ctx.commands.at(-1).split(":")[1]);
  const expected = () => 100 + (ctx.now - 1000) / 1000;

  ctx.video.time -= 5;
  await ctx.advance(750);
  assert.equal(ctx.commands.length, 1);
  // 当てたシークの後で、プレイヤーが視聴履歴の位置へ飛んだ。
  ctx.video.time = 50;

  while (ctx.commands.length < 2 && ctx.now < 20_000) await ctx.advance(250);
  assert.equal(ctx.commands.length, 2);
  // 50 秒も遅れたのを「シークに時間がかかった」と見て、先へシークしたりしない。
  assert.ok(Math.abs(seekTo() - expected()) < 0.3, ctx.commands.at(-1));
  assert.deepEqual(ctx.kinds(), []);
});

test("時計の見積もり（最初の pong）が届くまで、再生中の位置は合わせない", async () => {
  const ctx = setup({ start: false });
  ctx.synced = false;
  ctx.video.time = 20;

  ctx.engine.start(ctx.state({ time: 100 }), { settle: true });
  await ctx.advance(1000);
  assert.deepEqual(ctx.commands, []);
  ctx.synced = true;
  await ctx.advance(500);

  assert.equal(ctx.commands.length, 1);
  assert.match(ctx.commands[0], /^seek:10/);
});

test("ルームが動画の終わりより先にいたら、終わりの手前までしかシークしない", async () => {
  const ctx = setup({ player: { duration: 110 } });

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 400 }));
  assert.deepEqual(ctx.commands, ["seek:109.5"]);
  ctx.video.time = 109.5;
  await ctx.advance(250);

  // そこから自分で見終える（ページが次の話へ進む）。終わりそのものへはシークしない。
  assert.deepEqual(ctx.commands, ["seek:109.5"]);
  assert.deepEqual(ctx.kinds(), []);
});

test("合った状態が続いたら、空けていた合わせ直しの間隔も元に戻す", async () => {
  const ctx = setup();
  const expected = () => 100 + (ctx.now - 1000) / 1000;
  // しばらく詰まって、シークしても追い付けない（間隔が 2 → 4 → 8 → 16 秒と空く）。
  ctx.video.stalled = true;
  await ctx.advance(16_000);
  ctx.video.stalled = false;
  ctx.video.time = expected();
  await ctx.advance(6000);
  const before = ctx.commands.length;

  // また 2 秒遅れた。前の間隔が残っていると、16 秒近く合わせ直さない。
  ctx.video.time -= 2;
  await ctx.advance(1000);

  assert.equal(ctx.commands.length, before + 1);
});

test("停止中は、0.1 秒を超えるずれを合わせる", async () => {
  const ctx = setup({ player: { paused: true } });

  ctx.engine.remoteState(ctx.state({ rev: 2, time: 100.05 }));
  assert.deepEqual(ctx.commands, []);
  ctx.engine.remoteState(ctx.state({ rev: 3, time: 100.3 }));

  assert.deepEqual(ctx.commands, ["seek:100.3"]);
});

// --- 入室 · 合わせ直しの間 ------------------------------------------------------

test("入室直後は合わせるだけで、プレイヤーが自分で起こすイベントを送らない", async () => {
  const ctx = setup({ start: false, player: { time: 0, paused: true } });
  ctx.active = true;

  ctx.engine.start(ctx.state({ time: 600, paused: false }), { settle: true });
  assert.deepEqual(ctx.commands, ["play", "seek:600.0"]);
  // 視聴履歴の位置へ飛んで、自動で再生を始める（DMM TV）。
  ctx.video.time = 1200;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.video.paused = false;
  ctx.engine.playerEvent("seeked");
  ctx.engine.playerEvent("playing");
  await ctx.advance(3000);

  assert.deepEqual(ctx.kinds(), []);
  assert.equal(ctx.engine.steady, false);
  // ルームの位置へ合わせ直す。
  assert.match(ctx.commands.at(-1), /^seek:60/);
});

test("合い続けたら通常に戻り、そこからの操作は送る", async () => {
  const ctx = setup({ start: false, player: { time: 0, paused: true } });
  ctx.engine.start(ctx.state({ time: 600, paused: false }), { settle: true });
  ctx.video.time = 600;
  ctx.video.paused = false;

  await ctx.advance(1000);
  assert.equal(ctx.engine.steady, false);
  await ctx.advance(1000);
  assert.equal(ctx.engine.steady, true);

  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  assert.deepEqual(ctx.kinds(), ["pause"]);
});

test("読み込みが終わらないうちは、どれだけ待っても通常に戻らない", async () => {
  const ctx = setup({ start: false, player: { ready: false, paused: true } });
  ctx.engine.start(ctx.state({ time: 600, paused: false }), { settle: true });

  await ctx.advance(60_000);
  assert.equal(ctx.engine.steady, false);

  // やっと読み込めた。視聴履歴の位置への自動のシークは、まだ送らない。
  ctx.video.ready = true;
  ctx.video.time = 900;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("loadeddata");
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), []);
});

test("再生状態がまだ無いルームでは、届くまで何も送らない", async () => {
  const ctx = setup({ start: false });
  ctx.active = true;
  ctx.engine.start(null, { settle: true });

  await ctx.advance(15_000);
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  assert.deepEqual(ctx.kinds(), []);

  // 状態が届いたら、それに合わせる。
  ctx.engine.remoteState(ctx.state({ rev: 1, paused: false }));
  assert.deepEqual(ctx.commands, ["play"]);
});

test("同じ話のまま映像が読み込み直されたら、落ち着くまで送らない", async () => {
  const ctx = setup();

  ctx.video.ready = false;
  ctx.video.paused = true;
  ctx.video.time = 0;
  ctx.engine.playerEvent("emptied");
  ctx.engine.playerEvent("pause");
  await ctx.advance(500);
  ctx.video.ready = true;
  ctx.engine.playerEvent("loadeddata");
  await ctx.advance(3000);

  assert.deepEqual(ctx.kinds(), []);
  assert.ok(ctx.commands.includes("play"));
});

test("再生状態の無いルームでホストになったら、定期報告でタイムラインを始めてもらう", async () => {
  // 更新していない拡張機能がルームを作り、最初の報告を送る前に抜けた。こちらへホストが移ってきた。
  const ctx = setup({ start: false });
  ctx.host = true;
  ctx.engine.start(null, { settle: false });
  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  // 基準が無いので、手元の操作は送れない。
  assert.deepEqual(ctx.kinds(), []);

  ctx.engine.heartbeat();
  assert.deepEqual(ctx.kinds(), ["sync"]);
  assert.equal(ctx.sent[0].baseRev, 0);
  assert.ok(ctx.sent[0].opId);
  // 結果を待つ間は送り直さない。
  ctx.engine.heartbeat();
  assert.equal(ctx.sent.length, 1);

  ctx.engine.ack(ctx.sent[0].opId, "applied", "", ctx.state({ rev: 1 }));
  assert.equal(ctx.engine.rev, 1);
  // 通知は出さない。ここからは、手元の操作を送れる。
  assert.deepEqual(ctx.applied, []);
  ctx.video.paused = false;
  ctx.engine.playerEvent("playing");
  assert.deepEqual(ctx.kinds(), ["sync", "playing"]);
});

test("ホストの定期報告は、通常の状態で結果待ちが無いときだけ送る", async () => {
  const ctx = setup();
  ctx.host = true;

  ctx.engine.heartbeat();
  assert.deepEqual(ctx.kinds(), ["sync"]);
  assert.equal(ctx.sent[0].opId, undefined);

  ctx.active = true;
  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  ctx.engine.heartbeat();
  assert.deepEqual(ctx.kinds(), ["sync", "pause"]);
});

// --- 話の切り替え --------------------------------------------------------------

/** 手元で話を変える（URL が先に変わり、映像は後から読み込まれる）。 */
async function switchEpisode(ctx, partId) {
  ctx.video.partId = partId;
  ctx.video.ready = false;
  ctx.video.paused = true;
  ctx.video.time = 0;
  ctx.engine.playerEvent("emptied");
  await ctx.advance(1000);
  assert.deepEqual(ctx.kinds(), []);
  ctx.video.ready = true;
  ctx.engine.playerEvent("loadeddata");
}

test("手元で話を変えたら、読み込みを待って loaded を 1 回送る", async () => {
  const ctx = setup();

  await switchEpisode(ctx, "2");

  assert.deepEqual(ctx.kinds(), ["loaded"]);
  assert.equal(ctx.sent[0].fromPartId, "1");
  // 結果を待つ間は、読み込み直後の自動のイベントを送らない。
  ctx.video.paused = false;
  ctx.engine.playerEvent("playing");
  await ctx.advance(500);
  assert.deepEqual(ctx.kinds(), ["loaded"]);
});

test("話が変わったのを初めて見るのが loadeddata のときも、すぐに loaded を送る", async () => {
  const ctx = setup();

  // DMM TV: 古い video が消えてから新しい video が差し込まれるまで、プレイヤーが無い。
  ctx.gone = true;
  await ctx.advance(500);
  ctx.gone = false;
  ctx.video.partId = "2";
  ctx.video.paused = true;
  ctx.video.time = 0;
  ctx.engine.playerEvent("loadeddata");

  // 読み込みが終わったと分かっているので、様子見の 3 秒を待たない。
  assert.deepEqual(ctx.kinds(), ["loaded"]);
  assert.equal(ctx.sent[0].fromPartId, "1");
});

test("自分の loaded でルームが移ったら、待つ間に進んだ分を知らせる", async () => {
  const ctx = setup();
  await switchEpisode(ctx, "2");
  // 結果を待つ間に、視聴履歴の位置へ飛んで再生が始まった。
  ctx.video.time = 300;
  ctx.video.paused = false;

  ctx.engine.ack(
    "op1",
    "applied",
    "",
    ctx.state({ rev: 2, part_id: "2", time: 0, paused: true }),
  );

  assert.deepEqual(ctx.kinds(), ["loaded", "playing", "seek"]);
  assert.equal(ctx.engine.steady, false);
  // プレイヤーが自分で起こした再生とシークは、受け付けられても「再生」「スキップ」と通知しない。
  ctx.engine.ack("op2", "applied", "", ctx.state({ rev: 3, part_id: "2" }));
  ctx.engine.ack("op3", "applied", "", ctx.state({ rev: 4, part_id: "2" }));
  assert.deepEqual(ctx.applied, [["loaded", 1]]);
});

test("loaded の結果が遅れて送り直しても、前の 1 通が成立していたら話を移した本人になる", async () => {
  const ctx = setup();
  await switchEpisode(ctx, "2");
  // 視聴履歴の位置へ飛んで再生が始まった。サーバーが遅く、結果は 5 秒たっても届かない。
  ctx.video.time = 300;
  ctx.video.paused = false;
  await ctx.advance(5500);
  assert.deepEqual(ctx.kinds(), ["loaded", "loaded"]);

  // 1 通目は成立していた（結果が遅れて届く）。2 通目は、もう移っているので noop。
  const moved = ctx.state({ rev: 2, part_id: "2", time: 0, paused: true });
  ctx.engine.ack("op1", "applied", "", moved);
  ctx.engine.ack("op2", "noop", "", moved);

  // 移した本人として、待つ間に進んだ分を知らせる（合わせる側になって 0 秒へ引き戻されない）。
  assert.deepEqual(ctx.kinds(), ["loaded", "loaded", "playing", "seek"]);
  assert.ok(!ctx.commands.some((command) => command.startsWith("seek")));
});

test("先に誰かが同じ話へ移していたら、合わせる側になる", async () => {
  const ctx = setup();
  await switchEpisode(ctx, "2");
  ctx.video.time = 300;
  ctx.video.paused = false;

  ctx.engine.ack(
    "op1",
    "noop",
    "",
    ctx.state({ rev: 2, part_id: "2", time: 12, paused: false }),
  );
  await ctx.advance(1000);

  assert.deepEqual(ctx.kinds(), ["loaded"]);
  assert.match(ctx.commands.at(-1), /^seek:1[23]/);
});

test("ルームが別の話へ行っていたら、自分の loaded は通らず、ルームの話へ移る", async () => {
  const ctx = setup();
  ctx.router = true;
  await switchEpisode(ctx, "5");

  ctx.engine.ack(
    "op1",
    "rejected",
    "part_mismatch",
    ctx.state({ rev: 2, part_id: "2", time: 12 }),
  );
  await ctx.advance(500);

  assert.deepEqual(
    ctx.commands.filter((c) => c.startsWith("navigate")),
    ["navigate:2"],
  );
  // 別の話の位置を、今の動画には当てない。
  assert.deepEqual(
    ctx.commands.filter((c) => c.startsWith("seek") || c === "play"),
    [],
  );
});

test("loaded が届かなければ、ルームが元の話にいる間に 1 回だけ送り直す", async () => {
  const ctx = setup();
  await switchEpisode(ctx, "2");

  await ctx.advance(5500);
  assert.deepEqual(ctx.kinds(), ["loaded", "loaded"]);
  assert.equal(ctx.sent[1].fromPartId, "1");
  await ctx.advance(12_000);

  assert.deepEqual(ctx.kinds(), ["loaded", "loaded"]);
});

test("ルームが別の話へ移ったら、ページのルーターでそこへ移り、着いたら合わせる", async () => {
  const ctx = setup();
  ctx.router = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, part_id: "2", time: 5 }));
  await ctx.advance(500);
  assert.deepEqual(ctx.commands, ["navigate:2"]);

  ctx.video.partId = "2";
  ctx.video.ready = false;
  ctx.video.time = 0;
  ctx.video.paused = true;
  ctx.engine.playerEvent("emptied");
  await ctx.advance(1000);
  ctx.video.ready = true;
  ctx.engine.playerEvent("loadeddata");
  await ctx.advance(500);

  assert.deepEqual(ctx.kinds(), []);
  assert.ok(ctx.commands.includes("play"));
  assert.ok(ctx.commands.some((c) => c.startsWith("seek")));
});

test("ルーターが無いゲストは、少し待ってから読み込み直して入り直す", async () => {
  const ctx = setup();

  ctx.engine.remoteState(ctx.state({ rev: 2, part_id: "2", time: 5 }));
  await ctx.advance(5000);
  assert.deepEqual(ctx.commands, ["navigate:2"]);
  await ctx.advance(1500);

  assert.deepEqual(ctx.commands, ["navigate:2", "reload:2"]);
  assert.deepEqual(ctx.failed, []);
});

test("ホストは読み込み直さない（権限を失う）。移れなかったことを 1 回だけ知らせる", async () => {
  const ctx = setup();
  ctx.host = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, part_id: "2", time: 5 }));
  await ctx.advance(90_000);

  assert.ok(!ctx.commands.some((c) => c.startsWith("reload")));
  assert.deepEqual(ctx.failed, ["2"]);
  assert.deepEqual(ctx.kinds(), []);
  // 移れないまま、定期報告で前の話の状態を送らない。
  ctx.engine.heartbeat();
  assert.deepEqual(ctx.kinds(), []);
});

test("届いた「次の話」は、同じ話にいるときに 1 回だけ当てる", async () => {
  const ctx = setup();

  ctx.engine.remoteHint("next", "7");
  assert.deepEqual(ctx.commands, []);
  ctx.engine.remoteHint("next", "1");
  // 2 人が同時に押した。2 話進まないようにする。
  ctx.engine.remoteHint("next", "1");
  ctx.engine.remoteHint("next_thumbnail", "1");

  assert.deepEqual(ctx.commands, ["hint:next"]);
});

test("「次の話」を続けて押した人の 2 回目は、前の話を読み込んでいる途中でも当てる", async () => {
  const ctx = setup();

  ctx.engine.remoteHint("next", "1");
  // 2 話を読み込んでいる途中（話を移している途中）に、2 話からの「次の話」が届いた。
  ctx.video.partId = "2";
  ctx.video.ready = false;
  ctx.video.paused = true;
  ctx.engine.playerEvent("emptied");
  await ctx.advance(1500);
  ctx.engine.remoteHint("next", "2");

  assert.deepEqual(ctx.commands, ["hint:next", "hint:next"]);
  // 同じ話からの 2 通目（2 人が同時に押した）は当てない。
  ctx.engine.remoteHint("next", "2");
  assert.deepEqual(ctx.commands, ["hint:next", "hint:next"]);
});

test("合わせている途中に届いた「次の話」で移っても、ルームの話へ引き戻さない", async () => {
  const ctx = setup({ settle: true });

  ctx.engine.remoteHint("next", "1");
  await switchEpisode(ctx, "2");

  // 自分で移ったのと同じ扱い（最初に読み込み終えた人がルームを移す）。
  assert.deepEqual(ctx.kinds(), ["loaded"]);
  assert.ok(!ctx.commands.some((c) => c.startsWith("navigate")));
});

test("利用者が「次の話」を続けて押したら、2 回目も知らせる", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.engine.localHint("next");
  // 2 話を読み込んでいる途中に、もう一度押した。
  ctx.video.partId = "2";
  ctx.video.ready = false;
  ctx.engine.playerEvent("emptied");
  await ctx.advance(1500);
  ctx.engine.localHint("next");

  assert.deepEqual(ctx.kinds(), ["next", "next"]);
});

test("「次の話」を当てて移った先で、loaded を送る（最初の 1 人がルームを移す）", async () => {
  const ctx = setup();
  ctx.engine.remoteHint("next", "1");

  await switchEpisode(ctx, "2");

  assert.deepEqual(ctx.kinds(), ["loaded"]);
  assert.equal(ctx.sent[0].fromPartId, "1");
});

test("利用者が「次の話」を押したら、同じ話にいる人へ知らせる", async () => {
  const ctx = setup();
  ctx.active = true;

  ctx.engine.localHint("next");

  assert.deepEqual(ctx.kinds(), ["next"]);
  ctx.ackLast("applied");
  assert.deepEqual(ctx.applied, [["next", 1]]);
});

test("一方通行のゲストが自分でシークしたら、何度触っても待たずにすぐルームの位置へ戻す", async () => {
  const ctx = setup();
  ctx.blocked = true;
  const expected = () => 100 + (ctx.now - 1000) / 1000;

  for (let i = 0; i < 6; i += 1) {
    const before = ctx.commands.length;
    const notices = ctx.blockedNotices;
    ctx.active = true;
    ctx.video.time = expected() + 60;
    ctx.video.seeking = true;
    ctx.engine.playerEvent("seeking");
    ctx.video.seeking = false;
    ctx.engine.playerEvent("seeked");
    await ctx.advance(250);
    // 送らずに、すぐルームの位置へシークで戻す（触るたびに間隔が延びて取り残されない）。
    assert.equal(ctx.commands.length, before + 1, `${i + 1} 回目`);
    // 戻したシークが着く（利用者の操作の直後のまま）。これを利用者のシークと取り違えない。
    ctx.video.time = Number(ctx.commands.at(-1).split(":")[1]);
    ctx.video.seeking = true;
    ctx.engine.playerEvent("seeking");
    ctx.video.seeking = false;
    ctx.engine.playerEvent("seeked");
    await ctx.advance(2000);
    assert.equal(ctx.commands.length, before + 1, `${i + 1} 回目: 戻した後`);
    assert.equal(ctx.blockedNotices, notices + 1, `${i + 1} 回目: 知らせ`);
  }

  assert.deepEqual(ctx.kinds(), []);
});

test("一方通行のゲストのプレイヤーが戻したシークをキーフレームへ寄せ直しても、シークを続けない", async () => {
  const ctx = setup();
  ctx.blocked = true;
  const expected = () => 100 + (ctx.now - 1000) / 1000;

  ctx.active = true;
  ctx.video.time = expected() + 60;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(250);
  const before = ctx.commands.length;
  // 戻したシークを、プレイヤーが 2 秒手前のキーフレームへ寄せ直した（利用者の操作の直後のまま）。
  ctx.video.time = Number(ctx.commands.at(-1).split(":")[1]) - 2;
  ctx.video.seeking = true;
  ctx.engine.playerEvent("seeking");
  ctx.video.seeking = false;
  ctx.engine.playerEvent("seeked");
  await ctx.advance(1000);

  // 寄せ直しを利用者のシークと見なして待ちを戻すと、すぐまたシークして寄せ直される、を繰り返す。
  assert.equal(ctx.commands.length, before);
  assert.deepEqual(ctx.kinds(), []);
});

test("一方通行のゲストが話を変えても送らず、ルームが来なければ元の話へ戻る", async () => {
  const ctx = setup();
  ctx.blocked = true;
  ctx.router = true;

  ctx.video.partId = "2";
  ctx.engine.playerEvent("emptied");
  await ctx.advance(5000);
  assert.deepEqual(ctx.kinds(), []);
  assert.deepEqual(ctx.commands, []);
  await ctx.advance(1500);

  assert.deepEqual(ctx.kinds(), []);
  assert.deepEqual(ctx.commands, ["navigate:1"]);
  assert.equal(ctx.blockedNotices, 1);
});

test("一方通行のゲストは、ホストと同じ話へ進んだら合わせるだけ", async () => {
  const ctx = setup();
  ctx.blocked = true;
  ctx.engine.remoteHint("next", "1");

  ctx.video.partId = "2";
  ctx.video.time = 0;
  ctx.engine.playerEvent("emptied");
  await ctx.advance(2000);
  ctx.engine.remoteState(ctx.state({ rev: 2, part_id: "2", time: 3 }));
  await ctx.advance(8000);

  assert.deepEqual(ctx.kinds(), []);
  assert.ok(!ctx.commands.some((c) => c.startsWith("navigate")));
  assert.equal(ctx.blockedNotices, 0);
});

test("プレイヤーがまだ無い間（話の切り替えの途中）は、何もしない", async () => {
  const ctx = setup();
  ctx.gone = true;

  ctx.engine.remoteState(ctx.state({ rev: 2, paused: true }));
  await ctx.advance(3000);

  assert.deepEqual(ctx.commands, []);
  assert.deepEqual(ctx.kinds(), []);
  ctx.gone = false;
  await ctx.advance(500);
  assert.deepEqual(ctx.commands, ["pause"]);
});

test("退室したら、何も送らず何も動かさない", async () => {
  const ctx = setup();
  ctx.engine.stop();

  ctx.video.paused = true;
  ctx.engine.playerEvent("pause");
  ctx.engine.remoteState(ctx.state({ rev: 9, time: 900 }));
  ctx.engine.heartbeat();
  await ctx.advance(2000);

  assert.equal(ctx.engine.active, false);
  assert.deepEqual(ctx.commands, []);
  assert.deepEqual(ctx.kinds(), []);
});
