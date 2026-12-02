import {
  DEFAULT_SETTINGS,
  type Settings,
  isServiceEnabled,
} from "@/domain/settings";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";

import { iconButton } from "../dom/iconButton";
import { reflectServiceEnabled } from "../dom/serviceEnabled";
import { makeFontFace } from "../dom/utils";

/**
 * Episode-list pages (ci_pc / tp_pc): adds "open in another tab" and "create
 * party" icons to each episode, and decorates the episode detail modal.
 *
 * The buttons are an absolute overlay on the card (public/css/style.css). Do not
 * restyle the page's own list layout: it stretches the row and draws a line
 * between the thumbnail and its frame.
 */

const DECORATED_ATTR = "data-dparty-decorated";
const MODAL_DECORATED_ATTR = "data-dparty-modal-decorated";
const PLAYLINK_ATTR = "data-dparty-playlink";

/** The player page, resolved against the current page (same origin and directory). */
function playerUrl(partId: string, party?: "create"): string {
  const url = new URL("sc_d_pc", window.location.href);
  url.searchParams.set("partId", partId);
  if (party) url.searchParams.set("party", party);
  return url.href;
}

function openInNewTab(url: string): void {
  window.open(url, "_blank", "noopener");
}

const settingsRepo = new ChromeStorageSettingsRepository();
/** Kept in sync with chrome.storage and read at click time, so changes apply without reload. */
let currentSettings: Settings = DEFAULT_SETTINGS;
// 最初の設定を読むまでは差し込まない（オフにしている人にボタンが一瞬出ないように）。
let settingsLoaded = false;
// Material Icons は、有効なときに初めて読む（オフならページに何も足さない）。
let fontLoaded = false;

ready(main);
// Subscribe before the first read so a change in between is not lost. A failed
// read falls back to the defaults.
settingsRepo.onChange(applySettings);
settingsRepo
  .getAll()
  .then(applySettings, () => applySettings(DEFAULT_SETTINGS));

function main(): void {
  decorate();
  // The list (Swiper) and the modal change after load. decorate() skips done nodes.
  const observer = new MutationObserver(() => decorate());
  observer.observe(document.body, { childList: true, subtree: true });
}

/** 設定の「dアニメストアで有効にする」。オフなら差し込まず、差し込み済みは CSS で隠す。 */
function enabled(): boolean {
  return settingsLoaded && isServiceEnabled(currentSettings, "anime-store");
}

function decorate(): void {
  if (!enabled()) return;
  if (!fontLoaded) {
    fontLoaded = true;
    makeFontFace();
  }
  decorateEpisodes();
  decorateModal();
  decoratePlaylinks();
}

function applySettings(next: Settings): void {
  currentSettings = next;
  settingsLoaded = true;
  reflectServiceEnabled(enabled());
  decorate();
}

function decorateEpisodes(): void {
  const itemList =
    document.querySelectorAll<HTMLAnchorElement>(".itemModule.list a");

  for (const item of itemList) {
    const href = item.getAttribute("href");
    if (!href || !/cd_pc/.test(href)) continue;
    if (item.hasAttribute(DECORATED_ATTR)) continue;
    item.setAttribute(DECORATED_ATTR, "1");

    const partId = href.replace(/[^0-9]/g, "");
    if (item.classList.contains("watched")) {
      item.parentElement?.classList.add("watched_episode");
    }

    const overlay = document.createElement("div");
    overlay.className = "dparty-overlay";
    overlay.appendChild(
      createButton({
        icon: "play_circle_filled",
        variant: "play",
        tooltip: "別タブで再生",
        url: playerUrl(partId),
      }),
    );
    overlay.appendChild(
      createButton({
        icon: "groups",
        variant: "party",
        tooltip: "パーティールームを作成",
        url: playerUrl(partId, "create"),
      }),
    );
    item.parentElement?.appendChild(overlay);
  }
}

function createButton(opts: {
  icon: string;
  variant: "play" | "party";
  tooltip: string;
  url: string;
}): HTMLButtonElement {
  return iconButton({
    icon: opts.icon,
    className: `dparty-btn dparty-btn--${opts.variant}`,
    tooltip: opts.tooltip,
    onClick: () => openInNewTab(opts.url),
  });
}

/**
 * The detail modal's 視聴する button. With autoAnotherTab on it opens a new tab;
 * otherwise an extra "別タブで視聴する" button sits at its right edge.
 *
 * The extra button goes inside the 視聴する pill. As a direct child of
 * #streamingQuality (a flex list) it would count as an item and halve 視聴する.
 */
function decorateModal(): void {
  const quality = document.querySelector("#streamingQuality");
  const watchButton = quality?.querySelector<HTMLElement>("a.normal");
  if (!quality || !watchButton) return;

  if (!quality.hasAttribute(MODAL_DECORATED_ATTR)) {
    quality.setAttribute(MODAL_DECORATED_ATTR, "1");

    watchButton.addEventListener(
      "click",
      (event) => {
        if (!enabled() || !currentSettings.autoAnotherTab) return; // keep native inline play
        if (!openPlayerInNewTab()) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );

    const openButton = iconButton({
      icon: "open_in_new",
      className: "dparty-btn dparty-btn--play dparty-modal-open",
      tooltip: "別タブで視聴する",
      onClick: () => openPlayerInNewTab(),
    });
    watchButton.style.position = "relative";
    watchButton.appendChild(openButton);
  }

  const openButton = quality.querySelector(".dparty-modal-open");
  openButton?.classList.toggle("dparty-hidden", currentSettings.autoAnotherTab);
}

/**
 * With autoAnotherTab on, open inline-play links in a new tab. Both carry
 * `data-partid`: `a.playlink` (hover popups) and `a.directPlayReady` (the
 * "続きから視聴する" widget on tp_pc).
 */
function decoratePlaylinks(): void {
  const links = document.querySelectorAll<HTMLElement>(
    "a.playlink[data-partid], a.directPlayReady[data-partid]",
  );

  for (const link of links) {
    if (link.hasAttribute(PLAYLINK_ATTR)) continue;
    link.setAttribute(PLAYLINK_ATTR, "1");

    link.addEventListener(
      "click",
      (event) => {
        if (!enabled() || !currentSettings.autoAnotherTab) return; // keep native inline play
        const partId = link.getAttribute("data-partid");
        if (!partId) return;
        event.preventDefault();
        event.stopPropagation();
        openInNewTab(playerUrl(partId));
      },
      true,
    );
  }
}

/** Returns false when the partId is unknown, so callers keep the native behavior. */
function openPlayerInNewTab(): boolean {
  const partId = currentPartId();
  if (!partId) return false;
  openInNewTab(playerUrl(partId));
  return true;
}

/**
 * Read from the modal thumbnail (`.../28724001_1_1.png`) so it follows prev/next;
 * falls back to the page URL.
 */
function currentPartId(): string | null {
  const img = document.querySelector<HTMLImageElement>("#modalThumbImg");
  const src = img?.getAttribute("src") ?? img?.getAttribute("data-src") ?? "";
  const match = src.match(/\/(\d+)_\d+_\d+\.(?:png|jpe?g)/i);
  return (
    match?.[1] ?? new URLSearchParams(window.location.search).get("partId")
  );
}

/** Content scripts often start after `load`, so run now if it already fired. */
function ready(fn: () => void): void {
  if (document.readyState === "complete") {
    fn();
  } else {
    window.addEventListener("load", fn, { once: true });
  }
}
