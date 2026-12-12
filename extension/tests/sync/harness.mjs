/**
 * 同期のテストの土台。本物の `RoomSession`（と `SyncEngine` · `ServerClock`）を、偽のプレイヤー ·
 * 偽の回線 · 偽のサーバー（`fakeServer.mjs`）につないで、仮想の時間の上で動かす。
 *
 * 参加者ごとに、回線の遅れ（上り · 下り）· 時計のずれ · プレイヤーの遅さ（再生 / 停止が反映される
 * までの時間 · シークにかかる時間 · イベントが届くまでの時間 · 読み込みにかかる時間）を変えられる。
 */

import { RoomSession } from "@/application/RoomSession";

import { FakeServer } from "./fakeServer.mjs";

const START = 1_700_000_000_000;
/** 利用者の操作のあと、ブラウザが「操作の直後」とみなす時間（Chrome の transient activation）。 */
const ACTIVATION_MS = 5000;
/** サーバーの close フレームが届いてから閉じ終わる（onclose）まで。その間は CLOSING で、送ると投げる。 */
const CLOSE_HANDSHAKE_MS = 150;

/** 再現できる乱数（mulberry32）。 */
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

const clone = (message) => JSON.parse(JSON.stringify(message));

export class World {
  /** `t` は node:test のテストコンテキスト。タイマーと時計を仮想のものに差し替える。 */
  constructor(t, { seed = 1, serverDelay = () => 1 } = {}) {
    t.mock.timers.enable({
      apis: ["setTimeout", "setInterval", "Date"],
      now: START,
    });
    this.timers = t.mock.timers;
    this.random = prng(seed);
    t.mock.method(Math, "random", this.random);
    globalThis.window = globalThis;
    // サーバーの時計は、どの参加者の時計とも合っていない。
    this.server = new FakeServer({ now: () => Date.now() + 123_456 });
    /** サーバーが 1 件を処理するのにかかる時間（ms）。 */
    this.serverDelay = serverDelay;
    this.clients = [];
  }

  between(low, high) {
    return low + this.random() * (high - low);
  }

  /** 参加者の回線。`live.mjs` は、これを本物の WebSocket に差し替える。 */
  socket(net) {
    return new FakeSocket(this, net);
  }

  get roomId() {
    return this.server.roomId;
  }

  client(name, options = {}) {
    const client = new Client(this, name, options);
    this.clients.push(client);
    return client;
  }

  /** 仮想の時間を進める。Promise の続き（ページのルーターの応答など）も途中で流す。 */
  async advance(ms, step = 10) {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      this.timers.tick(Math.min(step, ms - elapsed));
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  /** 利用者の操作以外で送られた `video_operation`（ホストの定期報告を除く）。 */
  operations() {
    return this.server.received
      .filter(
        ({ message }) =>
          message.action === "video_operation" && message.operation !== "sync",
      )
      .map(({ userId, message }) => ({ userId, operation: message.operation }));
  }

  /** 全員のプレイヤーが、サーバーの再生状態と同じ所にいるか。合っていない人の一覧を返す。 */
  outOfSync(tolerance = 0.6) {
    const state = this.server.state;
    const expected = this.server.position();
    const problems = [];
    for (const client of this.clients) {
      if (client.left) continue;
      const snapshot = client.player.read();
      const where = `${client.name} (${JSON.stringify(snapshot)})`;
      if (!snapshot || snapshot.partId !== state.part_id) {
        problems.push(`${where}: 話が違う（ルームは ${state.part_id}）`);
      } else if (snapshot.paused !== state.paused && !snapshot.ended) {
        problems.push(`${where}: 再生 / 停止が違う`);
      } else if (Math.abs(snapshot.rate - state.rate) > 0.001) {
        problems.push(`${where}: 速度が違う（ルームは ${state.rate}）`);
      } else if (
        !snapshot.ended &&
        Math.abs(snapshot.time - expected) > tolerance
      ) {
        problems.push(
          `${where}: 位置が違う（ルームは ${expected.toFixed(2)}）`,
        );
      }
    }
    return problems;
  }
}

/** `PartySocket`。上り · 下りの遅れを付け、同じ接続の中では順番を保つ。 */
class FakeSocket {
  constructor(world, { up = 30, down = 30, jitter = 0.3 } = {}) {
    this.world = world;
    this.up = up;
    this.down = down;
    this.jitter = jitter;
    this.connection = null;
    this.sentCount = 0;
    this.dropIncoming = null;
  }

  delay(base) {
    return base * (1 + this.world.between(-this.jitter, this.jitter));
  }

