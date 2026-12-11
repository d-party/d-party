"use client";

import { useCallback, useRef, useState } from "react";

import { cn } from "@d-party/ui";

import { whileOnscreen } from "@/components/motion/offscreen";
import { LineIcon, PauseIcon, PlayIcon, SyncIcon } from "@/components/ui/icons";
import { phrases } from "@/components/ui/phrases";
import { pad2 } from "@/lib/format";

import styles from "./HowToPlayer.module.css";

/** 1 チャプターの長さ（秒）。4 チャプターで 24 秒。 */
const LEN = 6;
/** 終わりで止まってから頭に戻るまで（秒）。 */
const TAIL = 1.6;

function Art({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className={styles.art} aria-hidden="true">
      <LineIcon strokeWidth={1.5}>{children}</LineIcon>
    </span>
  );
}

/** `title` は文節に分けて持つ（`phrases`。WebKit でも語の途中で折れないように）。 */
const STEPS: {
  title: string[];
  text: React.ReactNode;
  art: React.ReactNode;
}[] = [
  {
    title: ["Google Chrome / Microsoft Edge に", "追加"],
    text: (
      <>
        Chrome ウェブストアから <span className="nw">d-party</span>{" "}
        をインストール
        <span className="nw">（Edge でも利用できます）。</span>
      </>
    ),
    art: (
      <Art>
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <path d="M3 8.5h18" />
        <path d="M6 6.25h.01" />
        <path d="M8.5 6.25h.01" />
        <path d="M12 11.5v5.5" />
        <path d="M9.25 14.25h5.5" />
      </Art>
    ),
  },
  {
    title: ["アニメを", "開く"],
    text: (
      <>
        <span className="nw">dアニメストア</span>・
        <span className="nw">DMM TV</span>{" "}
        で一緒に観たい作品のプレイヤーを開く。
      </>
    ),
    art: (
      <Art>
        <rect x="2.5" y="4.5" width="19" height="13" rx="2.5" />
        <path d="M8 21h8" />
        <path d="M10.2 8.4v5.2l4.4-2.6Z" />
      </Art>
    ),
  },
  {
    title: ["リンクを", "共有"],
    text: "生成されたルームリンクを友達に送るだけ。",
    art: (
      <Art>
        <path d="M10 13.5a4.5 4.5 0 0 0 6.4.4l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4l-1.4 1.4" />
        <path d="M14 10.5a4.5 4.5 0 0 0-6.4-.4L5 12.7a4.5 4.5 0 0 0 6.4 6.4l1.4-1.4" />
      </Art>
    ),
  },
  {
    title: ["一緒に", "視聴"],
    text: "全員そろったら再生。あとは自動でシンクします。",
    art: (
      <span className={styles.art} aria-hidden="true">
        <SyncIcon strokeWidth={1.5} />
      </span>
    ),
  },
];

const TOTAL = STEPS.length * LEN;

/**
 * 「使い方はかんたん」の動画のプレイヤー。1 本のシークバーが 4 つのチャプターに分かれ、再生ヘッドが
 * 1 から 4 へ進む（1 チャプター 6 秒）。いまのチャプターの説明を出し、hover / キーボードのフォーカスを
 * 当てたチャプターの説明も出す。チャプターを押すとそこから再生する。
 *
 * - 動きを減らす設定では自動で再生しない（押せば動く）。画面外では止まる（無限の動き 1 つ分）。
 *   毎フレームの描き直し（requestAnimationFrame）は、再生していて画面に入っている間だけ回す。止まっている
 *   間は、チャプターへ飛んだときと大きさが変わったときに 1 度だけ描く。
 * - スクリプトが動く前（と動かないとき）は、4 枚の説明が縦に並ぶ。重ねて 1 枚ずつ出すのは、このスクリプトが
 *   動いてから（入れ物に `data-ready` が付いてから）。
 * - 再生ヘッドの位置は、横のバー（PC）でも縦のバー（スマホ）でも、バーの実際の位置から測って置く。
 */
