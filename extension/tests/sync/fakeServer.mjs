/**
 * テスト用のサーバー。backend の `streamer/playback.py`（再生状態へ操作を当てる規則）と、
 * `consumers.py` のうち同期に関わる部分（create / join / video_operation / sync_request / ping ほか）
 * を写したもの。拡張機能の `RoomSession` と、本物と同じ形のメッセージでやり取りする。
 *
 * 規則の写しが本物と同じことは、両側が同じ場合の一覧（`backend/streamer/testdata/playback_cases.json`）
 * で確かめる（`fakeServer.test.mjs` と backend の `test_playback.py`）。backend の規則を変えたら、
 * 一覧に場合を足してここも直す。
 */

// --- playback.py の写し -------------------------------------------------------

const ADOPT_TOLERANCE = 1.0;
const END_TOLERANCE = 1.0;
const MAX_TIME = 604_800;
const SEEK_NOOP_PLAYING = 0.5;
const SEEK_NOOP_PAUSED = 0.05;
const LEGACY_SYNC_TOLERANCE = 0.5;
const LEGACY_SYNC_QUIET_MS = 2000;
const MAX_SAMPLE_AGE_MS = 10_000;
const MAX_SAMPLE_AHEAD_MS = 500;
const NAV_HINTS = new Set(["next", "prev", "next_thumbnail", "prev_thumbnail"]);

export function position(state, nowMs) {
  if (state.paused) return state.time;
  return state.time + (Math.max(0, nowMs - state.at) / 1000) * state.rate;
}

const close = (a, b) =>
  Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
const outcome = (status, state, extra = {}) => ({
  status,
  state,
  reason: "",
  store: false,
  part_changed: false,
  ...extra,
});
const rejected = (state, reason) => outcome("rejected", state, { reason });
const applied = (state, partChanged = false) =>
  outcome("applied", state, { store: true, part_changed: partChanged });
const legacy = (op) => op.base_rev === null || op.base_rev === undefined;
const titleOf = (state, op) => op.title || (state ? state.title : "");

function sampleTime(op, nowMs) {
  if (op.at === null || op.at === undefined) return nowMs;
  return Math.min(
    Math.max(op.at, nowMs - MAX_SAMPLE_AGE_MS),
    nowMs + MAX_SAMPLE_AHEAD_MS,
  );
}

function catchUp(state, op, at) {
  if (state === null || at >= state.at) return [op, at];
  if (op.paused) return [op, state.at];
  const elapsed = ((state.at - at) / 1000) * op.rate;
  const time = Math.min(Math.max(op.time + elapsed, 0), MAX_TIME);
  return [{ ...op, time }, state.at];
}

function full(state, op, at) {
  return {
    rev: (state ? state.rev : 0) + 1,
    part_id: op.part_id,
    time: op.time,
    paused: op.paused,
    rate: op.rate,
    at,
    title: titleOf(state, op),
    changed: state ? state.changed : 0,
  };
}

function relay(state, op) {
  if (state === null || !op.title || op.title === state.title) {
    return outcome("relay", state);
  }
  return outcome("relay", { ...state, title: op.title }, { store: true });
}

function begin(op, at, isHost) {
  if (!isHost) return outcome("relay", null);
  return applied(full(null, op, at), true);
}

const hint = (state) => outcome("relay", state);

function legacyHeartbeat(state, op, at, nowMs) {
  if (op.part_id !== state.part_id) return outcome("relay", state);
  const same =
    op.part_id === state.part_id &&
    op.paused === state.paused &&
    close(op.rate, state.rate) &&
    Math.abs(op.time - position(state, at)) <= LEGACY_SYNC_TOLERANCE;
  if (same) return relay(state, op);
  if (nowMs - state.changed < LEGACY_SYNC_QUIET_MS) {
    return rejected(state, "stale");
  }
  return applied(full(state, op, at));
}

