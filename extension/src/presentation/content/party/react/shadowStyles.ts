/** Built by the `sidebar-style` rspack entry and listed in `web_accessible_resources`. */
const SHADOW_STYLE_PATH = "js/sidebar-style.css";

let cssText: Promise<string> | null = null;

function loadCss(): Promise<string> {
  cssText ??= fetch(chrome.runtime.getURL(SHADOW_STYLE_PATH)).then(
    (response) => response.text(),
  );
  return cssText;
}

/**
 * Tailwind for a shadow root. A `<style>` per root rather than a shared
 * constructable stylesheet: the text is fetched once, and nothing depends on
 * `adoptedStyleSheets` working from a content script's isolated world.
 */
export function attachShadowStyles(shadow: ShadowRoot): void {
  const style = document.createElement("style");
  // CSS は非同期に届くので、それまで中身を隠す。React の描画が先に走ると、スタイルの無い
  // 文字だけが一瞬見えてしまう。visibility なのでホストの幅（レイアウト）は変わらない。
  style.textContent = HIDE_UNTIL_STYLED;
  shadow.appendChild(style);
  loadCss().then(
    (css) => {
      style.textContent = css;
    },
    // 読めなければスタイル無しでも見せる（隠したままにすると操作できない）。
    () => {
      style.textContent = "";
    },
  );
}

const HIDE_UNTIL_STYLED = ":host { visibility: hidden !important; }";
