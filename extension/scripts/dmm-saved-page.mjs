/**
 * 保存した DMM TV の再生ページを `https://tv.dmm.com/vod/playback/on-demand/` として偽装配信し、
 * dev ビルドの拡張機能を読み込んだ headless Chromium で DMM 向けの content script を動かす。
 * 実サイトは契約が要るので、サイドバーの配置・折りたたみ・ルーム作成・ロビー経由の参加までを
 * これで確かめる（動画は blob なので再生の同期は見られない）。
 *
 * 前提: `docker compose up -d`（backend が http://localhost）と `pnpm build`（localhost 向けの dist/）。
 *
 *   node extension/scripts/dmm-saved-page.mjs "<ブラウザで完全保存した再生ページ.html>" [出力ディレクトリ]
 *
 * 保存した HTML は隣の `<名前>_files/` を `./<名前>_files/…` で参照する。名前に `#` などが入っていると
 * そのままでは解決できないので、配信時に `./page_files/…` へ書き換える。DMM 自身の JS は返さない
 * （hydration で DOM が入れ替わる）。
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const [htmlPath, outDir = "dmm-saved-page-out"] = process.argv.slice(2);
if (!htmlPath) {
  console.error(
    "usage: node extension/scripts/dmm-saved-page.mjs <saved.html> [outDir]",
  );
  process.exit(1);
}
const DIST = path.resolve(import.meta.dirname, "../dist");
const PLAYBACK = "https://tv.dmm.com/vod/playback/on-demand/";
const FILES_DIR = htmlPath.replace(/\.html?$/i, "_files");
const STATIC = /\.(css|jpe?g|png|webp|gif|svg|woff2?|ttf)$/i;
const MIME = {
  css: "text/css",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};
mkdirSync(outDir, { recursive: true });

// `./<名前>_files/` → `./page_files/`（HTML エスケープ済みの参照も）。
const filesRef = `./${path.basename(FILES_DIR)}/`;
const escapedRef = filesRef.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const html = readFileSync(htmlPath, "utf8")
  .replaceAll(filesRef, "./page_files/")
  .replaceAll(escapedRef, "./page_files/");
const episode = new URL(
  /property="og:url" content="([^"]+)"/
    .exec(html)?.[1]
    .replaceAll("&amp;", "&") ?? PLAYBACK,
).search;

const context = await chromium.launchPersistentContext(
  path.join(outDir, "chrome-profile"),
  {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 720 },
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      // 公開ページ（https）から localhost の backend へつなぐ。実機で chrome://flags を Disabled にするのと同じ。
      "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests",
    ],
  },
);
await context.route("**/*", (route) => {
  const url = new URL(route.request().url());
  if (url.protocol === "chrome-extension:" || url.hostname === "localhost")
    return route.continue();
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname))
    return route.continue();
  if (url.hostname !== "tv.dmm.com") return route.abort();
  // 作品ページも同じ HTML で代用する（サイト内の移動で再生ページへ入る経路を見るため）。
  if (["/vod/playback/on-demand/", "/vod/detail/"].includes(url.pathname)) {
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: html,
    });
  }
  const asset = /\/page_files\/(.+)$/.exec(url.pathname);
  if (asset && STATIC.test(url.pathname)) {
    const file = path.join(FILES_DIR, decodeURIComponent(asset[1]));
    if (existsSync(file)) {
      const ext = file.split(".").pop().toLowerCase();
      return route.fulfill({
        status: 200,
        contentType: MIME[ext] ?? "application/octet-stream",
        body: readFileSync(file),
      });
    }
  }
  return route.abort();
});

const shot = (page, name, options = {}) =>
  page.screenshot({ path: path.join(outDir, `${name}.png`), ...options });
const rectOf = (page, selector) =>
  page.evaluate((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  }, selector);

// --- ホスト: ?party=create で開き、サイドバーの配置・折りたたみ・ルーム作成を見る ---
const host = await context.newPage();
await host.goto(`${PLAYBACK}${episode}&party=create`, {
  waitUntil: "domcontentloaded",
});
const sidebar = host.locator("#d-party-sidebar-host");
await sidebar.waitFor({ state: "attached", timeout: 15000 });
await host.waitForTimeout(1500);
console.log("player:", JSON.stringify(await rectOf(host, "#vodWrapper")));
console.log(
  "sidebar:",
  JSON.stringify(await rectOf(host, "#d-party-sidebar-host")),
);
await shot(host, "1-create");

const collapse = sidebar.locator('button[aria-label="サイドバーを縮小"]');
await collapse.hover();
await host.waitForTimeout(600);
console.log(
  "collapse tooltip:",
  await sidebar
    .getByRole("tooltip")
    .innerText()
    .catch(() => "(none)"),
);
await collapse.click();
// headless では framer-motion の遷移が遅いので長めに待つ。
await host.waitForTimeout(2500);
console.log(
  "collapsed sidebar:",
  JSON.stringify(await rectOf(host, "#d-party-sidebar-host")),
);
await shot(host, "2-collapsed");
const expand = sidebar.locator('button[aria-label="サイドバーを開く"]');
await expand.hover();
await host.waitForTimeout(600);
console.log(
  "expand tooltip:",
  await sidebar
    .getByRole("tooltip")
    .innerText()
    .catch(() => "(none)"),
);
await expand.click();
await host.waitForTimeout(2500);

