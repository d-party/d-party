/**
 * ミュートで始まった再生を解除してもらうための、画面全体の半透明オーバーレイ。
 * 見た目は `public/css/dmm-player.css` の `.dparty-unmute-overlay*`。
 * クリックを受け止めてプレイヤーには届けない（ページのどこかをクリックさせると DMM の
 * プレイヤーに届いて一時停止してしまう）。
 */

export const UNMUTE_OVERLAY_ID = "d-party-unmute-overlay";

// lucide の mouse-pointer-click。
const CLICK_ICON = `<svg class="dparty-unmute-overlay__icon" viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/>
  <path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>
</svg>`;

/** クリックすると `onActivate` を呼ぶ。消すのは呼び出し側。 */
export function createUnmuteOverlay(onActivate: () => void): HTMLButtonElement {
  const overlay = document.createElement("button");
  overlay.id = UNMUTE_OVERLAY_ID;
  overlay.type = "button";
  overlay.className = "dparty-unmute-overlay";
  overlay.setAttribute("aria-label", "クリックしてミュートを解除");
  overlay.innerHTML = `
    <span class="dparty-unmute-overlay__card">
      ${CLICK_ICON}
      <span class="dparty-unmute-overlay__title">一度クリックしてください</span>
      <span class="dparty-unmute-overlay__text">ブラウザの制限でミュートのまま再生しています。<br>クリックすると音が出て、ホストの再生に合わせ直します。</span>
    </span>`;
  overlay.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onActivate();
  });
  return overlay;
}
