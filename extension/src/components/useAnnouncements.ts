import { use, useSyncExternalStore } from "react";

import {
  type Announcement,
  currentAnnouncement,
  withDismissed,
} from "@/domain/announcement";
import { ChromeDismissedAnnouncementsRepository } from "@/infrastructure/storage/ChromeDismissedAnnouncementsRepository";

import { createStorageStore } from "./storageStore";

const repo = new ChromeDismissedAnnouncementsRepository();

/**
 * 閉じたアナウンスの ID（`chrome.storage.local`）。読み込むまでは null で、閉じたはずのものが
 * 一瞬見えないよう、それまで何も出さない。別のコンテキスト（ポップアップ ⇔ サイドバー）で
 * 閉じたものにも追従する。
 */
const dismissedStore = createStorageStore<readonly number[] | null>(
  () => null,
  {
    // 拡張機能を再読み込みした後の content script では storage が使えない。そのときは閉じた
    // 記録が無いものとして出し、× はその場でだけ効く。
    getAll: () => repo.getAll().catch(() => []),
    onChange: (listener) => repo.onChange(listener),
  },
);

/** `load` ごとに 1 度だけ取る（描画のたびに取り直さない）。 */
const loaded = new WeakMap<
  () => Promise<Announcement[]>,
  Promise<Announcement[]>
>();

function announcementsOf(
  load: () => Promise<Announcement[]>,
): Promise<Announcement[]> {
  let promise = loaded.get(load);
  if (!promise) {
    // `load` は失敗しても空の配列で解決する前提だが、念のため UI を壊さない。
    promise = load().catch(() => []);
    loaded.set(load, promise);
  }
  return promise;
}

const dismiss = (id: number): void => {
  dismissedStore.set(withDismissed(dismissedStore.getSnapshot() ?? [], id));
  repo.add(id).catch(() => undefined);
};

export interface UseAnnouncements {
  /** 出す 1 件（閉じていないうちで一番新しいもの）。閉じた ID を読み込むまでは null。 */
  announcement: Announcement | null;
  dismiss: (id: number) => void;
}

/**
 * `load` で配信中のアナウンスを 1 度取り（`use` で待つので `<Suspense>` の中で呼ぶ）、
 * 閉じた ID で除いた先頭の 1 件を返す。
 */
export function useAnnouncements(
  load: () => Promise<Announcement[]>,
): UseAnnouncements {
  const all = use(announcementsOf(load));
  const dismissedIds = useSyncExternalStore(
    dismissedStore.subscribe,
    dismissedStore.getSnapshot,
  );
  return {
    announcement:
      dismissedIds === null ? null : currentAnnouncement(all, dismissedIds),
    dismiss,
  };
}
