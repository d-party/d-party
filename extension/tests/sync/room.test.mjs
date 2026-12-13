/**
 * 少人数のルームで、同期の基本の流れを確かめる。本物の `RoomSession` を、偽のプレイヤー · 回線 ·
 * サーバーにつないで動かす（`harness.mjs`）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { World } from "./harness.mjs";

/** ホストと `guests` 人のゲストが入り、ホストが再生を始めて落ち着いたルーム。 */
async function room(
  t,
  { guests = 2, host = {}, guest = {}, world: options } = {},
) {
  const world = new World(t, options);
  const owner = world.client("host", {
    ...host,
    player: { time: 30, ...host.player },
  });
  owner.create();
  await world.advance(500);
  const joined = [];
  for (let i = 0; i < guests; i += 1) {
    const client = world.client(`guest${i + 1}`, guest);
    client.join();
    joined.push(client);
  }
  await world.advance(3000);
  owner.player.userPlay();
  await world.advance(6000);
  return { world, host: owner, guests: joined };
}

test("リアクションとエフェクトは送信できたときだけ個人の実績に数える", async (t) => {
  const { world, host } = await room(t, { guests: 0 });

  host.session.sendEffect("fireworks");
  host.session.sendReaction("fav");
  // エクストラリアクションは送るが、実績には数えない。
  host.session.sendReaction("2604");
  assert.deepEqual(host.sentEffects, ["fireworks"]);
  assert.deepEqual(host.sentReactions, ["fav"]);

  const send = host.socket.send;
  host.socket.send = () => {
    throw new Error("socket closed");
  };
  host.session.sendEffect("party");
  host.session.sendReaction("smile");
  host.socket.send = send;
  assert.deepEqual(host.sentEffects, ["fireworks"]);
  assert.deepEqual(host.sentReactions, ["fav"]);

  host.session.updateSetting({
    oneWay: false,
    ownerLeaveDelete: false,
    disableReaction: true,
  });
  await world.advance(1000);
  host.session.sendEffect("clap");
  host.session.sendReaction("cry");
  assert.deepEqual(host.sentEffects, ["fireworks"]);
  assert.deepEqual(host.sentReactions, ["fav"]);

  host.session.leave();
  host.session.sendEffect("party");
  host.session.sendReaction("thumbs_up");
  assert.deepEqual(host.sentEffects, ["fireworks"]);
  assert.deepEqual(host.sentReactions, ["fav"]);
});

test("入室したゲストは、ホストに聞かずにルームの位置へ合わせる", async (t) => {
  const { world, host, guests } = await room(t);

  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(host.operations(), ["playing"]);
  for (const guest of guests) assert.deepEqual(guest.operations(), []);
  // 入室のたびに聞き直さない（join の応答に載る状態に合わせる）。
  assert.equal(world.server.countSent("sync_response"), 0);
});

test("ゲストの停止は全員に 1 回ずつ届き、誰も送り返さない", async (t) => {
  const { world, host, guests } = await room(t, { guests: 4 });

  guests[0].player.userPause();
  await world.advance(4000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.paused, true);
  assert.deepEqual(guests[0].operations(), ["pause"]);
  assert.deepEqual(host.operations(), ["playing"]);
  for (const guest of guests.slice(1)) assert.deepEqual(guest.operations(), []);
  // 5 人のルームで、送り主以外の 4 人へ 1 回ずつ。
  assert.equal(world.server.countSent("video_operation", "pause"), 4);
});

test("シークと速度の変更も、操作した人の分だけがルームへ流れる", async (t) => {
  const { world, host, guests } = await room(t);

  guests[1].player.userSeek(600);
  await world.advance(4000);
  host.player.userRate(1.5);
  await world.advance(4000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.rate, 1.5);
  // 600 秒へ飛んで等速で 4 秒、1.5 倍速で 4 秒。
  assert.ok(Math.abs(world.server.position() - 610) < 2);
  assert.deepEqual(guests[1].operations(), ["seek"]);
  assert.deepEqual(host.operations(), ["playing", "ratechange"]);
  assert.deepEqual(guests[0].operations(), []);
});