function heartbeat(state, op, at, nowMs, isHost) {
  if (!isHost) return rejected(state, "not_host");
  if (state === null) return begin(op, at, true);
  if (legacy(op)) return legacyHeartbeat(state, op, at, nowMs);
  if (op.part_id !== state.part_id) return rejected(state, "part_mismatch");
  if ((op.base_rev || 0) < state.rev) return rejected(state, "stale");
  return relay(state, op);
}

function changePart(state, op, at, isHost) {
  if (legacy(op)) {
    if (isHost && op.kind === "loaded")
      return applied(full(state, op, at), true);
    return outcome("relay", state);
  }
  if (op.kind !== "loaded" || op.from_part_id !== state.part_id) {
    return rejected(state, "part_mismatch");
  }
  return applied(full(state, op, at), true);
}

const CHANGES = {
  playing: toggle,
  pause: toggle,
  seek(state, op, at) {
    const tolerance = state.paused ? SEEK_NOOP_PAUSED : SEEK_NOOP_PLAYING;
    if (Math.abs(op.time - position(state, at)) <= tolerance) return null;
    return { time: op.time };
  },
  ratechange(state, op, at) {
    if (close(op.rate, state.rate)) return null;
    return { rate: op.rate, time: position(state, at) };
  },
  ended(state, op, at) {
    if (state.paused || position(state, at) < op.time - END_TOLERANCE) {
      return null;
    }
    return { paused: true, time: op.time };
  },
};

function toggle(state, op, at) {
  const paused = op.kind === "pause";
  if (paused === state.paused) return null;
  const current = position(state, at);
  const near = Math.abs(op.time - current) <= ADOPT_TOLERANCE;
  return { paused, time: near ? op.time : current };
}

function withinPart(state, op, at, nowMs) {
  const change = CHANGES[op.kind];
  if (change === undefined) {
    if (op.kind === "loaded") return outcome("noop", state);
    if (legacy(op)) return relay(state, op);
    return rejected(state, "unknown_operation");
  }
  const fields = change(state, op, at);
  if (fields === null) return outcome("noop", state);
  const resumed = state.paused && fields.paused === false;
  return applied({
    ...state,
    rev: state.rev + 1,
    at: resumed ? nowMs : at,
    title: titleOf(state, op),
    ...fields,
  });
}

/** `playback.decide` の写し。 */
export function decide(state, op, nowMs, options) {
  const result = decideUnstamped(state, op, nowMs, options);
  if (result.status !== "applied" || result.state === null) return result;
  return { ...result, state: { ...result.state, changed: nowMs } };
}

function decideUnstamped(state, sent, nowMs, { isHost, oneWay = false }) {
  if (oneWay && !isHost) return rejected(state, "one_way");
  const [op, at] = catchUp(state, sent, sampleTime(sent, nowMs));
  if (NAV_HINTS.has(op.kind)) return hint(state);
  if (op.kind === "sync") return heartbeat(state, op, at, nowMs, isHost);
  if (state === null) return begin(op, at, isHost);
  if (op.part_id !== state.part_id) return changePart(state, op, at, isHost);
  return withinPart(state, op, at, nowMs);
}

// --- consumers.py のうち同期に関わる部分 --------------------------------------

/** backend の `throttle.ACTION_RATES` と同じ値。拡張機能がこれを超えないことを確かめる。 */
const ACTION_RATES = {
  video_operation: { burst: 20, perSecond: 5 },
  operation_notification: { burst: 20, perSecond: 5 },
  sync_request: { burst: 5, perSecond: 0.5 },
  ping: { burst: 10, perSecond: 1 },
};

const RESULT_STATUS = {
  applied: "applied",
  relay: "applied",
  noop: "noop",
  rejected: "rejected",
};

const wireState = (state) =>
  state === null
    ? null
    : {
        rev: state.rev,
        part_id: state.part_id,
        time: state.time,
        paused: state.paused,
        rate: state.rate,
        at: state.at,
      };

const wireOption = (state, nowMs, src = null) => ({
  time: position(state, nowMs),
  src,
  paused: state.paused ? "True" : "False",
  rate: String(state.rate),
  part_id: state.part_id,
});

const stateFields = (state) =>
  state === null ? {} : { state: wireState(state) };