  /** `queue` の順番を保ったまま、`delayMs` 後に `run` を呼ぶ。 */
  schedule(queue, delayMs, run) {
    const at = Math.max(Date.now() + delayMs, queue.last + 0.001);
    queue.last = at;
    setTimeout(run, at - Date.now());
  }

  connect(handlers) {
    this.abandon();
    const connection = {
      handlers,
      open: false,
      alive: true,
      inbound: { last: 0 },
      outbound: { last: 0 },
      deliver: (message) => {
        // 配信の取りこぼしをまねる（テストが `dropIncoming` を差し込む）。
        if (this.dropIncoming?.(message)) return;
        const copy = clone(message);
        this.schedule(connection.inbound, this.delay(this.down), () => {
          if (connection.alive) handlers.onMessage(copy);
        });
      },
      closeFromServer: (code) => {
        this.schedule(connection.inbound, this.delay(this.down), () => {
          if (!connection.alive) return;
          connection.closing = true;
          setTimeout(() => {
            if (!connection.alive) return;
            connection.alive = false;
            handlers.onClose(code);
          }, CLOSE_HANDSHAKE_MS);
        });
      },
    };
    this.connection = connection;
    this.world.server.attach(connection);
    setTimeout(
      () => {
        if (!connection.alive) return;
        connection.open = true;
        handlers.onOpen?.();
      },
      this.delay(this.up + this.down),
    );
  }

  send(message) {
    const connection = this.connection;
    if (!connection?.alive || connection.closing) {
      throw new Error("socket not writable");
    }
    this.sentCount += 1;
    const copy = clone(message);
    const delay = this.delay(this.up) + this.world.serverDelay();
    this.schedule(connection.outbound, delay, () => {
      if (connection.alive) this.world.server.receive(connection, copy);
    });
  }

  close() {
    const connection = this.connection;
    if (!connection?.alive) return;
    connection.alive = false;
    this.world.server.detach(connection);
    setTimeout(() => connection.handlers.onClose(1005), 1);
  }

  abandon() {
    const connection = this.connection;
    this.connection = null;
    if (!connection?.alive) return;
    connection.alive = false;
    this.world.server.detach(connection);
  }
}

/**
 * `PlayerController` を実装した、video 要素のまね。頼まれた操作は `applyDelay` だけ遅れて反映され、
 * イベントは `eventDelay` だけ遅れて届く。`user*` は利用者の操作（そのあと 5 秒は「操作の直後」）。
 */
export class FakePlayer {
  constructor(world, options = {}) {
    this.world = world;
    this.partId = options.partId ?? "1";
    this.duration = options.duration ?? 1440;
    /** play() / pause() が反映されるまで（ms）。 */
    this.applyDelay = options.applyDelay ?? 0;
    /** シークが終わるまで（ms）。その間、映像は止まる。 */
    this.seekCost = options.seekCost ?? 100;
    /** イベントが届くまで（ms）。 */
    this.eventDelay = options.eventDelay ?? 5;
    /** 話の読み込みにかかる時間（ms）。 */
    this.loadTime = options.loadTime ?? 800;
    /** ページを読み込み直さずに任意の話へ移れるか（DMM TV のルーター）。 */
    this.router = options.router ?? false;
    /** 「次の話」のボタンを押して移れるか（dアニメストア）。 */
    this.hints = options.hints ?? false;
    /** 読み込み後に自分で再生を始めるか。 */
    this.autoplay = options.autoplay ?? false;
    /** 読み込み後に自分で飛ぶ位置（DMM TV の視聴履歴）。無ければ null。 */
    this.historySeek = options.historySeek ?? null;
    /** 再生を頼まれても、すぐ自分で止めるプレイヤー（当てた状態に逆らう）。 */
    this.fights = options.fights ?? false;
    /** シークが寄る間隔（秒。キーフレーム）。0 なら寄らない。 */
    this.snap = options.snap ?? 0;
    /** 再生が自動で許されているか。false なら play() は何も起こさない。 */
    this.canAutoplay = options.canAutoplay ?? true;
    /** 最後まで再生したら、自分で次の話へ進むまでの時間（ms）。null なら進まない。 */
    this.autoAdvance = options.autoAdvance ?? null;

    this.time = options.time ?? 0;
    this.at = Date.now();
    this.paused = options.paused ?? true;
    this.rate = 1;
    this.ready = options.ready ?? true;
    this.seeking = false;
    this.ended = false;
    this.stalledUntil = 0;
    this.activeUntil = 0;
    this.onEvent = null;
    this.onReload = null;
    this.generation = 0;
    this.commands = [];
    setInterval(() => this.heartbeat(), 250);
  }

  get running() {
    return (
      !this.paused &&
      !this.seeking &&
      this.ready &&
      Date.now() >= this.stalledUntil
    );
  }