export function HowToPlayer(): React.JSX.Element {
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [peek, setPeek] = useState(-1);
  const [sec, setSec] = useState(0);
  // 毎フレーム進む値（再生位置 t）は state にせず、ここに持つ。
  const live = useRef({
    t: 0,
    playing: false,
    reduce: false,
    paint: () => {},
    wake: () => {},
  });

  const attach = useCallback((vp: HTMLDivElement | null) => {
    if (!vp) return;
    const s = live.current;
    const box = vp.querySelector<HTMLElement>("[data-chaps]");
    const head = vp.querySelector<HTMLElement>("[data-head]");
    const tracks = Array.from(vp.querySelectorAll<HTMLElement>("[data-track]"));
    const fills = Array.from(vp.querySelectorAll<HTMLElement>("[data-fill]"));
    if (!box || !head || tracks.length !== STEPS.length) return;

    const memo = new Map<HTMLElement, string>();
    const setTransform = (el: HTMLElement, value: string): void => {
      if (memo.get(el) === value) return;
      memo.set(el, value);
      el.style.transform = value;
    };
    let shownCur = 0;
    let shownSec = 0;
    const paint = (): void => {
      const t = Math.min(s.t, TOTAL - 0.001);
      const c = Math.floor(t / LEN);
      const k = (t - c * LEN) / LEN;
      // 先に位置を読む（書き込みの前）。
      const track = tracks[c];
      const vertical = track.offsetHeight > track.offsetWidth;
      const b = box.getBoundingClientRect();
      const r = track.getBoundingClientRect();
      const x = vertical
        ? r.left - b.left + r.width / 2
        : r.left - b.left + k * r.width;
      const y = vertical
        ? r.top - b.top + k * r.height
        : r.top - b.top + r.height / 2;
      fills.forEach((fill, i) => {
        const f = i < c ? 1 : i === c ? k : 0;
        setTransform(
          fill,
          `${vertical ? "scaleY" : "scaleX"}(${f.toFixed(4)})`,
        );
      });
      setTransform(head, `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`);
      if (c !== shownCur) {
        shownCur = c;
        setCur(c);
      }
      const whole = Math.floor(t);
      if (whole !== shownSec) {
        shownSec = whole;
        setSec(whole);
      }
    };

    let last = 0;
    let frame = 0;
    let onscreen = false;
    const step = (now: number): void => {
      frame = 0;
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      if (s.playing) {
        s.t += dt;
        if (s.t >= TOTAL + TAIL) s.t = 0;
      }
      paint();
      if (s.playing && onscreen) frame = requestAnimationFrame(step);
    };
    // 再生していて、画面に入っている間だけ回す（止めたら次のフレームで止まる）。
    const wake = (): void => {
      if (frame || !s.playing || !onscreen) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };
    const stop = whileOnscreen(vp, () => {
      onscreen = true;
      wake();
      return () => {
        onscreen = false;
        cancelAnimationFrame(frame);
        frame = 0;
      };
    });
    // 止まっている間も、幅が変わればバーの位置が変わるので描き直す。
    const resize = new ResizeObserver(() => paint());
    resize.observe(box);

    s.paint = paint;
    s.wake = wake;
    s.reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    s.playing = !s.reduce;
    setPlaying(s.playing);
    vp.setAttribute("data-ready", "");
    paint();
    wake();
    return () => {
      stop();
      resize.disconnect();
      s.paint = () => {};
      s.wake = () => {};
    };
  }, []);

  const play = (on: boolean): void => {
    const s = live.current;
    if (on && s.t >= TOTAL) s.t = 0;
    s.playing = on;
    setPlaying(on);
    s.wake();
  };

  const jump = (i: number): void => {
    const s = live.current;
    s.t = i * LEN;
    setPeek(-1);
    if (!s.reduce) play(true);
    s.paint();
  };

  const show = peek >= 0 ? peek : cur;

  return (
    <div ref={attach} className={styles.vp}>
      <div className={styles.screen}>
        <ol className={styles.slides}>
          {STEPS.map(({ title, text, art }, i) => (
            <li
              key={title.join("")}
              className={cn(styles.slide, i === show && styles.on)}
            >
              <div className={styles.txt}>
                <p className={styles.no}>
                  {pad2(i + 1)}
                  <span> / {pad2(STEPS.length)}</span>
                </p>
                <h3 className={styles.title}>{phrases(...title)}</h3>
                <p className={styles.desc}>{text}</p>
              </div>
              {art}
            </li>
          ))}
        </ol>
      </div>
      <div className={styles.ctrl}>
        <button
          className={styles.pp}
          type="button"
          aria-label={playing ? "一時停止" : "再生"}
          onClick={() => play(!live.current.playing)}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <div
          className={styles.chaps}
          data-chaps=""
          role="group"
          aria-label="チャプター"
          onPointerLeave={() => setPeek(-1)}
        >
          {STEPS.map(({ title }, i) => (
            <button
              key={title.join("")}
              className={cn(
                styles.chap,
                i === cur && styles.cur,
                i === peek && styles.peek,
              )}
              type="button"
              aria-current={i === cur ? "step" : undefined}
              onClick={() => jump(i)}
              onPointerEnter={() => setPeek(i)}
              onFocus={(e) => {
                // キーボードのフォーカスだけ（押したときのフォーカスでは出さない）。
                if (e.currentTarget.matches(":focus-visible")) setPeek(i);
              }}
              onBlur={() => setPeek(-1)}
            >
              <span className={styles.seg} aria-hidden="true">
                <span className={styles.track} data-track="">
                  <i className={styles.fill} data-fill="" />
                </span>
              </span>
              <span className={styles.lab}>
                <span className="num">{pad2(i + 1)}</span>
                <span className={styles.name}>{phrases(...title)}</span>
              </span>
            </button>
          ))}
          <span className={styles.head} data-head="" aria-hidden="true" />
        </div>
        <p className={styles.time} aria-hidden="true">
          <span>00:{pad2(sec)}</span> <span>/ 00:{pad2(TOTAL)}</span>
        </p>
      </div>
    </div>
  );
}
