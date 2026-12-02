import { iconButton } from "./iconButton";
import { makeFontFace } from "./utils";

/**
 * DMM TV の「お気に入り / シェア」の行へ「パーティールームを作成」を差し込む。作品ページと
 * 再生ページに同じ形の行がある。行は後から現れ、サイト内の移動で作り直されるので、DOM の変化の
 * たびに確かめる。`owner` はどのページの処理が差し込んだか。サイト内の移動で行が残ったまま
 * ページが変わったら、別の持ち主のボタンは外して差し直す。返す関数を呼ぶと、DOM の変化を待たずに
 * 確かめ直す（設定でオンにしたときなど）。
 */

const DECORATED_ATTR = "data-dparty-dmm-party";

export function mountDmmPartyButton(opts: {
  owner: "detail" | "player";
  onClick: () => void;
  shouldRun: () => boolean;
}): () => void {
  // Material Icons（"groups"）は、実際に差し込むときに初めて読む。
  let fontLoaded = false;
  // 行が見つからないページを 1 回だけコンソールに残す（利用者の報告から原因を辿るため）。
  let reportedPath: string | null = null;

  const decorate = (): void => {
    if (!opts.shouldRun()) return;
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
    const existing = row.querySelector(`[${DECORATED_ATTR}]`);
    if (existing?.getAttribute(DECORATED_ATTR) === opts.owner) return;
    existing?.remove();
    if (!fontLoaded) {
      fontLoaded = true;
      makeFontFace();
    }

    const button = iconButton({
      icon: "groups",
      // dparty-btn--dmm: DMM のお気に入り / シェアに合わせた丸いボタン。
      className: "dparty-btn dparty-btn--party dparty-btn--dmm",
      tooltip: "パーティールームを作成",
      onClick: opts.onClick,
    });
    button.setAttribute(DECORATED_ATTR, opts.owner);
    row.appendChild(button);
  };

  decorate();
  const observer = new MutationObserver(() => decorate());
  observer.observe(document.body, { childList: true, subtree: true });
  return decorate;
}

// お気に入り / シェアの目印。作品ページでラベルの語尾が違っても拾えるよう、前方一致も候補にする。
const ACTION_ANCHOR_SELECTORS = [
  'button[aria-label="お気に入りボタン"]',
  '[aria-label="シェアボタン"]',
  'button[aria-label^="お気に入り"]',
  '[role="button"][aria-label^="お気に入り"]',
  'button[aria-label^="シェア"]',
  '[role="button"][aria-label^="シェア"]',
];

/** 目印から最も近い横並びの行（`div.grid`）。作品情報（`#detail-header`）の中を先に探す。 */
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
