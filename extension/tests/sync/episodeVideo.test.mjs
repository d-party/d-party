/**
 * DMM TV の話の切り替えの途中で、前の話の video を次の話のものとして読まないこと
 * （`presentation/content/dmm/player/episodeVideo.ts`）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { EpisodeVideoTracker } from "@/presentation/content/dmm/player/episodeVideo";

const oldVideo = { name: "前の話の video" };
const newVideo = { name: "次の話の video" };

test("URL だけが次の話へ変わり、video も src も前のままなら、前の話のもの", () => {
  const tracker = new EpisodeVideoTracker();
  assert.equal(tracker.isStale("s/1", oldVideo, "blob:a", 0), false);

  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 100), true);
  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 3000), true);
});

test("新しい video 要素が入ったら、次の話のもの", () => {
  const tracker = new EpisodeVideoTracker();
  tracker.isStale("s/1", oldVideo, "blob:a", 0);
  tracker.isStale("s/2", oldVideo, "blob:a", 100);

  assert.equal(tracker.isStale("s/2", newVideo, "blob:b", 200), false);
  // 一度次の話のものと分かったら、その後も同じ。
  assert.equal(tracker.isStale("s/2", newVideo, "blob:b", 300), false);
});

test("同じ要素でも、新しい映像（src）が付いたら次の話のもの", () => {
  const tracker = new EpisodeVideoTracker();
  tracker.isStale("s/1", oldVideo, "blob:a", 0);

  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 100), true);
  // 付け替えの途中で src が空になっても、前の話のものではない（読み込み前として扱われる）。
  assert.equal(tracker.isStale("s/2", oldVideo, "", 150), false);
  assert.equal(tracker.isStale("s/2", oldVideo, "blob:b", 400), false);
});

test("同じ要素 · 同じ src のまま次の話を流すプレイヤーでも、待つのは上限まで", () => {
  const tracker = new EpisodeVideoTracker(10_000);
  tracker.isStale("s/1", oldVideo, "blob:a", 0);

  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 1000), true);
  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 10_999), true);
  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 11_000), false);
  assert.equal(tracker.isStale("s/2", oldVideo, "blob:a", 12_000), false);
});

test("話が変わらない間は、video が変わっても前の話扱いにしない", () => {
  const tracker = new EpisodeVideoTracker();
  tracker.isStale("s/1", oldVideo, "blob:a", 0);

  assert.equal(tracker.isStale("s/1", newVideo, "blob:b", 100), false);
  // そのあと話が変わったら、比べるのは最後に見た video。
  assert.equal(tracker.isStale("s/2", newVideo, "blob:b", 200), true);
});
