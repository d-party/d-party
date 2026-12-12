/**
 * Chrome ウェブストアの画像（ストアアイコン・プロモーションタイル・スクリーンショット）を作る。
 * テンプレートは同じディレクトリの *.html。UI の部分は、拡張機能の Storybook の Manual/Player の
 * 場面（架空のデータ・ダーク）から撮って差し込む。
 *
 * 前提: Storybook を静的ビルドしてある（`pnpm --filter d-party-chrome-extension run build-storybook`）。
 *
 *   node extension/store/src/render.mjs
 *
 * 出力は extension/store/*.png。ストアの条件（寸法、アイコン以外はアルファなしの 24 ビット PNG）を
 * 最後に確かめる。
 */
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const SRC = import.meta.dirname;
const OUT = path.resolve(SRC, "..");
const STORYBOOK = path.resolve(SRC, "../../storybook-static");
// 引用符は整形（Prettier）で変わるので、どちらでも拾う（データ URL は引用符を含まない）。
const LOGO = /(["'])(data:image\/svg\+xml;utf8,[^"']+)\1/.exec(
  readFileSync(path.resolve(SRC, "../../src/components/logo-data.ts"), "utf8"),
)[2];

// 名前 → 寸法。アイコンだけ透明な余白が要るのでアルファを残す。
const IMAGES = [
  { name: "icon", width: 128, height: 128, alpha: true },
  { name: "promo-small", width: 440, height: 280 },
  { name: "promo-marquee", width: 1400, height: 560 },
  { name: "screenshot-1", width: 1280, height: 800 },
  { name: "screenshot-2", width: 1280, height: 800 },
  { name: "screenshot-3", width: 1280, height: 800 },
];

if (!existsSync(path.join(STORYBOOK, "iframe.html"))) {
  console.error(
    "Storybook がビルドされていない: pnpm --filter d-party-chrome-extension run build-storybook",
  );
  process.exit(1);
}

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  let file = path.join(STORYBOOK, decodeURIComponent(pathname));
  if (!file.startsWith(STORYBOOK)) return res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory())
    file = path.join(file, "index.html");
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
  });
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const story = (id) =>
  `http://127.0.0.1:${server.address().port}/iframe.html?id=${id}&viewMode=story`;

const browser = await chromium.launch();
const tmp = mkdtempSync(path.join(os.tmpdir(), "d-party-store-"));
const raw = {};

// --- 素材を撮る（2 倍の解像度。テンプレートで縮めて使う） ---

// サイドバーのシェアタブ（ルームを作った直後）。ストアでは 640×400 に縮めて出るので、高さ 640 で描いて
// 1.25 倍（400×800）で使う。
{
  const page = await browser.newPage({
    colorScheme: "dark",
    deviceScaleFactor: 2.5,
    viewport: { width: 1024, height: 640 },
  });
  await page.goto(story("manual-player--created"), {
    waitUntil: "networkidle",
  });
  await page.waitForTimeout(1500);
  // サイドバーは映像（.videoWrapper）の右に並ぶ。
  const clip = await page.evaluate(() => {
    const video = document
      .querySelector(".videoWrapper")
      .getBoundingClientRect();
    return {
      x: video.right,
      y: 0,
      width: window.innerWidth - video.right,
      height: window.innerHeight,
    };
  });
  raw.sidebar = path.join(tmp, "sidebar.png");
  await page.screenshot({ path: raw.sidebar, clip });
  await page.close();
}

// リアクションが舞う映像。映像の部分が 1280×800 になるよう、サイドバーの分だけ広く描く。
{
  const page = await browser.newPage({
    colorScheme: "dark",
    deviceScaleFactor: 2,
    viewport: { width: 1600, height: 800 },
  });
  // リアクションの位置は乱数（reactionStore）で決まる。毎回同じ絵になるよう種を固定する
  // （5 つが重ならずに横へ散らばる値を選んだ。UI が変わって重なったら値を変える）。
  await page.addInitScript(() => {
    let x = 47514;
    Math.random = () => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x / 4294967296;
    };
  });
  await page.goto(story("manual-player--reactions"), {
    waitUntil: "networkidle",
  });
  // 左上の作品名の帯と月（fixtures.tsx の NightCafeArt）は、ロゴと重なるので外す。
  await page.evaluate(() => {
    const title = [...document.querySelectorAll(".videoWrapper p")].find((p) =>
      p.textContent?.includes("星降る町"),
    );
    title?.parentElement?.remove();
    for (const moon of document.querySelectorAll(
      '.videoWrapper svg circle[cx="260"][cy="150"], .videoWrapper svg circle[cx="285"][cy="135"]',
    ))
      moon.remove();
  });
  // 5 つのリアクションが出そろうのを待つ。
  await page.waitForTimeout(1300);
  const clip = await page.evaluate(() => {
    const r = document.querySelector(".videoWrapper").getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  raw.reactions = path.join(tmp, "reactions.png");
  await page.screenshot({ path: raw.reactions, clip });
  await page.close();
}

// --- テンプレートを描く ---

const rawUrls = Object.fromEntries(
  Object.entries(raw).map(([key, file]) => [key, pathToFileURL(file).href]),
);
for (const image of IMAGES) {
  const page = await browser.newPage({
    deviceScaleFactor: 1,
    viewport: { width: image.width, height: image.height },
  });
  await page.addInitScript(
    ([logo, urls]) => {
      window.__LOGO__ = logo;
      window.__RAW__ = urls;
    },
    [LOGO, rawUrls],
  );
  await page.goto(pathToFileURL(path.join(SRC, `${image.name}.html`)).href);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
  await page.screenshot({
    path: path.join(OUT, `${image.name}.png`),
    omitBackground: Boolean(image.alpha),
  });
  await page.close();
}

await browser.close();
server.close();

// --- ストアの条件を確かめる（PNG の IHDR: 幅・高さ・色の種類。2 = RGB、6 = RGBA） ---

let failed = false;
for (const image of IMAGES) {
  const file = path.join(OUT, `${image.name}.png`);
  const header = readFileSync(file).subarray(16, 26);
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const colorType = header[9];
  const expectedType = image.alpha ? 6 : 2;
  const ok =
    width === image.width &&
    height === image.height &&
    colorType === expectedType;
  if (!ok) failed = true;
  console.log(
    `${ok ? "ok  " : "NG  "}${image.name}.png ${width}x${height} ${colorType === 2 ? "RGB" : colorType === 6 ? "RGBA" : `type ${colorType}`}`,
  );
}
process.exit(failed ? 1 : 0);
