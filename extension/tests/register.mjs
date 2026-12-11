/**
 * `node --test` で `src/` の TypeScript をそのまま読むための解決フック。
 *
 * Node は型注釈を落として `.ts` を実行できるが、bundler 向けの書き方（`@/` の別名 · 拡張子を
 * 省いた import）は解決できない。ここで `src/` の中のファイルへ読み替える。型を落とすだけなので、
 * テストから読むファイルには enum やコンストラクタ引数のプロパティ宣言を書かない。
 */
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = new URL("../src/", import.meta.url);

function withExtension(url) {
  for (const candidate of [url, `${url}.ts`, `${url}/index.ts`]) {
    if (/\.\w+$/.test(candidate) && existsSync(fileURLToPath(candidate))) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let target = null;
    if (specifier.startsWith("@/")) {
      target = new URL(specifier.slice(2), SRC).href;
    } else if (
      specifier.startsWith(".") &&
      context.parentURL?.startsWith(SRC.href)
    ) {
      target = new URL(specifier, context.parentURL).href;
    }
    const resolved = target === null ? null : withExtension(target);
    if (resolved === null) return nextResolve(specifier, context);
    return {
      url: pathToFileURL(fileURLToPath(resolved)).href,
      shortCircuit: true,
    };
  },
});