await sidebar.getByRole("button", { name: /ルームを作成/ }).click();
await host.waitForTimeout(3000);
await host.evaluate(() => window.scrollTo(0, 0));
await shot(host, "3-room");
const controls = await host.evaluate(() => {
  const c = document.getElementById("d-party-player-controls");
  return c
    ? {
        parent: c.parentElement.className,
        after: c.previousElementSibling
          ?.querySelector("button")
          ?.getAttribute("aria-label"),
      }
    : null;
});
console.log("controls:", JSON.stringify(controls));
const roomUrl = await sidebar
  .locator("span[title]")
  .first()
  .getAttribute("title");
console.log("room url:", roomUrl);

// --- ゲスト: ロビー → 再生ページ（party=join）→ 参加 ---
if (roomUrl) {
  const guest = await context.newPage();
  await guest.goto(roomUrl, { waitUntil: "domcontentloaded" });
  await guest.waitForURL(
    /tv\.dmm\.com\/vod\/playback\/on-demand\/.*party=join/,
    { timeout: 40000 },
  );
  console.log("guest url:", guest.url());
  const guestSidebar = guest.locator("#d-party-sidebar-host");
  await guestSidebar.waitFor({ state: "attached", timeout: 15000 });
  await guest.waitForTimeout(3000);
  await guest.evaluate(() => window.scrollTo(0, 0));
  await shot(guest, "4-guest");
  console.log(
    "guest header:",
    (await guestSidebar.locator("header").innerText()).replaceAll("\n", " / "),
  );
  // リンクから参加したときも、操作ボタンは下部コントローラの音量の右（上部バーに落ちない）。
  const guestControls = await guest.evaluate(() => {
    const c = document.getElementById("d-party-player-controls");
    return c
      ? {
          parent: c.parentElement.className,
          after: c.previousElementSibling
            ?.querySelector("button")
            ?.getAttribute("aria-label"),
          y: c.getBoundingClientRect().y,
        }
      : null;
  });
  console.log("guest controls:", JSON.stringify(guestControls));
  // 話の追従: ホストの URL を別の話に変えると、5 秒ごとのハートビートに新しい part_id が載り、
  // ゲストがページのルーター（ここでは偽物。pushState するだけ）で同じ話へ移る。
  await guest.evaluate(() => {
    window.next = {
      router: {
        push: (href) => {
          history.pushState({}, "", href);
          return Promise.resolve(true);
        },
      },
    };
  });
  await host.evaluate(() =>
    history.pushState(
      {},
      "",
      "/vod/playback/on-demand/?season=iz0b5utb4v2uk33vooahvzets&content=followtest0000000000000001",
    ),
  );
  await guest
    .waitForURL(/content=followtest0000000000000001/, { timeout: 20000 })
    .then(() =>
      console.log("guest followed via router:", new URL(guest.url()).search),
    )
    .catch(() => console.log("guest did NOT follow:", guest.url()));
  await sidebar.getByRole("tab", { name: /履歴/ }).click();
  await host.waitForTimeout(500);
  await shot(host, "5-host-history", {
    clip: { x: 960, y: 0, width: 320, height: 400 },
  });
}
// --- 通常視聴から「パーティールームを作成」で開いたサイドバーが、全画面の往復で消えないか ---
const normal = await context.newPage();
await normal.goto(`${PLAYBACK}${episode}`, { waitUntil: "domcontentloaded" });
const partyButton = normal.locator(
  'button[aria-label="パーティールームを作成"]',
);
await partyButton.waitFor({ state: "attached", timeout: 15000 });
await partyButton.evaluate((el) => el.click());
await normal.waitForTimeout(1500);
const sidebarRect = () => rectOf(normal, "#d-party-sidebar-host");
console.log("normal → create sidebar:", JSON.stringify(await sidebarRect()));
await shot(normal, "6-normal-create");
// 全画面は user activation が要るので、クリックの中で requestFullscreen する。
await normal.evaluate(() => {
  document.addEventListener(
    "pointerdown",
    () => void document.getElementById("vodWrapper").requestFullscreen(),
    { once: true, capture: true },
  );
});
await normal.mouse.click(300, 300);
await normal.waitForTimeout(1000);
console.log(
  "fullscreen:",
  await normal.evaluate(() => document.fullscreenElement?.id ?? null),
  JSON.stringify(await sidebarRect()),
);
await normal.evaluate(() => document.exitFullscreen());
await normal.waitForTimeout(1500);
console.log(
  "after exit:",
  await normal.evaluate(() => document.fullscreenElement?.id ?? null),
  JSON.stringify(await sidebarRect()),
);
await shot(normal, "7-after-fullscreen");
// --- サイト内の移動（作品ページ ⇔ 再生ページ）と、退室後の作り直し ---
// 作成モードでルームを作り、退室してから「パーティールームを作成」で開き直せること。
const spa = await context.newPage();
await spa.goto(`${PLAYBACK}${episode}&party=create`, {
  waitUntil: "domcontentloaded",
});
const spaSidebar = spa.locator("#d-party-sidebar-host");
await spaSidebar.waitFor({ state: "attached", timeout: 15000 });
await spa.waitForTimeout(1500);
await spaSidebar.getByRole("button", { name: /ルームを作成/ }).click();
await spa.waitForTimeout(2500);
await spaSidebar.getByRole("tab", { name: /操作/ }).click();
await spaSidebar.getByRole("button", { name: /退室する/ }).click();
await spa.waitForTimeout(1000);
const ownerOf = () =>
  spa.evaluate(
    () =>
      document
        .querySelector("[data-dparty-dmm-party]")
        ?.getAttribute("data-dparty-dmm-party") ?? null,
  );
