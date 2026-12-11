/**
 * DMM TV の話の切り替えの途中で、URL（`partId`）はもう次の話を指しているのに、video がまだ前の話の
 * ものかを見分ける。
 *
 * DMM TV は SPA で、URL が先に変わり、映像は後から差し替わる（新しい video 要素が入るか、同じ要素に
 * 新しい MediaSource が付いて `currentSrc` が変わる）。その間の前の話の位置や「読み込み済み」を次の話の
 * ものとして読むと、話を移した本人が前の話の位置をルームへ知らせてしまう。
 *
 * 要素も `currentSrc` も URL が変わる前と同じなら、前の話のもの。同じ要素 · 同じ src のまま次の話を
 * 流すプレイヤーだったときのために、`limitMs` たったら信じる（読み込みを待つのが遅れるだけで済む）。
 */
export class EpisodeVideoTracker<V> {
  private readonly limitMs: number;
  private last: { partId: string; video: V; src: string } | null = null;
  private staleSince: number | null = null;

  constructor(limitMs = 10_000) {
    this.limitMs = limitMs;
  }

  /** `video`（`src` を流している）が、URL の話（`partId`）より前の話のものか。`now` は ms。 */
  isStale(partId: string, video: V, src: string, now: number): boolean {
    const last = this.last;
    if (
      last !== null &&
      last.partId !== partId &&
      last.video === video &&
      last.src === src
    ) {
      this.staleSince ??= now;
      if (now - this.staleSince < this.limitMs) return true;
    }
    this.last = { partId, video, src };
    this.staleSince = null;
    return false;
  }
}
