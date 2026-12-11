/**
 * ルームが別の話へ移り、ページの中では移れないとき（ルーターが無い · 話を移す操作を取りこぼした）、
 * その話のページを読み込み直して入り直す。
 *
 * 読み込み直した先でもまた移れず、読み込み直しを繰り返すことがないよう、直前の読み込み直しを
 * タブごと（sessionStorage）に覚えておく。覚えるのは時刻だけで、ルームや利用者の情報は書かない。
 */

const STORAGE_KEY = "d-party:follow-reload";
/** 続けて読み込み直さない時間。 */
const MIN_INTERVAL_MS = 30_000;

/** `url` へ読み込み直す。直前にも読み込み直していたら、見送って false。 */
export function reloadToFollow(url: string): boolean {
  const now = Date.now();
  try {
    const last = Number(window.sessionStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < MIN_INTERVAL_MS) {
      return false;
    }
    window.sessionStorage.setItem(STORAGE_KEY, String(now));
  } catch {
    // sessionStorage が使えない（ページの設定）。繰り返しを止められないので読み込み直さない。
    return false;
  }
  window.location.href = url;
  return true;
}