test("反映が遅い端末でも、当てた操作を自分の操作として送り返さない", async (t) => {
  const { world, host, guests } = await room(t, {
    guest: {
      net: { up: 600, down: 700 },
      player: { applyDelay: 3000, eventDelay: 800, seekCost: 2500 },
    },
  });

  host.player.userPause();
  await world.advance(1500);
  // 遅い端末が停止を反映し終える前に、次の操作が重なる。
  host.player.userPlay();
  await world.advance(1000);
  host.player.userSeek(300);
  await world.advance(20_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(host.operations(), ["playing", "pause", "playing", "seek"]);
  for (const guest of guests) assert.deepEqual(guest.operations(), []);
});

test("同時に別々の操作をしても、全員が同じ状態に落ち着く", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 3,
    guest: { net: { up: 300, down: 300 } },
  });

  host.player.userPause();
  guests[0].player.userSeek(900);
  guests[1].player.userRate(2);
  await world.advance(8000);

  assert.deepEqual(world.outOfSync(), []);
  const state = world.server.state;
  assert.equal(state.paused, true);
  assert.equal(state.rate, 2);
  assert.ok(Math.abs(state.time - 900) < 1);
  // 3 つの操作が 1 回ずつ。行き違いを直すための送り直しは起きない。
  assert.equal(world.operations().length, 1 + 3);
});

test("ゲストの停止と行き違ったホストの定期報告で、再生に戻らない", async (t) => {
  const { world, host, guests } = await room(t, {
    host: { net: { up: 900, down: 900 } },
  });

  // ホストの定期報告（5 秒ごと）が飛んでいる最中に止める。
  await world.advance(3500);
  guests[0].player.userPause();
  await world.advance(12_000);

  assert.equal(world.server.state.paused, true);
  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(host.operations(), ["playing"]);
});

test("一方通行では、ゲストの操作は手元だけ戻して何も配らない", async (t) => {
  const { world, host, guests } = await room(t);
  host.session.updateSetting({
    oneWay: true,
    ownerLeaveDelete: false,
    disableReaction: false,
  });
  await world.advance(1000);

  guests[0].player.userPause();
  await world.advance(3000);
  guests[0].player.userSeek(1000);
  await world.advance(8000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(guests[0].operations(), []);
  assert.ok(guests[0].notices.includes("一方通行モードでは操作できません"));
  assert.equal(world.server.countSent("video_operation", "pause"), 0);
  assert.equal(world.server.countSent("video_operation", "seek"), 0);
});

test("配信を取りこぼしても、ホストの定期報告で追い付く", async (t) => {
  const { world, guests } = await room(t);
  let dropped = 0;
  guests[0].socket.dropIncoming = (message) => {
    if (message.action !== "video_operation" || message.operation !== "pause") {
      return false;
    }
    dropped += 1;
    return true;
  };

  guests[1].player.userPause();
  await world.advance(7000);

  assert.equal(dropped, 1);
  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(guests[0].operations(), []);
});

test("ホストがいなくても、pong の rev で取りこぼしに気付いて聞き直す", async (t) => {
  const { world, host, guests } = await room(t);
  // 配信が 1 人にだけ届かない（定期報告の配信も含めて）。
  assert.equal(host.session.isHost, true);
  guests[0].socket.dropIncoming = (message) =>
    message.action === "video_operation";

  guests[1].player.userPause();
  await world.advance(45_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.ok(world.server.countSent("sync_response") >= 1);
  assert.deepEqual(guests[0].operations(), []);
});

test("自動再生を止められた人は、止まったまま何も送らず、押せば追い付く", async (t) => {
  const { world, guests } = await room(t, {
    guest: { player: { canAutoplay: false } },
  });

  await world.advance(15_000);
  assert.equal(guests[0].player.paused, true);
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(guests[0].operations(), []);

  // 自分で再生を押した。ルームはもう再生中なので、送るものは無い。
  guests[0].player.userPlay();
  guests[1].player.userPlay();
  await world.advance(6000);

  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(guests[0].operations(), []);
});

test("読み込みが詰まった人は、ルームを巻き込まずに自分だけ追い付く", async (t) => {
  const { world, host, guests } = await room(t, { guests: 3 });
  const before = world.operations().length;

  guests[0].player.stall(6000);
  await world.advance(3000);
  guests[2].player.stall(4000);
  await world.advance(20_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.operations().length, before);
  assert.deepEqual(host.operations(), ["playing"]);
  assert.ok(guests[0].player.commands.includes("seek"));
});

test("シークがキーフレームへ寄るプレイヤーでも、寄った位置を送り返さない", async (t) => {
  const { world, host, guests } = await room(t, {
    guest: { player: { snap: 2 } },
  });

  host.player.userSeek(501);
  await world.advance(10_000);

  assert.deepEqual(host.operations(), ["playing", "seek"]);
  for (const guest of guests) assert.deepEqual(guest.operations(), []);
  // 寄る分だけはずれる（合わせ直しは間隔を空けて試すだけで、連打しない）。
  assert.deepEqual(world.outOfSync(1.6), []);
  for (const guest of guests) {
    const seeks = guest.player.commands.filter((c) => c === "seek").length;
    assert.ok(seeks <= 8, `seek ${seeks} 回`);
  }
});

test("当てた状態に逆らうプレイヤーがいても、ルームへ流れる量は頭打ちになる", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 3,
    guest: { player: { fights: true } },
  });

  // 再生を当てられるたびに自分で止まるプレイヤーが 3 台。ホストは 1 分間、3 秒ごとに再生を押す。
  for (let i = 0; i < 20; i += 1) {
    host.player.userPlay();
    await world.advance(3000);
  }

  // 利用者の操作を伴わない変化を送れるのは、1 台あたり続けて 4 回 + 10 秒に 1 回まで。
  for (const guest of guests) {
    const sent = guest.operations().length;
    assert.ok(sent >= 1 && sent <= 4 + 7, `${guest.name}: ${sent} 件`);
  }
  assert.deepEqual(world.server.throttled, []);
});

