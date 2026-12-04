#!/usr/bin/env node
// 拡張機能の本番バンドル（extension/dist）が参照するファイルが、すべて空でなく存在するかを確かめる。
// rspack は黙って空の出力を出すことがある。Extension / Build と gates.sh（bundle）から呼ぶ。
//
//   node .github/scripts/verify-extension-bundle.mjs [dist のパス]   # 既定は extension/dist
//
// manifest が直接参照するものに加えて、manifest に載らず background が chrome.scripting で
// 入れるファイル（`files: ["js/..."]`）もソースから拾う。
import fs from "node:fs";
import path from "node:path";

const dist = path.resolve(process.argv[2] ?? "extension/dist");
const src = path.resolve(dist, "..", "src");
const manifestPath = path.join(dist, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`manifest.json がない: ${manifestPath}`);
  process.exit(1);
}
const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const files = new Map(); // ファイル → どこから参照されたか
const add = (file, from) => {
  if (typeof file === "string" && file !== "") files.set(file, from);
};

add(m.background?.service_worker, "background.service_worker");
for (const cs of m.content_scripts ?? []) {
  for (const f of [...(cs.js ?? []), ...(cs.css ?? [])]) add(f, "content_scripts");
}
add(m.action?.default_popup, "action.default_popup");
add(m.options_ui?.page, "options_ui.page");
for (const icon of Object.values(m.icons ?? {})) add(icon, "icons");
for (const icon of Object.values(m.action?.default_icon ?? {})) add(icon, "action.default_icon");
for (const war of m.web_accessible_resources ?? []) {
  // ワイルドカードはファイルを特定できないので数えない。
  for (const r of war.resources ?? []) if (!r.includes("*")) add(r, "web_accessible_resources");
}

// chrome.scripting.executeScript / insertCSS の `files: [...]`。
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
let injected = 0;
for (const file of walk(src)) {
  const text = fs.readFileSync(file, "utf8");
  for (const [, list] of text.matchAll(/\bfiles:\s*\[([^\]]*)\]/g)) {
    for (const [, f] of list.matchAll(/["'`]([^"'`]+)["'`]/g)) {
      add(f, `chrome.scripting（${path.relative(src, file)}）`);
      injected++;
    }
  }
}
if (injected === 0) {
  // 拾えないのは正規表現がソースの書き方に追いついていないとき。黙って通さない。
  console.error("chrome.scripting で入れるファイルがソースから 1 つも見つからない");
  process.exit(1);
}

let bad = 0;
for (const [f, from] of files) {
  const p = path.join(dist, f);
  const ok = fs.existsSync(p) && fs.statSync(p).size > 0;
  console.log(`  ${ok ? "ok  " : "MISS"} ${f}（${from}）`);
  if (!ok) bad++;
}
if (bad) {
  console.error(`${bad} 個の参照先が空か存在しない`);
  process.exit(1);
}
// 本番パッケージに開発用バックエンドの権限・match を残さない。
if (/localhost/.test(JSON.stringify(m))) {
  console.error("manifest に localhost が残っている");
  process.exit(1);
}
console.log(`manifest version: ${m.version}`);