  currentTime() {
    if (!this.running) return this.time;
    return Math.min(
      this.time + ((Date.now() - this.at) / 1000) * this.rate,
      this.duration,
    );
  }

  /** 進んだ分を `time` へ反映してから、状態を変える。 */
  freeze() {
    this.time = this.currentTime();
    this.at = Date.now();
  }

  fire(event) {
    const generation = this.generation;
    setTimeout(() => {
      if (generation === this.generation) this.onEvent?.(event);
    }, this.eventDelay);
  }

  heartbeat() {
    if (this.stalledUntil && Date.now() >= this.stalledUntil) {
      this.stalledUntil = 0;
      this.at = Date.now();
    }
    if (!this.running) return;
    if (this.currentTime() >= this.duration) {
      this.freeze();
      this.paused = true;
      this.ended = true;
      this.fire("pause");
      this.fire("ended");
      if (this.autoAdvance !== null) {
        const next = String(Number(this.partId) + 1);
        setTimeout(() => this.load(next), this.autoAdvance);
      }
      return;
    }
    this.fire("timeupdate");
  }

  setPaused(paused) {
    if (this.paused === paused) return;
    this.freeze();
    // 見終えた動画の再生は、頭へシークしてから始まる（Chrome の play()）。
    if (!paused && this.ended) this.doSeek(0);
    this.paused = paused;
    if (paused) this.fire("pause");
    else {
      this.fire("play");
      this.fire("playing");
    }
  }

  doSeek(time) {
    this.freeze();
    const target =
      this.snap > 0 ? Math.round(time / this.snap) * this.snap : time;
    this.time = Math.min(Math.max(target, 0), this.duration);
    this.ended = false;
    this.seeking = true;
    this.fire("seeking");
    const generation = this.generation;
    setTimeout(() => {
      if (generation !== this.generation) return;
      this.seeking = false;
      this.at = Date.now();
      this.fire("seeked");
    }, this.seekCost);
  }

  /** 話を読み込む（URL が先に変わり、映像は `loadTime` 後に使えるようになる）。 */
  load(partId) {
    this.generation += 1;
    const generation = this.generation;
    this.partId = partId;
    this.time = 0;
    this.at = Date.now();
    this.paused = true;
    this.rate = 1;
    this.ready = false;
    this.seeking = false;
    this.ended = false;
    this.fire("emptied");
    setTimeout(() => {
      if (generation !== this.generation) return;
      this.ready = true;
      this.fire("loadeddata");
      this.fire("canplay");
      if (this.autoplay) {
        setTimeout(() => {
          if (generation === this.generation) this.setPaused(false);
        }, 50);
      }
      if (this.historySeek !== null) {
        const position = this.historySeek;
        setTimeout(() => {
          if (generation === this.generation) this.doSeek(position);
        }, 300);
      }
    }, this.loadTime);
  }

  /** 読み込みが詰まって、`ms` の間だけ映像が止まる。 */
  stall(ms) {
    this.freeze();
    this.stalledUntil = Date.now() + ms;
    this.fire("waiting");
  }

  // --- 利用者の操作 -----------------------------------------------------------

  activate() {
    this.activeUntil = Date.now() + ACTIVATION_MS;
  }

  userActive() {
    return Date.now() < this.activeUntil;
  }

  userPlay() {
    this.activate();
    this.setPaused(false);
  }

  userPause() {
    this.activate();
    this.setPaused(true);
  }

  userSeek(time) {
    this.activate();
    this.doSeek(time);
  }

  userRate(rate) {
    this.activate();
    this.freeze();
    this.rate = rate;
    this.fire("ratechange");
  }

  /** 利用者が別の話を選んだ（DMM TV のエピソード一覧など）。 */
  userNavigate(partId) {
    this.activate();
    this.load(partId);
  }

  // --- PlayerController -------------------------------------------------------

  read() {
    return {
      partId: this.partId,
      time: this.currentTime(),
      duration: this.duration,
      paused: this.paused,
      rate: this.rate,
      // Chrome は、シーク先の映像を持つまで readyState を HAVE_METADATA へ下げる。
      ready: this.ready && !this.seeking,
      seeking: this.seeking,
      ended: this.ended,
    };
  }

  getOption() {
    return {
      time: this.currentTime(),
      src: null,
      paused: this.paused,
      rate: this.rate,
      part_id: this.partId,
    };
  }

  getTitle() {
    return `第${this.partId}話`;
  }

  later(run) {
    const generation = this.generation;
    if (this.applyDelay === 0) run();
    else {
      setTimeout(() => {
        if (generation === this.generation) run();
      }, this.applyDelay);
    }
  }

