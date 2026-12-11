/**
 * サーバー時刻の見積もり。再生位置は「サーバーの今」から決まる（`domain/playback.ts`）ので、
 * 端末の時計がずれていても、回線が遅くても、全員が同じ位置を指すようにする。
 *
 * `ping` を送った時刻と `pong` が届いた時刻の真ん中を、サーバーが答えた時刻とみなす（NTP と同じ
 * 考え方）。往復が短かった回ほど誤差が小さいので、直近の数回のうち最も短い回の値を使う。手元の
 * 時刻は単調な時計（`performance.now()`）で測る（端末の時計合わせで飛ばない）。
 */

/** 見積もりに使う直近の回数。 */
const MAX_SAMPLES = 8;
/** これより往復が長い回は使わない（ms）。 */
const MAX_ROUND_TRIP_MS = 10_000;

interface Sample {
  roundTrip: number;
  /** サーバー時刻 − 手元の単調な時計（ms）。 */
  offset: number;
}

export class ServerClock {
  private readonly mono: () => number;
  private samples: Sample[] = [];
  private seeded: number | null = null;

  /** `mono` は単調に進む時計（ms）。 */
  constructor(mono: () => number) {
    this.mono = mono;
  }

  /** 見積もりを捨てる（接続し直した · 端末がスリープから戻った）。 */
  reset(): void {
    this.samples = [];
    this.seeded = null;
  }

  /**
   * create / join の応答に載っていたサーバー時刻。届くまでにかかった時間の分だけ遅れた値なので、
   * 最初の `pong` が届くまでのつなぎにだけ使う。
   */
  seed(serverTime: number): void {
    if (Number.isFinite(serverTime)) this.seeded = serverTime - this.mono();
  }

  /** `pong` が届いた。`sentAt` は `ping` を送ったときの単調な時計の値。 */
  addSample(sentAt: number, serverTime: number): void {
    const roundTrip = this.mono() - sentAt;
    if (!Number.isFinite(serverTime) || !(roundTrip >= 0)) return;
    if (roundTrip > MAX_ROUND_TRIP_MS) return;
    this.samples.push({
      roundTrip,
      offset: serverTime - (sentAt + roundTrip / 2),
    });
    if (this.samples.length > MAX_SAMPLES) this.samples.shift();
  }

  /** `pong` を 1 回でも受け取ったか。 */
  get synced(): boolean {
    return this.samples.length > 0;
  }

  /** 見積もりに使っている回の往復時間（ms）。まだ無ければ null。 */
  get roundTrip(): number | null {
    return this.best()?.roundTrip ?? null;
  }

  /** サーバーの今（ms）。手がかりがまだ無ければ null。 */
  now(): number | null {
    const offset = this.best()?.offset ?? this.seeded;
    return offset === null ? null : this.mono() + offset;
  }

  private best(): Sample | null {
    let best: Sample | null = null;
    for (const sample of this.samples) {
      if (best === null || sample.roundTrip < best.roundTrip) best = sample;
    }
    return best;
  }
}
