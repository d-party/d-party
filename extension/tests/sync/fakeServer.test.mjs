/**
 * テスト用のサーバー（`fakeServer.mjs`）の規則が、backend の `streamer/playback.py` と同じことを
 * 確かめる。場合の一覧は backend と共有している（backend 側は `streamer/test_playback.py`）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { decide } from "./fakeServer.mjs";

const CASES = JSON.parse(
  readFileSync(
    new URL(
      "../../../backend/streamer/testdata/playback_cases.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

function close(actual, expected) {
  if (expected === null || actual === null) return actual === expected;
  return Object.keys(expected).every((key) =>
    typeof expected[key] === "number"
      ? Math.abs(actual[key] - expected[key]) < 1e-6
      : actual[key] === expected[key],
  );
}

for (const example of CASES) {
  test(`規則: ${example.name}`, () => {
    const outcome = decide(example.state, example.op, example.now, {
      isHost: example.is_host,
      oneWay: example.one_way,
    });

    assert.equal(outcome.status, example.expect.status);
    assert.equal(outcome.reason, example.expect.reason);
    assert.equal(outcome.part_changed, example.expect.part_changed);
    assert.ok(
      close(outcome.state, example.expect.state),
      `state: ${JSON.stringify(outcome.state)}`,
    );
  });
}