/**
 * 1 つのルームを持つサーバー。`now()` はサーバーの時計（ms）。メッセージは、接続（`FakeSocket`）の
 * `deliver(message)` で返す。届くまでの遅れは接続の側で付ける。
 */
export class FakeServer {
  constructor({ now }) {
    this.now = now;
    this.roomId = "00000000-0000-4000-8000-000000000001";
    this.state = null;
    this.oneWay = false;
    this.disableReaction = false;
    this.members = new Map();
    this.nextUser = 1;
    // 計測。`received` は受け取ったメッセージ、`sent` は配った（1 接続 = 1 件）メッセージ。
    this.received = [];
    this.sent = new Map();
    this.throttled = [];
  }

  /** 新しい接続。`connection.deliver(message)` と `connection.closeFromServer(code)` を呼ぶ。 */
  attach(connection) {
    connection.member = null;
    connection.buckets = new Map();
  }

  /** 接続が切れた（Pod の入れ替えなど）。在室者は離席として残す。 */
  detach(connection) {
    const member = connection.member;
    if (member && member.connection === connection) member.connection = null;
    connection.member = null;
  }

  /** Pod の入れ替え。全員の接続を 1012 で閉じる（在室情報と再生状態は Redis に残る）。 */
  restart() {
    for (const member of this.members.values()) {
      const connection = member.connection;
      if (!connection) continue;
      this.detach(connection);
      connection.closeFromServer(1012);
    }
  }

  /** 配った件数（1 接続 = 1 件）。`operation` を渡すと、その `video_operation` だけを数える。 */
  countSent(action, operation) {
    return this.sent.get(operation ? `${action}:${operation}` : action) ?? 0;
  }

  receivedFrom(userId, action) {
    return this.received.filter(
      (entry) => entry.userId === userId && entry.message.action === action,
    );
  }

  position() {
    return this.state === null ? null : position(this.state, this.now());
  }

  receive(connection, message) {
    const member = connection.member;
    this.received.push({ userId: member?.userId ?? null, message });
    if (message.action === "create") return this.create(connection, message);
    if (message.action === "join") return this.join(connection, message);
    if (!member) return undefined;
    if (!this.allow(connection, message.action)) {
      this.throttled.push({ userId: member.userId, action: message.action });
      return undefined;
    }
    switch (message.action) {
      case "video_operation":
        return this.videoOperation(member, message);
      case "sync_request":
        return this.syncRequest(member);
      case "ping":
        return this.reply(member, {
          action: "pong",
          client_time: message.client_time,
          server_time: this.now(),
          rev: this.state ? this.state.rev : 0,
        });
      case "operation_notification":
        if (this.oneWay && !member.isHost) return undefined;
        return this.broadcast(member, {
          action: "operation_notification",
          operation: message.operation,
          user: this.wireUser(member),
        });
      case "update_setting":
        if (!member.isHost) return undefined;
        this.oneWay = message.one_way;
        this.disableReaction = message.disable_reaction;
        return this.broadcast(null, this.roomSetting());
      case "leave":
        this.members.delete(member.userId);
        this.detach(connection);
        return connection.closeFromServer(1000);
      default:
        return undefined;
    }
  }

