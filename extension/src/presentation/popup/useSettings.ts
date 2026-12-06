import { useSyncExternalStore } from "react";

import { createStorageStore } from "@/components/storageStore";
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";

const repo = new ChromeStorageSettingsRepository();

/** `chrome.storage.sync`（正）の写し。ほかのコンテキストでの変更にも追従する。 */
const settingsStore = createStorageStore(() => DEFAULT_SETTINGS, repo);

export type UpdateSetting = <K extends keyof Settings>(
  key: K,
  value: Settings[K],
) => Promise<void>;

export interface UseSettings {
  /** Defaults until the first read resolves. */
  settings: Settings;
  /** Updates local state optimistically. Never rejects: a refused write is rolled back. */
  update: UpdateSetting;
}

const update: UpdateSetting = async (key, value) => {
  settingsStore.set({ ...settingsStore.getSnapshot(), [key]: value });
  try {
    await repo.set(key, value);
  } catch {
    // The write was refused (e.g. the sync quota): show what is really stored.
    await settingsStore.reload();
  }
};

/** Mirrors `chrome.storage.sync` (the source of truth), including changes from other contexts. */
export function useSettings(): UseSettings {
  const settings = useSyncExternalStore(
    settingsStore.subscribe,
    settingsStore.getSnapshot,
  );
  return { settings, update };
}
