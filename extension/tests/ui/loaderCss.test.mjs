// 読み込み中の表示（`packages/ui/src/loader`）の CSS と TSX の名前が合っているか。
//
// サイドバー（Shadow DOM）でも使うので CSS Modules にしておらず、class とキーフレームの名前の対応を
// ビルドが確かめない。名前を変え忘れると、その動きだけが黙って効かなくなる。
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const DIR = new URL("../../../packages/ui/src/loader/", import.meta.url);
const css = readFileSync(new URL("loader.css", DIR), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const sources = readdirSync(DIR)
  .filter((name) => name.endsWith(".tsx") && !name.endsWith(".stories.tsx"))
  .map((name) => readFileSync(new URL(name, DIR), "utf8"));

const NOT_KEYFRAMES = new Set([
  "none",
  "infinite",
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "cubic-bezier",
  "important",
  "alternate",
  "both",
  "forwards",
  "s",
  "ms",
]);

test("animation が指すキーフレームはすべて定義されていて、定義はすべて使われている", () => {
  const defined = new Set(
    [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]),
  );
  const used = new Set();
  for (const [, value] of css.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)) {
    for (const [name] of value.matchAll(/[A-Za-z][\w-]*/g)) {
      if (!NOT_KEYFRAMES.has(name)) used.add(name);
    }
  }

  assert.deepEqual(
    [...used].filter((name) => !defined.has(name)),
    [],
  );
  assert.deepEqual(
    [...defined].filter((name) => !used.has(name)),
    [],
  );
});

test("class とキーフレームの名前には、ほかとぶつからないよう dpl- が付いている", () => {
  const selectors = css
    .replace(/\{[^{}]*\}/g, "{}")
    .replace(/\{[^{}]*\}/g, "{}");
  const classes = [...selectors.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(
    (match) => match[1],
  );
  const keyframes = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(
    (match) => match[1],
  );

  assert.ok(classes.length > 0);
  assert.deepEqual(
    [...classes, ...keyframes].filter((name) => !name.startsWith("dpl-")),
    [],
  );
});

test("TSX が使う class は CSS にある", () => {
  const defined = new Set(
    [...css.matchAll(/\.(dpl-[\w-]+)/g)].map((match) => match[1]),
  );
  const used = new Set();
  for (const source of sources) {
    // `cx("a", "b")` は頭の `dpl-` を足す。変数（`color` · `tier`）で渡す名前は下で足す。
    for (const [, args] of source.matchAll(/\bcx\(([^)]*)\)/g)) {
      for (const [, name] of args.matchAll(/"([\w-]+)"/g))
        used.add(`dpl-${name}`);
    }
    for (const [name] of source.matchAll(/\bdpl-[a-z][\w-]*/g)) used.add(name);
  }
  // 変数で渡すもの: 液の色（`LIQUID_COLORS`）と大きさ（`dpl-${size}`）。
  for (const name of ["lq-a", "lq-b", "lq-c", "lg", "md", "sm"]) {
    used.add(`dpl-${name}`);
  }
  used.delete("dpl-art-size"); // CSS 変数の名前。

  assert.ok(used.size > 20);
  assert.deepEqual(
    [...used].filter((name) => !defined.has(name)),
    [],
  );
});