test("Pod の入れ替えで全員が切れても、何も送らずに同じ位置へ戻る", async (t) => {
  const { world, host, guests } = await room(t, { guests: 5 });
  const before = world.operations().length;
  const members = world.server.members.size;

  world.server.restart();
  await world.advance(30_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.operations().length, before);
  // 同じ参加者として戻る（人数は増えない · ホストはホストのまま）。
  assert.equal(world.server.members.size, members);
  assert.equal(host.session.isHost, true);
  for (const client of [host, ...guests]) {
    assert.ok(client.statuses.includes("reconnecting"));
    assert.equal(client.statuses.at(-1), "connected");
  }
  // 戻った人は聞き直さない（join の応答に載る状態に合わせる）。
  assert.equal(world.server.countSent("sync_response"), 0);
});

test("閉じかけの接続へ操作を送っても、「通信が終了」とは出さずに再接続する", async (t) => {
  const { world, guests } = await room(t);
  const [guest] = guests;

  world.server.restart();
  // サーバーの close フレームが届き、閉じ終わるまでの隙間に操作した。
  while (!guest.socket.connection?.closing) await world.advance(5);
  guest.player.userPause();
  await world.advance(30_000);

  assert.ok(
    !guest.notices.some((notice) => notice.includes("通信が終了")),
    guest.notices.join(" / "),
  );
  assert.equal(guest.statuses.at(-1), "connected");
  assert.deepEqual(world.outOfSync(), []);
});

test("切れている間にルームが進んでいても、戻ったらそこへ合わせる", async (t) => {
  const { world, guests } = await room(t);

  world.server.restart();
  await world.advance(200);
  // 先に戻った人が操作する。
  await world.advance(4000);
  guests[0].player.userSeek(1200);
  await world.advance(1000);
  guests[0].player.userPause();
  await world.advance(30_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.paused, true);
  assert.ok(Math.abs(world.server.state.time - 1201) < 2);
});

test("サーバーの処理が遅くても、同じ状態に落ち着く", async (t) => {
  const world = new World(t, { seed: 7 });
  world.serverDelay = () => world.between(0, 2000);
  const host = world.client("host", { player: { time: 30 } });
  host.create();
  await world.advance(3000);
  const guests = [1, 2, 3, 4].map((i) => world.client(`guest${i}`));
  for (const guest of guests) guest.join();
  await world.advance(8000);

  host.player.userPlay();
  await world.advance(3000);
  guests[0].player.userSeek(400);
  guests[1].player.userPause();
  await world.advance(2500);
  guests[2].player.userPlay();
  await world.advance(25_000);

  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.paused, false);
  assert.equal(world.operations().length, 4);
  assert.deepEqual(world.server.throttled, []);
});

