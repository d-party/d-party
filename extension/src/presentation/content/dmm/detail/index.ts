import { isServiceEnabled } from "@/domain/settings";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";

import { getParam } from "../../dom/utils";
import { mountDmmPartyButton } from "../../dom/dmmPartyButton";
import {
  loadServiceEnabled,
  reflectServiceEnabled,
} from "../../dom/serviceEnabled";
import { DETAIL_PATH, PLAYBACK_PATH, isDetailPath } from "../paths";

/**
 * 作品ページ（`/vod/detail/`）の「パーティールームを作成」。押すと同じタブで再生ページへ
 * `party=create` を付けて移る。設定の「DMM TV で有効にする」がオフの間は差し込まず、
 * 差し込み済みは CSS で隠す。
 */

let enabled = false;
const refreshButton = mountDmmPartyButton({
  owner: "detail",
  shouldRun: () => enabled && isDetailPath(),
  onClick: openCreateParty,
});
const applyEnabled = (next: boolean): void => {
  enabled = next;
  reflectServiceEnabled(next);
  if (next) refreshButton();
};
void loadServiceEnabled("dmm-tv").then(applyEnabled);
new ChromeStorageSettingsRepository().onChange((settings) =>
  applyEnabled(isServiceEnabled(settings, "dmm-tv")),
);

function openCreateParty(): void {
  const season = getParam("season");
  // `content=` が空のときも一覧から補う。
  const content = getParam("content") || firstEpisodeContentId(season);
  if (!content) {
    console.debug("[d-party] DMM TV: この作品ページから話を決められません");
    return;
  }
  const url = new URL(PLAYBACK_PATH, window.location.origin);
  if (season) url.searchParams.set("season", season);
  url.searchParams.set("content", content);
  url.searchParams.set("party", "create");
  window.location.href = url.href;
}

/**
 * URL に話が無い作品ページで、エピソードの一覧の最初の話。おすすめなど別の作品のリンクを
 * 拾わないよう、同じ season のリンクだけを見る。
 */
function firstEpisodeContentId(season: string | null): string | null {
  const links = document.querySelectorAll<HTMLAnchorElement>(
    `a[href*="${DETAIL_PATH}"][href*="content="]`,
  );
  for (const link of links) {
    const url = new URL(
      link.getAttribute("href") ?? "",
      window.location.origin,
    );
    if (season && url.searchParams.get("season") !== season) continue;
    const content = url.searchParams.get("content");
    if (content) return content;
  }
  return null;
}