const hostShown = () =>
  spa.evaluate(() => {
    const h = document.getElementById("d-party-sidebar-host");
    return h
      ? getComputedStyle(h).display !== "none" &&
          h.getBoundingClientRect().width > 0
      : false;
  });
console.log(
  "after leave: button owner",
  await ownerOf(),
  "sidebar shown",
  await hostShown(),
);
await spa
  .locator('[data-dparty-dmm-party="player"]')
  .evaluate((el) => el.click());
await spa.waitForTimeout(800);
console.log(
  "reopen after leave:",
  await hostShown(),
  "create panel:",
  await spaSidebar.getByRole("button", { name: /ルームを作成/ }).count(),
);
// 再生ページ → 作品ページ（サイト内の移動）: サイドバーを隠し、ボタンは作品ページのものに替わる。
await spa.evaluate(() =>
  history.pushState(
    {},
    "",
    "/vod/detail/?season=iz0b5utb4v2uk33vooahvzets&content=pogabbtt7iys8oxjughh9oa48",
  ),
);
await spa.evaluate(() =>
  document.body.appendChild(document.createElement("i")),
);
await spa.waitForTimeout(800);
console.log(
  "on detail: button owner",
  await ownerOf(),
  "sidebar shown",
  await hostShown(),
);
await spa.evaluate(() => history.back());
await spa.waitForTimeout(300);
await spa.evaluate(() =>
  document.body.appendChild(document.createElement("i")),
);
await spa.waitForTimeout(800);
console.log(
  "back on playback: button owner",
  await ownerOf(),
  "sidebar shown",
  await hostShown(),
);
// 入室したまま再生ページを離れたら退室する。
await spa
  .locator('[data-dparty-dmm-party="player"]')
  .evaluate((el) => el.click());
await spa.waitForTimeout(500);
await spaSidebar.getByRole("button", { name: /ルームを作成/ }).click();
await spa.waitForTimeout(2500);
await spa.evaluate(() =>
  history.pushState({}, "", "/vod/detail/?season=iz0b5utb4v2uk33vooahvzets"),
);
await spa.evaluate(() =>
  document.body.appendChild(document.createElement("i")),
);
await spa.waitForTimeout(1000);
const toast = await spa.evaluate(
  () =>
    document.getElementById("d-party-toast-host")?.shadowRoot?.textContent ??
    "",
);
console.log(
  "left on exit:",
  toast.includes("ルームから退室しました"),
  "sidebar shown",
  await hostShown(),
);
// サーバが接続を閉じても、自分で退室したので切断のアラートは出ない。
await spa.waitForTimeout(1500);
console.log(
  "no disconnect alert after leave:",
  !(
    await spa.evaluate(
      () =>
        document.getElementById("d-party-toast-host")?.shadowRoot
          ?.textContent ?? "",
    )
  ).includes("サーバーとの通信が終了"),
);
// --- 作品ページで開き、サイト内の移動で再生ページへ入る: 再生ページの本体が入る ---
const entry = await context.newPage();
await entry.goto(
  "https://tv.dmm.com/vod/detail/?season=iz0b5utb4v2uk33vooahvzets",
  { waitUntil: "domcontentloaded" },
);
await entry.waitForTimeout(1500);
await entry.evaluate(
  (search) => history.pushState({}, "", `/vod/playback/on-demand/${search}`),
  episode,
);
await entry.evaluate(() =>
  document.body.appendChild(document.createElement("i")),
);
console.log(
  "entered playback by SPA: player injected",
  await entry
    .locator('[data-dparty-dmm-party="player"]')
    .waitFor({ state: "attached", timeout: 15000 })
    .then(
      () => true,
      () => false,
    ),
  "sidebar host",
  await entry.locator("#d-party-sidebar-host").count(),
);
await context.close();