test("操作の通知は、サーバーが受け付けた操作の分だけ出る", async (t) => {
  const { world, host, guests } = await room(t);
  const before = world.server.countSent("operation_notification");

  host.player.userPause();
  await world.advance(3000);
  guests[0].player.userSeek(100);
  await world.advance(3000);

  // 3 人のルームで、2 つの操作がほかの 2 人へ。
  assert.equal(world.server.countSent("operation_notification") - before, 4);
  assert.ok(host.notices.includes("停止"));
  assert.ok(guests[0].notices.includes("スキップ"));
});

// --- 話の切り替え --------------------------------------------------------------

test("dアニメストア: 「次の話」は全員で移り、最初に移り終えた 1 人がルームを移す", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 4,
    host: { player: { hints: true, autoplay: true } },
    guest: { player: { hints: true, autoplay: true } },
  });

  guests[0].clickNext();
  await world.advance(12_000);

  assert.equal(world.server.state.part_id, "2");
  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.state.paused, false);
  // 「次の話」は 4 人へ 1 回ずつ。loaded は全員が送るが、配られるのは最初の 1 件だけ。
  assert.equal(world.server.countSent("video_operation", "next"), 4);
  assert.equal(world.server.countSent("video_operation", "loaded"), 4);
  for (const client of [host, ...guests]) assert.deepEqual(client.reloads, []);
});

test("dアニメストア: 2 人が同時に「次の話」を押しても、1 話しか進まない", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 3,
    host: { player: { hints: true } },
    guest: { player: { hints: true }, net: { up: 200, down: 200 } },
  });

  host.clickNext();
  guests[0].clickNext();
  await world.advance(12_000);

  assert.equal(world.server.state.part_id, "2");
  assert.deepEqual(world.outOfSync(), []);
});

for (const gap of [800, 1500, 4000, 8000]) {
  test(`dアニメストア: 「次の話」を ${gap} ms おいて続けて押しても、全員が同じ話へ移る`, async (t) => {
    const player = { hints: true, autoplay: true };
    const { world, host, guests } = await room(t, {
      guests: 3,
      host: { player },
      guest: { player, net: { up: 80, down: 80 } },
    });

    guests[0].clickNext();
    await world.advance(gap);
    guests[0].clickNext();
    await world.advance(25_000);

    assert.equal(world.server.state.part_id, "3");
    assert.deepEqual(world.outOfSync(), []);
    for (const client of [host, ...guests]) {
      // 誰も読み込み直さず（入り直すと別の参加者になる）、ホストも取り残されない。
      assert.deepEqual(client.reloads, [], client.name);
      assert.ok(
        !client.notices.some((notice) => notice.includes("移れません")),
        client.name,
      );
    }
  });
}

test("全員が見終えた後に誰かが再生を押したら、全員が頭から見直す", async (t) => {
  const player = { duration: 60 };
  const { world, host, guests } = await room(t, {
    guests: 3,
    host: { player },
    guest: { player },
  });
  await world.advance(40_000);
  assert.equal(world.server.state.paused, true);

  // 見終えた動画の再生は、頭へ戻ってから始まる。
  guests[1].player.userPlay();
  await world.advance(10_000);

  assert.equal(world.server.state.paused, false);
  assert.ok(world.server.position() < 15, `${world.server.position()}`);
  assert.deepEqual(world.outOfSync(), []);
  for (const client of [host, ...guests]) {
    assert.equal(client.player.read().paused, false, client.name);
  }
});

test("DMM TV: 誰かが別の話を選んだら、全員がルーターでそこへ移る", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 3,
    host: { player: { router: true } },
    guest: { player: { router: true, autoplay: true } },
  });

  guests[1].player.userNavigate("7");
  await world.advance(12_000);

  assert.equal(world.server.state.part_id, "7");
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(guests[1].operations(), ["loaded", "playing"]);
  assert.deepEqual(host.operations(), ["playing"]);
  assert.ok(host.player.commands.includes("navigate"));
  for (const client of [host, ...guests]) assert.deepEqual(client.reloads, []);
});