  play() {
    this.commands.push("play");
    this.later(() => {
      if (!this.canAutoplay && !this.userActive()) return;
      this.setPaused(false);
      if (this.fights) setTimeout(() => this.setPaused(true), 100);
    });
  }

  pause() {
    this.commands.push("pause");
    this.later(() => this.setPaused(true));
  }

  seek(time) {
    this.commands.push("seek");
    this.doSeek(time);
  }

  setRate(rate) {
    this.commands.push("rate");
    this.freeze();
    this.rate = rate;
    this.fire("ratechange");
  }

  navigate(partId) {
    this.commands.push("navigate");
    if (!this.router) return Promise.resolve(false);
    setTimeout(() => this.load(partId), 50);
    return Promise.resolve(true);
  }

  applyHint(hint) {
    this.commands.push(hint);
    if (!this.hints || !hint.startsWith("next")) return false;
    const next = String(Number(this.partId) + 1);
    setTimeout(() => this.load(next), 50);
    return true;
  }

  reloadTo(partId) {
    this.commands.push("reload");
    return this.onReload?.(partId) ?? false;
  }
}

/** 1 人の参加者（プレイヤー · 回線 · `RoomSession`）。 */
export class Client {
  constructor(world, name, { net, player, clockOffset } = {}) {
    this.world = world;
    this.name = name;
    this.left = false;
    this.userId = null;
    this.notices = [];
    this.statuses = [];
    this.reloads = [];
    /** 自分の画面に出したリアクション · エフェクト（`reaction:<id>` · `effect:<id>`）。 */
    this.shown = [];
    this.sentEffects = [];
    this.sentReactions = [];
    /** 固定ルームの集まりが移ったときに、移ろうとした先（`moveTo`）。 */
    this.moves = [];
    this.fixedRoom = null;
    this.resets = 0;
    // 端末ごとに、時計の進み始めが違う。
    this.clockOffset = clockOffset ?? world.between(-5e6, 5e6);
    this.net = net ?? {};
    this.player = new FakePlayer(world, player);
    this.player.onReload = (partId) => this.reload(partId);
    this.connect();
  }

  connect() {
    this.socket = this.world.socket(this.net);
    let opId = 0;
    this.session = new RoomSession({
      client: this.socket,
      shareLinkFor: (code) => `https://example.test/room?code=${code}`,
      player: this.player,
      sidebar: {
        setShareLink() {},
        setJoined() {},
        setSelfUserId: (userId) => {
          this.userId = userId;
        },
        showSharePanel() {},
        setConnectionStatus: (status) => this.statuses.push(status),
        addHistory() {},
        updateUserList() {},
        setRoomSettings() {},
        setFixedRoom: (fixedRoom) => {
          this.fixedRoom = fixedRoom;
        },
        resetToCreate: () => {
          this.resets += 1;
        },
      },
      reactions: { play: (id) => this.shown.push(`reaction:${id}`) },
      effects: { play: (effect) => this.shown.push(`effect:${effect}`) },
      notifier: {
        success: (message) => this.notices.push(message),
        info: (message) => this.notices.push(message),
        alert: (message) => this.notices.push(message),
      },
      settings: {
        current: () => ({
          userName: this.name,
          userIcon: "FaUser",
          selfNotification: false,
          hideReaction: false,
          hideEffect: false,
          reactionDisplay: "normal",
        }),
      },
      stats: {
        roomCreated() {},
        roomJoined() {},
        reactionSent: (reaction) => this.sentReactions.push(reaction),
        effectSent: (effect) => this.sentEffects.push(effect),
        connectionEnded() {},
      },
      mono: () => Date.now() + this.clockOffset,
      userActive: () => this.player.userActive(),
      newOpId: () => `${this.name}-${++opId}`,
      moveTo: (move) => this.moves.push(move),
    });
    this.player.onEvent = (event) => this.session.playerEvent(event);
  }

  create() {
    this.session.createRoom(this.player.partId, "作品");
  }

  join() {
    this.session.joinRoom(this.world.roomId);
  }

  /** dアニメストアの「次の話」のボタンを押す。 */
  clickNext() {
    this.player.activate();
    this.session.localHint("next");
    this.player.applyHint("next");
  }

  /** ページを読み込み直して入り直す（接続は切れ、新しい参加者として戻る）。 */
  reload(partId) {
    this.reloads.push(partId);
    // ページを離れると接続は閉じ、サーバーはすぐ退室にする。
    this.session.leave();
    setTimeout(() => {
      this.player.load(partId);
      this.connect();
      this.join();
    }, 1000);
    return true;
  }

  /** この参加者がサーバーへ送った `video_operation`（定期報告を除く）。 */
  operations() {
    return this.world
      .operations()
      .filter((entry) => entry.userId === this.userId)
      .map((entry) => entry.operation);
  }
}
