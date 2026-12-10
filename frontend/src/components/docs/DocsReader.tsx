"use client";

/**
 * 章のページの外枠。読み進んだ所までを、章の一覧の「いまの章」の区切り · 畳んだ目次の細い再生バー ·
 * 章の頭のサムネイルの線に書く。いま読んでいる節は、節の一覧のリンクに `aria-current` を付ける。
 *
 * - 読んだ所まで伸ばす線は `data-read="x"`（横）/ `"y"`（縦）、再生ヘッドは `data-read-dot`、
 *   本文は `data-read-body`、節のリンクは `data-sec="<節の id>"`。
 * - React の状態にはしない（スクロールのたびに描き直さない）。要素の style と属性を直接書く。
 */
function trackReading(root: HTMLElement | null): (() => void) | void {
  const body = root?.querySelector<HTMLElement>("[data-read-body]");
  if (!root || !body) return;
  const fills = Array.from(root.querySelectorAll<HTMLElement>("[data-read]"));
  const dots = Array.from(
    root.querySelectorAll<HTMLElement>("[data-read-dot]"),
  );
  const links = Array.from(
    root.querySelectorAll<HTMLAnchorElement>("a[data-sec]"),
  );
  const sections = Array.from(new Set(links.map((a) => a.dataset.sec ?? "")))
    .map((id) => document.getElementById(id))
    .filter((el) => el !== null);

  let frame = 0;
  let current = "";
  const update = (): void => {
    frame = 0;
    const rect = body.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const read = Math.min(
      1,
      Math.max(0, (vh * 0.45 - rect.top) / Math.max(1, rect.height - vh * 0.3)),
    );
    for (const el of fills) {
      el.style.transform =
        el.dataset.read === "y"
          ? `scaleY(${read.toFixed(4)})`
          : `scaleX(${read.toFixed(4)})`;
    }
    for (const el of dots) el.style.top = `${(read * 100).toFixed(2)}%`;

    let on = sections[0]?.id ?? "";
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top < vh * 0.45) on = sec.id;
    }
    if (on === current) return;
    current = on;
    for (const a of links) {
      if (a.dataset.sec !== on) {
        a.removeAttribute("aria-current");
        continue;
      }
      a.setAttribute("aria-current", "location");
      // 章の一覧が画面より長いとき、いまの節が一覧の中で見えるように一覧だけを動かす（ページは動かさない）。
      const box = a.closest<HTMLElement>("[data-nav-scroll]");
      if (!box || box.scrollHeight <= box.clientHeight) continue;
      const top =
        a.getBoundingClientRect().top -
        box.getBoundingClientRect().top +
        box.scrollTop;
      if (top < box.scrollTop + 72) box.scrollTop = Math.max(0, top - 72);
      else if (top + a.offsetHeight > box.scrollTop + box.clientHeight - 28)
        box.scrollTop = top + a.offsetHeight - box.clientHeight + 28;
    }
  };
  const request = (): void => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  window.addEventListener("scroll", request, { passive: true });
  window.addEventListener("resize", request);
  // 画像が読み込まれて本文の高さが変わったときも、測り直す。
  const resize =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(request);
  resize?.observe(body);
  update();
  return () => {
    window.removeEventListener("scroll", request);
    window.removeEventListener("resize", request);
    resize?.disconnect();
    if (frame) cancelAnimationFrame(frame);
  };
}

export function DocsReader({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div ref={trackReading} className={className}>
      {children}
    </div>
  );
}
