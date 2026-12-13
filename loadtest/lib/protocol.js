// 送信メッセージの組み立てと、遅延計測用の時刻の埋め込み / 取り出し。
// backend は `{ "action", "request_id", ...引数 }` を要求する。

import { setTimeout, clearTimeout } from 'k6/timers';

let _seq = 0;
// k6 には crypto.randomUUID が無い。
export function requestId() {
  _seq += 1;
  return `${__VU}-${__ITER}-${_seq}-${Date.now()}`;
}

// プレイヤーの状態。拡張機能と同じ形（`paused` は bool、`rate` は数）で送る。全項目が必須。
function playerOption({ partId, time, src = null }) {
  return { time, src, paused: true, rate: 1, part_id: partId };
}

// `option` からルームの再生状態を始める（付けないと状態の無いルームになり、ゲストの ping が断られる）。
// 止めた状態の 0 秒から始め、遅延計測の seek（下の videoPingMsg）がそこから動かす。
export function createMsg({ partId, userName, title = '', userIcon = 'FaRegUser' }) {
  return {
    action: 'create',
    request_id: requestId(),
    part_id: partId,
    user_name: userName,
    title,
    user_icon: userIcon,
    option: playerOption({ partId, time: 0 }),
  };
}

export function joinMsg({ roomId, userName, userIcon = 'FaRegUser' }) {
  return {
    action: 'join',
    request_id: requestId(),
    room_id: roomId,
    user_name: userName,
    user_icon: userIcon,
  };
}

// 遅延計測用の ping。止まったルームを、毎回ちがう位置へ seek する。再生状態が変わるので
// （applied）送信元以外の全員へ配られ、配る `option` は送った `src` を引き継ぐ。その `src` に
// 送信時刻を載せる。今の位置と同じ seek は noop で配られないので、位置は VU（= 1 ルーム）の中で
// 1 秒ずつ進める（参加者が続けて送っても重ならない。0 秒は作ったときの位置なので使わない）。
// `base_rev` は当て終えた rev だが、seek は見ない（古くても断られない）ので 0 で送る。`op_id` を
// 付けると送信元へ op_result が返る（拡張機能と同じ流れ。読まずに捨てる）。
// part_id はルームと同じにして、話の移動（DB 書き込み）を起こさない。
const PING_PREFIX = 'LT:';
// 位置は 1〜PING_POSITIONS 秒を巡回する。backend は 7 日を超える位置を切り詰める（どれも同じ
// 位置になって noop になる）ので、そこまで進めない。
const PING_POSITIONS = 100000;
let _pingSeq = 0;
export function videoPingMsg({ partId }) {
  _pingSeq += 1;
  return {
    action: 'video_operation',
    request_id: requestId(),
    operation: 'seek',
    op_id: requestId(),
    base_rev: 0,
    option: playerOption({
      partId,
      time: 1 + (_pingSeq % PING_POSITIONS),
      src: `${PING_PREFIX}${Date.now()}`,
    }),
  };
}

// ReactionType のメンバー名: cry / middle_finger / smile / thumbs_up / fav
export function reactionMsg(reactionType = 'smile') {
  return {
    action: 'reaction',
    request_id: requestId(),
    reaction_type: reactionType,
  };
}

export function leaveMsg() {
  return { action: 'leave', request_id: requestId() };
}

// 無いルームには server_message(failed_spectate) が返る。
export function spectateMsg({ roomId }) {
  return {
    action: 'spectate',
    request_id: requestId(),
    room_id: roomId,
  };
}

// ホスト以外が送っても無視される。
export function updateSettingMsg({
  oneWay = false,
  ownerLeaveDelete = false,
  disableReaction = false,
} = {}) {
  return {
    action: 'update_setting',
    request_id: requestId(),
    one_way: oneWay,
    owner_leave_delete: ownerLeaveDelete,
    disable_reaction: disableReaction,
  };
}

// loadtest の ping なら送信時刻（ms）、それ以外は null。
export function pingSentAt(msg) {
  const src = msg && msg.option && msg.option.src;
  if (typeof src === 'string' && src.startsWith(PING_PREFIX)) {
    const ts = Number(src.slice(PING_PREFIX.length));
    return Number.isFinite(ts) ? ts : null;
  }
  return null;
}

// Promise を timeout 付きにする。指定 ms 以内に解決しなければ reject。
export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