test("DMM TV: 話を変えた本人の位置（視聴履歴の位置）が、ルームの位置になる", async (t) => {
  const { world, guests } = await room(t, {
    host: { player: { router: true, autoplay: true, historySeek: 50 } },
    guest: { player: { router: true, autoplay: true, historySeek: 700 } },
  });

  guests[0].player.userNavigate("3");
  await world.advance(15_000);

  assert.equal(world.server.state.part_id, "3");
  assert.deepEqual(world.outOfSync(), []);
  // 追従した人たちの視聴履歴の位置（50 秒 · 700 秒）へは引きずられない。
  assert.ok(
    Math.abs(world.server.position() - 713) < 4,
    `${world.server.position()}`,
  );
  for (const guest of guests.slice(1)) assert.deepEqual(guest.operations(), []);
});

test("最後まで再生して全員が同時に次の話へ進んでも、ルームを移すのは 1 人だけ", async (t) => {
  const player = {
    duration: 60,
    autoAdvance: 1500,
    autoplay: true,
    router: true,
  };
  const { world, host, guests } = await room(t, {
    guests: 5,
    host: { player },
    guest: { player },
  });

  // 30 秒から再生を始めたので、約 30 秒後に終わって次の話へ進む。
  await world.advance(45_000);

  assert.equal(world.server.state.part_id, "2");
  assert.equal(world.server.state.paused, false);
  assert.deepEqual(world.outOfSync(), []);
  assert.equal(world.server.countSent("video_operation", "loaded"), 5);
  for (const client of [host, ...guests]) {
    assert.deepEqual(client.reloads, []);
    assert.ok(!client.player.commands.includes("navigate"));
  }
});

test("全員が最後まで見終えたら、タイムラインは終わりで止まり、後から入った人は再生を始めない", async (t) => {
  // 最終話など、見終えても次の話へ進まない動画。
  const player = { duration: 60 };
  const { world, host, guests } = await room(t, {
    guests: 3,
    host: { player },
    guest: { player, net: { up: 120, down: 120 } },
  });

  // 30 秒から再生を始めたので、約 30 秒後に終わる。
  await world.advance(40_000);

  // サーバーは動画の長さを知らない。見終えた人の知らせで、タイムラインが終わりで止まる。
  assert.equal(world.server.state.paused, true);
  assert.ok(Math.abs(world.server.state.time - 60) < 0.01);
  // 止まるのは 1 回だけ（最初に成立した 1 人の分が、ほかの 3 人へ配られる）。
  assert.equal(world.server.countSent("video_operation", "ended"), 3);
  // 誰も手前で止められていない（止めると、ページが次の話へ自動で進まなくなる）。
  for (const client of [host, ...guests]) {
    assert.equal(client.player.ended, true, client.name);
    assert.ok(!client.player.commands.includes("pause"), client.name);
    assert.ok(!client.notices.some((notice) => notice.includes("停止")));
  }

  const late = world.client("late", { player });
  late.join();
  await world.advance(15_000);

  const snapshot = late.player.read();
  assert.equal(snapshot.paused, true);
  assert.ok(snapshot.time >= 59.4, `${snapshot.time}`);
  assert.ok(!late.player.commands.includes("play"));
  assert.deepEqual(late.operations(), []);
});

test("2 人が同時に別々の話を選んだら、先に届いた方へ全員が揃う", async (t) => {
  const { world, host, guests } = await room(t, {
    guests: 3,
    host: { player: { router: true } },
    guest: { player: { router: true }, net: { up: 250, down: 250 } },
  });

  guests[0].player.userNavigate("5");
  guests[1].player.userNavigate("9");
  await world.advance(20_000);

  const part = world.server.state.part_id;
  assert.ok(part === "5" || part === "9");
  assert.deepEqual(world.outOfSync(), []);
  // 通らなかった方は、ルームの話へ移り直している。
  const loser = part === "5" ? guests[1] : guests[0];
  assert.ok(loser.player.commands.includes("navigate"));
  assert.deepEqual(host.operations(), ["playing"]);
});

