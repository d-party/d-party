/**
 * 再生状態（タイムライン）の読み方と、同期の閾値。
 *
 * 閾値は backend の `streamer/playback.py` と対になっている。手元の操作とみなす幅（`SEEK_DETECT_*`）は、
 * サーバーが「今の状態と同じ」として捨てる幅（`SEEK_NOOP_*`）より大きくする。逆にすると、サーバーが
 * 捨てる操作を送り続ける（`backend/streamer/test_protocol_contract.py` が確かめる）。
 */

import type { PlaybackState } from "./protocol";

/** 再生中に、タイムラインからこれより離れたら位置を合わせ直す（秒）。 */
export const DRIFT_TOLERANCE_PLAYING = 0.5;
/** 停止中に、タイムラインからこれより離れたら位置を合わせ直す（秒）。 */
export const DRIFT_TOLERANCE_PAUSED = 0.1;
/**
 * 再生 / 停止の操作で、サーバーが操作した人の位置をルームの位置として採る幅（秒）。これより
 * 離れた人の再生 / 停止は、ルームの位置を動かさない（backend の `ADOPT_TOLERANCE` と同じ値）。
 */
export const ADOPT_TOLERANCE = 1.0;
/** 再生中のシークを、手元の操作とみなす幅（秒）。 */
export const SEEK_DETECT_PLAYING = 1.0;
/** 停止中のシークを、手元の操作とみなす幅（秒）。 */
export const SEEK_DETECT_PAUSED = 0.1;

/** `serverNow`（サーバー時刻 ms）の時点の位置（秒）。 */
export function positionAt(state: PlaybackState, serverNow: number): number {
  if (state.paused) return state.time;
  return state.time + (Math.max(0, serverNow - state.at) / 1000) * state.rate;
}

/** 再生速度が同じか（小数の誤差は見ない）。 */
export function sameRate(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.001;
}
