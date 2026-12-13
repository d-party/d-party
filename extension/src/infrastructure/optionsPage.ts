/**
 * 設定タブ（options.html）の項目を開く。ポップアップから「続きは設定タブで」と案内するときに使う。
 *
 * `chrome.runtime.openOptionsPage()` は、開いていればそのタブへ移るだけで、URL（`#` の項目）を
 * 渡せない。見せたい項目は `chrome.storage.session` に置き、設定タブが開いたとき · 開いている間に
 * 読んで、その項目までスクロールする（`watchOptionsSectionRequests`）。
 */

const SECTION_KEY = "optionsSection";

/**
 * 設定タブを開き（開いていればそのタブへ移り）、`section`（項目の id）を見せる。項目を置けなくても
 * 設定タブは開く（先頭が出るだけ）。開けなくても例外にしない。
 */
export async function openOptionsSection(section: string): Promise<void> {
  try {
    await chrome.storage.session.set({ [SECTION_KEY]: section });
  } catch {
    // 項目を渡せないだけ。
  }
  try {
    await chrome.runtime.openOptionsPage();
  } catch {
    // 拡張機能を読み込み直した後の古いページなど。
  }
}

/**
 * 設定タブの側。頼まれた項目を `show` に渡す。開いたときに残っていたものと、開いている間に
 * 来たもの。渡したら消す（読み込み直しで、また同じ項目へ飛ばない）。購読をやめる関数を返す。
 */
export function watchOptionsSectionRequests(
  show: (section: string) => void,
): () => void {
  const area = chrome.storage.session;
  const take = (): void => {
    void area.get(SECTION_KEY).then((items) => {
      const section: unknown = items[SECTION_KEY];
      if (typeof section !== "string") return;
      void area.remove(SECTION_KEY);
      show(section);
    });
  };
  const onChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
  ): void => {
    if (typeof changes[SECTION_KEY]?.newValue === "string") take();
  };
  take();
  area.onChanged.addListener(onChanged);
  return () => area.onChanged.removeListener(onChanged);
}