  allow(connection, action) {
    const rate = ACTION_RATES[action];
    if (!rate) return true;
    const now = this.now();
    const bucket = connection.buckets.get(action) ?? {
      tokens: rate.burst,
      at: now,
    };
    bucket.tokens = Math.min(
      rate.burst,
      bucket.tokens + ((now - bucket.at) / 1000) * rate.perSecond,
    );
    bucket.at = now;
    connection.buckets.set(action, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  wireUser(member) {
    return {
      user_id: member.userId,
      user_name: member.userName,
      user_icon: "FaUser",
      is_host: member.isHost,
    };
  }

  roomSetting() {
    return {
      action: "room_setting",
      one_way: this.oneWay,
      owner_leave_delete: false,
      disable_reaction: this.disableReaction,
    };
  }

  enter(connection, message, isHost) {
    const userId = `user-${this.nextUser++}`;
    const member = {
      userId,
      userName: message.user_name,
      isHost,
      token: `${userId}.token`,
      connection,
    };
    this.members.set(userId, member);
    connection.member = member;
    return member;
  }

  entered(action, member) {
    return {
      action,
      room_id: this.roomId,
      room_code: "abcdefghijk",
      user: this.wireUser(member),
      resume_token: member.token,
      ...stateFields(this.state),
      server_time: this.now(),
    };
  }

  create(connection, message) {
    const member = this.enter(connection, message, true);
    if (message.option) {
      const result = decide(
        null,
        this.operationOf(
          "create",
          { ...message.option, part_id: message.part_id },
          {
            at: message.at,
            base_rev: 0,
            title: message.title,
          },
        ),
        this.now(),
        { isHost: true },
      );
      this.state = result.state;
    }
    this.reply(member, this.entered("create", member));
    this.reply(member, this.roomSetting());
  }

  join(connection, message) {
    const resumed = [...this.members.values()].find(
      (member) => message.resume_token && member.token === message.resume_token,
    );
    if (resumed) {
      if (resumed.connection) resumed.connection.closeFromServer(4001);
      resumed.connection = connection;
      connection.member = resumed;
      this.reply(resumed, this.entered("join", resumed));
      this.reply(resumed, this.roomSetting());
      return;
    }
    const member = this.enter(connection, message, false);
    this.reply(member, this.entered("join", member));
    this.broadcast(member, { action: "user_add", user: this.wireUser(member) });
    this.reply(member, this.roomSetting());
  }

  operationOf(kind, option, fields) {
    const rate = Number(option.rate);
    return {
      kind,
      part_id: option.part_id,
      time: Math.max(0, option.time),
      paused: option.paused === true || option.paused === "True",
      rate: Number.isFinite(rate) && rate > 0 && rate <= 16 ? rate : 1,
      at: fields.at ?? null,
      base_rev: fields.base_rev ?? null,
      from_part_id: fields.from_part_id ?? null,
      title: fields.title ?? null,
    };
  }

  videoOperation(member, message) {
    const now = this.now();
    const result = decide(
      this.state,
      this.operationOf(message.operation, message.option, message),
      now,
      { isHost: member.isHost, oneWay: this.oneWay },
    );
    if (result.store) this.state = result.state;
    const state = result.state;
    if (message.op_id) {
      this.reply(member, {
        action: "op_result",
        op_id: message.op_id,
        status: RESULT_STATUS[result.status],
        reason: result.reason,
        state: wireState(state),
      });
    }
    if (result.status !== "applied" && result.status !== "relay") return;
    const asSent =
      result.status === "relay" &&
      (message.base_rev === undefined || NAV_HINTS.has(message.operation));
    this.broadcast(member, {
      action: "video_operation",
      room_id: this.roomId,
      operation: message.operation,
      user: this.wireUser(member),
      option:
        state === null || asSent
          ? {
              ...message.option,
              paused: message.option.paused ? "True" : "False",
              rate: String(message.option.rate),
            }
          : wireOption(state, now, message.option.src),
      title: message.title ?? state?.title,
      ...(message.op_id ? { op_id: message.op_id } : {}),
      ...stateFields(state),
    });
  }

  syncRequest(member) {
    if (this.state === null) return;
    this.reply(member, {
      action: "sync_response",
      option: wireOption(this.state, this.now()),
      state: wireState(this.state),
    });
  }

  reply(member, message) {
    if (!member.connection) return;
    this.sent.set(message.action, this.countSent(message.action) + 1);
    if (message.action === "video_operation") {
      const key = `video_operation:${message.operation}`;
      this.sent.set(key, (this.sent.get(key) ?? 0) + 1);
    }
    member.connection.deliver(message);
  }

  /** `sender` 以外の全員へ配る（`null` なら全員）。 */
  broadcast(sender, message) {
    for (const member of this.members.values()) {
      if (member !== sender) this.reply(member, message);
    }
  }
}
