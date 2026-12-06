/**
 * `chrome.storage` の値を React の `useSyncExternalStore` で読むためのストア。
 *
 * storage の読み出しは非同期なので、最後に読めた値を手元に持ち、`getSnapshot` はそれを
 * 同期で返す。最初に購読されたときに読み出しと変更の監視を始め、購読が無くなったら監視を
 * やめて初期値へ戻す（次に購読されたら読み直す。Storybook で場面を切り替えたときに前の値が
 * 残らないように）。
 */

/** `useSyncExternalStore` に渡せる読み取り専用のストア。 */
export interface ReadableStore<T> {
  subscribe: (onStoreChange: () => void) => () => void;
  getSnapshot: () => T;
}

export interface StorageStore<T> extends ReadableStore<T> {
  /** 書き込みの完了を待たずに手元の値を変える（楽観的な更新）。storage の通知で上書きされる。 */
  set: (value: T) => void;
  /** storage から読み直す（書き込みが拒まれたときに、実際に保存されている値へ戻す）。 */
  reload: () => Promise<void>;
}

export interface StorageSource<T> {
  /** 今の値。読めなければ reject してよい（手元の値のまま続ける）。 */
  getAll: () => Promise<T>;
  /** 変更を受け取る。戻り値で監視をやめる。storage が使えなければ throw してよい。 */
  onChange: (listener: (value: T) => void) => () => void;
}

export function createStorageStore<T>(
  initial: () => T,
  source: StorageSource<T>,
): StorageStore<T> {
  let value = initial();
  const listeners = new Set<() => void>();
  let stopWatching: (() => void) | null = null;
  // 監視をやめた後に届いた読み出しを捨てるための世代。
  let generation = 0;

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  const set = (next: T): void => {
    if (Object.is(next, value)) return;
    value = next;
    emit();
  };

  const reload = async (): Promise<void> => {
    const current = generation;
    try {
      const next = await source.getAll();
      if (current === generation) set(next);
    } catch {
      // 拡張機能を再読み込みした後のページなど。手元の値のまま続ける。
    }
  };

  const start = (): void => {
    const current = generation;
    try {
      stopWatching = source.onChange((next) => {
        if (current === generation) set(next);
      });
    } catch {
      stopWatching = () => undefined;
    }
    void reload();
  };

  const stop = (): void => {
    generation += 1;
    try {
      stopWatching?.();
    } catch {
      // storage が使えなくなった後（拡張機能の再読み込み）でも、外す処理で落とさない。
    }
    stopWatching = null;
    value = initial();
  };

  return {
    subscribe: (onStoreChange) => {
      listeners.add(onStoreChange);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0) stop();
      };
    },
    getSnapshot: () => value,
    set,
    reload,
  };
}

/** 変わらない値のストア（Storybook の場面など）。 */
export function constantStore<T>(value: T): ReadableStore<T> {
  return { subscribe: () => () => undefined, getSnapshot: () => value };
}