test("ルーターも「次の話」も使えないゲストは、読み込み直して入り直す", async (t) => {
  const { world, host, guests } = await room(t, {
    host: { player: { router: true } },
    guest: { player: { router: false, hints: false } },
  });

  host.player.userNavigate("4");
  await world.advance(20_000);

  assert.equal(world.server.state.part_id, "4");
  assert.deepEqual(world.outOfSync(), []);
  for (const guest of guests) {
    assert.deepEqual(guest.reloads, ["4"]);
    assert.deepEqual(guest.operations(), []);
  }
});

test("移れないホストは読み込み直さず、ルームを前の話へ引き戻しもしない", async (t) => {
  const { world, host, guests } = await room(t, {
    host: { player: { router: false, hints: false } },
    guest: { player: { router: true } },
  });

  guests[0].player.userNavigate("4");
  await world.advance(30_000);

  assert.equal(world.server.state.part_id, "4");
  assert.deepEqual(host.reloads, []);
  assert.equal(host.player.partId, "1");
  assert.ok(
    host.notices.some((notice) => notice.includes("自動で移れませんでした")),
  );
  // ホストの定期報告（前の話の位置）は止まっている。ゲスト同士は合っている。
  for (const guest of guests) assert.equal(guest.player.partId, "4");
  const position = world.server.position();
  for (const guest of guests) {
    assert.ok(Math.abs(guest.player.currentTime() - position) < 0.6);
  }
});

test("ルームと違う話のページで入室した人は、ルームの話へ移ってから合わせる", async (t) => {
  const { world, host } = await room(t, {
    host: { player: { router: true } },
  });
  host.player.userNavigate("6");
  await world.advance(8000);

  // 古い共有リンク（前の話）から入ってきた。
  const late = world.client("late", { player: { partId: "1", router: true } });
  late.join();
  await world.advance(12_000);

  assert.equal(world.server.state.part_id, "6");
  assert.deepEqual(world.outOfSync(), []);
  assert.deepEqual(late.operations(), []);
});

test("自分のリアクション · エフェクトは自分の画面に出してから送り、リアクション禁止のルームでは送らない", async (t) => {
  const { world, host, guests } = await room(t, { guests: 1 });
  const guest = guests[0];

  guest.session.sendReaction("smile");
  assert.equal(guest.session.sendEffect("fireworks"), true);
  await world.advance(1000);
  assert.deepEqual(guest.shown, ["reaction:smile", "effect:fireworks"]);
  assert.equal(world.server.receivedFrom(guest.userId, "reaction").length, 1);
  assert.equal(world.server.receivedFrom(guest.userId, "effect").length, 1);

  host.session.updateSetting({
    oneWay: false,
    ownerLeaveDelete: false,
    disableReaction: true,
  });
  await world.advance(1000);
  guest.session.sendReaction("smile");
  assert.equal(guest.session.sendEffect("clap"), true);
  await world.advance(1000);

  // 自分の画面には出る。ルームへは送らない。
  assert.deepEqual(guest.shown.slice(2), ["reaction:smile", "effect:clap"]);
  assert.equal(world.server.receivedFrom(guest.userId, "reaction").length, 1);
  assert.equal(world.server.receivedFrom(guest.userId, "effect").length, 1);
});

test("入室する前は、リアクション · エフェクトを出さず送らない（エフェクトのボタンは待ち時間に入らない）", async (t) => {
  const world = new World(t);
  const client = world.client("solo");

  client.session.sendReaction("smile");
  assert.equal(client.session.sendEffect("fireworks"), false);
  await world.advance(1000);

  assert.deepEqual(client.shown, []);
  assert.equal(world.server.received.length, 0);
});

