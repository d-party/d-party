/**
 * サイトの書体のファイルを Google Fonts から取り直して `src/fonts/` に置く（書体の版を上げるときだけ使う）。
 *
 *   node frontend/scripts/fetch-fonts.mjs
 *
 * ビルド（`next build` · `docker build`）はネットに頼らず、ここで置いたファイルだけを使う。
 * `next/font/google` はビルドのたびに和文の約 500 本のファイルを一度に取りに行き、キャッシュの無い
 * ビルドでは数本が接続に失敗して落ちていたため、取り込んだファイルをリポジトリに置いている。
 * 書体はどれも SIL Open Font License 1.1（各ディレクトリの `OFL.txt`）。
 *
 * - Zen Kaku Gothic New（400 · 500 · 700 · 900）: Google Fonts と同じく、グリフの範囲（unicode-range）ごとに
 *   分かれたファイルのまま置く（ページは使う字の分だけ読む）。ラテン文字の分（`<太さ>/latin.woff2`）は
 *   `lib/fonts.ts` が `next/font/local` で先読みし、残りは `zen-kaku-gothic-new.css`（この script が
 *   書く `@font-face`）で読む。
 * - JetBrains Mono（可変ウェイト）: 数字 · 時刻に使う。ラテン文字の分だけ。
 * - Noto Color Emoji: 統計のリアクションの 5 つの絵文字（`components/stats/Reactions.tsx` の
 *   `REACTION_META`）が入っているファイルだけ。絵文字を足したら `EMOJI` にも足して、取り直す。
 */
import { execFileSync } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FONTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../src/fonts");

/** 整形に使う oxfmt（`pnpm run format` と同じもの。設定はリポジトリのルートの `.oxfmtrc.jsonc`）。 */
const OXFMT = join(
  dirname(createRequire(import.meta.url).resolve("oxfmt/package.json")),
  "bin/oxfmt",
);

// woff2 と unicode-range の分割は User-Agent で決まる（next/font/google と同じ値）。
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36";

const ZEN_WEIGHTS = ["400", "500", "700", "900"];

/** 統計のリアクションの絵文字（ブーイング · お気に入り · 涙 · 笑顔 · いいね）。 */
const EMOJI = ["🖕", "❤️", "😭", "😁", "👍"];

async function get(url, type) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return type === "text"
        ? await res.text()
        : Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
}

/** 同時に取りに行く数を絞って、全部取る。 */
async function getAll(jobs, concurrency = 6) {
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        await writeFile(job.path, await get(job.url, "binary"));
      }
    }),
  );
}

/**
 * css2 の応答を `@font-face` ごとに分ける。範囲の名前は、直前のコメント（`latin` · `cyrillic` など）か、
 * 和文 · 絵文字の分割の番号（URL の末尾の `.12.woff2`）。
 */
function parseFaces(css) {
  return [
    ...css.matchAll(/(?:\/\* ([\w-]+) \*\/\s*)?@font-face \{([^}]*)\}/g),
  ].map(([, comment, body]) => {
    const url = /src: url\(([^)]+)\)/.exec(body)[1];
    return {
      subset: comment ?? /\.(\d+)\.woff2$/.exec(url)[1],
      weight: /font-weight: ([^;]+);/.exec(body)[1],
      url,
      range: /unicode-range: ([^;]+);/.exec(body)[1],
    };
  });
}

function coversAll(range, text) {
  const spans = range.split(",").map((part) => {
    const [from, to = from] = part.trim().slice(2).split("-");
    return [parseInt(from, 16), parseInt(to, 16)];
  });
  return [...text].every((ch) => {
    const cp = ch.codePointAt(0);
    return spans.some(([from, to]) => from <= cp && cp <= to);
  });
}

async function zenKakuGothicNew() {
  const dir = join(FONTS_DIR, "zen-kaku-gothic-new");
  await mkdir(dir, { recursive: true });
  for (const name of await readdir(dir)) {
    if (name !== "OFL.txt") await rm(join(dir, name), { recursive: true });
  }
  const css = await get(
    `https://fonts.googleapis.com/css2?family=Zen+Kaku+Gothic+New:wght@${ZEN_WEIGHTS.join(";")}&display=swap`,
    "text",
  );
  const faces = parseFaces(css);
  for (const weight of ZEN_WEIGHTS) await mkdir(join(dir, weight));
  await getAll(
    faces.map((face) => ({
      url: face.url,
      path: join(dir, face.weight, `${face.subset}.woff2`),
    })),
  );

  const rules = faces
    .filter((face) => face.subset !== "latin")
    .map(
      (face) => `@font-face {
  font-family: "Zen Kaku Gothic New";
  font-style: normal;
  font-weight: ${face.weight};
  font-display: swap;
  src: url("./${face.weight}/${face.subset}.woff2") format("woff2");
  unicode-range: ${face.range};
}`,
    );
  const out = `/*
 * Zen Kaku Gothic New のラテン文字以外（和文 · 記号 · キリル文字など）。scripts/fetch-fonts.mjs が書く
 * ファイルなので、手で直さない。ラテン文字の分は lib/fonts.ts が next/font/local で読む（先読みする）。
 */
${rules.join("\n")}
`;
  const path = join(dir, "zen-kaku-gothic-new.css");
  await writeFile(path, out);
  // oxfmt の Node API は設定ファイルを読まないので、CLI で整形する（`pnpm run format` と同じ結果になる）。
  execFileSync(process.execPath, [OXFMT, path], { stdio: "inherit" });
  console.log(`Zen Kaku Gothic New: ${faces.length} files`);
}

async function jetBrainsMono() {
  const dir = join(FONTS_DIR, "jetbrains-mono");
  await mkdir(dir, { recursive: true });
  const css = await get(
    "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@100..800&display=swap",
    "text",
  );
  const latin = parseFaces(css).find((face) => face.subset === "latin");
  await writeFile(join(dir, "latin.woff2"), await get(latin.url, "binary"));
  console.log("JetBrains Mono: latin");
}

async function notoColorEmoji() {
  const dir = join(FONTS_DIR, "noto-color-emoji");
  await mkdir(dir, { recursive: true });
  const css = await get(
    "https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=block",
    "text",
  );
  const text = EMOJI.join("").replace(/️/g, "");
  const face = parseFaces(css).find((f) => coversAll(f.range, text));
  if (!face)
    throw new Error("No single Noto Color Emoji file has all of EMOJI");
  await writeFile(join(dir, "reactions.woff2"), await get(face.url, "binary"));
  console.log(`Noto Color Emoji: [${face.subset}]`);
}

await zenKakuGothicNew();
await jetBrainsMono();
await notoColorEmoji();
