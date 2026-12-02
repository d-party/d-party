import { iconButton } from "./iconButton";
import { makeFontFace } from "./utils";

/**
 * DMM TV の「お気に入り / シェア」が並ぶアクション行へ「パーティー作成」アイコンを冪等に
 * 注入する共有ユーティリティ。詳細ページ（`/vod/detail`）と再生ページ（`/vod/playback`）の
 * 両方に同じ形のアクション行があるため、注入処理を一箇所に集約する。
 *
 * DMM は React の SPA でアクション行が後から現れる/作品遷移で作り替わるため、body の変化を
 * MutationObserver で監視して再注入する。`shouldRun` で対象ページを URL 等で絞れる。
 * クリック時の挙動（別ページへ遷移する／その場でサイドバーを開く 等）は `onClick` で渡す。
 */

const DECORATED_ATTR = "data-dparty-dmm-party";

export function mountDmmPartyButton(opts: {
  onClick: () => void;
  shouldRun?: () => boolean;
}): void {
  // Material Icons（"groups" グリフ）。tv.dmm.com の全ページに常駐するので、
  // 実際にボタンを差し込むページで初めて読み込む。
  let fontLoaded = false;

  // 行が見つからないページを 1 回だけコンソールに残す（実ページの DOM は保存した HTML でしか
  // 確かめられないので、利用者の報告から原因を辿れるように）。
  let reportedPath: string | null = null;

  const decorate = (): void => {
    if (opts.shouldRun && !opts.shouldRun()) return;
    const row = findActionRow();
    if (!row) {
      if (
        reportedPath !== window.location.pathname &&
        document.readyState === "complete"
      ) {
        reportedPath = window.location.pathname;
        console.debug(
          "[d-party] DMM TV: お気に入り / シェアの行が見つからないので「パーティールームを作成」を出せません",
          window.location.pathname,
          actionLabels(),
        );
      }
      return;
    }
    if (row.querySelector(`[${DECORATED_ATTR}]`)) return;
    if (!fontLoaded) {
      fontLoaded = true;
      makeFontFace();
    }

    const button = iconButton({
      icon: "groups",
      // dparty-btn--dmm で DMM のアクションボタン（お気に入り/シェア）に合わせた円形・
      // 暗い半透明・白アイコンにする（一覧用の白い角丸四角スタイルを上書き）。
      className: "dparty-btn dparty-btn--party dparty-btn--dmm",
      tooltip: "パーティールームを作成",
      onClick: opts.onClick,
    });
    button.setAttribute(DECORATED_ATTR, "1");
    // DMM のアクションボタンと縦位置を揃えるため、行に直接 append する。
    row.appendChild(button);
  };

  decorate();
  const observer = new MutationObserver(() => decorate());
  observer.observe(document.body, { childList: true, subtree: true });
}

// お気に入り / シェアのボタンの目印。再生ページでは `button[aria-label="お気に入りボタン"]` と
// `[role="button"][aria-label="シェアボタン"]`。作品ページでラベルの語尾が違っても拾えるよう、
// 前方一致も候補にする。
const ACTION_ANCHOR_SELECTORS = [
  'button[aria-label="お気に入りボタン"]',
  '[aria-label="シェアボタン"]',
  'button[aria-label^="お気に入り"]',
  '[role="button"][aria-label^="お気に入り"]',
  'button[aria-label^="シェア"]',
  '[role="button"][aria-label^="シェア"]',
];

/**
 * お気に入り / シェアが並ぶアクション行を探す。DMM の Tailwind クラスは不安定なので、
 * aria-label を起点に最も近い横並び行（`div.grid`）を辿る。作品情報（`#detail-header`）の中を
 * 先に探し、無ければページ全体から探す。
 */
function findActionRow(): HTMLElement | null {
  const scopes: ParentNode[] = [];
  const header = document.getElementById("detail-header");
  if (header) scopes.push(header);
  scopes.push(document);
  for (const scope of scopes) {
    for (const selector of ACTION_ANCHOR_SELECTORS) {
      const anchor = scope.querySelector<HTMLElement>(selector);
      if (!anchor) continue;
      const row = anchor.closest("div.grid");
      if (row instanceof HTMLElement) return row;
      // フォールバック: 起点の 2 つ上の親（ボタンのラッパの親）に寄せる。
      const fallback = anchor.parentElement?.parentElement;
      if (fallback instanceof HTMLElement) return fallback;
    }
  }
  return null;
}

/** 診断用。ページにある aria-label 付きのボタンのラベル（先頭 30 個）。 */
function actionLabels(): string[] {
  return [
    ...document.querySelectorAll(
      'button[aria-label], [role="button"][aria-label]',
    ),
  ]
    .map((el) => el.getAttribute("aria-label") ?? "")
    .filter(Boolean)
    .slice(0, 30);
}