test("常設ルームに別の作品が読み込まれたら、知らせてから新しい集まりへ移る", async (t) => {
  const { world, guests } = await room(t, { guests: 1 });
  const [guest] = guests;

  // 前の集まりを閉じる直前に、サーバーは移動と削除を続けて送る。
  guest.socket.connection.deliver({
    action: "room_moved",
    service: "dmm-tv",
    part_id: "s1/c4",
    room_id: "room-2",
    title: "月面喫茶 第4話",
    user: { user_id: "x", user_name: "mio" },
  });
  guest.socket.connection.deliver({
    action: "server_message",
    message_type: "room_deleted",
  });
  await world.advance(1000);

  assert.equal(guest.session.inRoom, false);
  assert.ok(guest.notices.some((notice) => notice.includes("移動します")));
  // 移動を知っている版は、削除の知らせを出さない。
  assert.ok(!guest.notices.includes("ルームが削除されました"));
  // 知らせを読む間は待つ。
  assert.deepEqual(guest.moves, []);
  await world.advance(3000);
  assert.deepEqual(guest.moves, [
    { service: "dmm-tv", partId: "s1/c4", roomId: "room-2" },
  ]);
});

test("新しい集まりへ移るのを待つ間にやめたら（再生ページを離れた · 別のルームへ入った）、移らない", async (t) => {
  const { world, guests } = await room(t, { guests: 2 });
  const moved = {
    action: "room_moved",
    service: "anime-store",
    part_id: "9",
    room_id: "room-2",
    user: { user_id: "x", user_name: "mio" },
  };
  for (const guest of guests) guest.socket.connection.deliver(moved);
  await world.advance(1000);

  // 待っている間だけ取り消せる。
  assert.equal(guests[0].session.cancelMove(), true);
  assert.equal(guests[0].session.cancelMove(), false);
  // 自分で別のルームへ入ったら、そちらを優先する。
  guests[1].session.joinRoom("another-room");
  await world.advance(5000);

  assert.deepEqual(guests[0].moves, []);
  assert.deepEqual(guests[1].moves, []);
});

test("常設ルームに読み込めなければ、作成画面へ戻して接続の失敗とは言わない", async (t) => {
  const world = new World(t);
  const host = world.client("host", { player: { time: 30 } });
  const sent = [];
  const send = host.socket.send.bind(host.socket);
  host.socket.send = (message) => {
    sent.push(message);
    send(message);
  };
  // サーバーが断ったときの応答（`failed_load` の後に接続を閉じる）をまねる。
  host.socket.dropIncoming = (message) => message.action !== "server_message";

  host.session.createRoom("1", "作品", undefined, {
    code: "abcdefghijkl",
    ownerKey: "k".repeat(43),
  });
  await world.advance(200);
  assert.equal(sent[0].fixed_code, "abcdefghijkl");
  assert.equal(sent[0].owner_key, "k".repeat(43));
  host.socket.connection.deliver({
    action: "server_message",
    message_type: "failed_load",
  });
  host.socket.connection.closeFromServer(1000);
  await world.advance(1000);

  assert.equal(host.session.inRoom, false);
  assert.equal(host.resets, 1);
  assert.ok(
    host.notices.some((n) => n.startsWith("常設ルームに読み込めませんでした")),
  );
  assert.ok(!host.notices.includes("サーバーへの接続に失敗しました"));
});

test("ルームを作る回数の上限で断られたら、作成画面へ戻して接続の失敗とは言わない", async (t) => {
  const world = new World(t);
  const host = world.client("host", { player: { time: 30 } });
  // サーバーが断ったときの応答（`failed_create` の後に 1008 で閉じる）をまねる。
  host.socket.dropIncoming = (message) => message.action !== "server_message";

  host.session.createRoom("1", "作品");
  await world.advance(200);
  host.socket.connection.deliver({
    action: "server_message",
    message_type: "failed_create",
  });
  host.socket.connection.closeFromServer(1008);
  await world.advance(1000);

  assert.equal(host.session.inRoom, false);
  assert.equal(host.resets, 1);
  assert.ok(
    host.notices.some((n) => n.startsWith("ルームを作った回数が多すぎます")),
  );
  assert.ok(!host.notices.includes("サーバーへの接続に失敗しました"));
});

test("ふつうのルームでは、共有パネルに常設ルームを出さない", async (t) => {
  const { host } = await room(t, { guests: 0 });
  // 偽のサーバーは常設ルームを知らない（ふつうのルーム）。
  assert.equal(host.fixedRoom, null);
});
