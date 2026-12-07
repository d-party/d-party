import type { EffectType } from "@/domain/effects";

import { CLAP_PATH } from "./clapPath";

/**
 * エフェクトを 1 枚の canvas に描く粒子エンジン。
 *
 * 座標は幅 1280 の仮想空間で書き、canvas の幅へ拡大する（高さ `h` はプレイヤーの縦横比に従う）。
 * 描くものが無くなったら requestAnimationFrame を止める。
 */

const W = 1280;
const TAU = Math.PI * 2;
/** 打ち上げの減速の強さ（大きいほど、頂点の手前で長く粘る）。 */
const ROCKET_EASE = 2.6;

/** 同時に再生するエフェクトの上限。達している間は新しいものを捨てる（受け手のタブを固めない）。 */
export const MAX_ACTIVE_EFFECTS = 3;

/** 再生が終わるまでのおおよその時間。同時再生の数を数えるのに使う。 */
const DURATION_MS: Record<EffectType, number> = {
  fireworks: 7200,
  clap: 2800,
  party: 5600,
  cracker: 4800,
  missile: 3800,
};

const COLORS = [
  "#ff4d5e",
  "#ffd23f",
  "#3ddc97",
  "#4cc9f0",
  "#b388ff",
  "#ff8fab",
  "#ffffff",
];
const LIGHT_COLORS = [
  "#ff4d8d",
  "#4cc9f0",
  "#ffd23f",
  "#3ddc97",
  "#b388ff",
  "#ff7a45",
];
const CLAP_COLORS = ["#ffd23f", "#ffe9a8", "#ffb347", "#ffffff"];

interface Base {
  life: number;
  max: number;
}
interface Moving extends Base {
  x: number;
  y: number;
  vx: number;
  vy: number;
}
/** 打ち上げ。`(x0, y0)` から `(tx, ty)` へ、頂点に近づくほど遅くなりながら昇る。 */
interface Rocket extends Moving {
  k: "rocket";
  x0: number;
  y0: number;
  tx: number;
  ty: number;
  c: string;
  size: "normal" | "big" | "small";
}
interface Spark extends Moving {
  k: "spark";
  c: string;
  g: number;
  drag: number;
  sz: number;
}
interface Paper extends Moving {
  k: "paper";
  c: string;
  g: number;
  drag: number;
  term: number;
  sway: number;
  rot: number;
  vr: number;
  ph: number;
  vph: number;
  w: number;
  h: number;
}
interface Ribbon extends Moving {
  k: "ribbon";
  c: string;
  g: number;
  drag: number;
  term: number;
  ph: number;
  vph: number;
  amp: number;
  pts: { x: number; y: number }[];
}
interface Popper extends Base {
  k: "popper";
  left: boolean;
  pops: number[];
}
interface ClapIcon extends Base {
  k: "icon";
  x: number;
  y: number;
  vy: number;
  sz: number;
  ph: number;
  vph: number;
  c: string;
}
interface BigClap extends Base {
  k: "big";
}
interface Flash extends Base {
  k: "flash";
  a: number;
  c: string;
}
interface Party extends Base {
  k: "party";
  beams: { a: number; w: number; ph: number; c: string }[];
  dots: {
    x: number;
    y: number;
    v: number;
    ph: number;
    r: number;
    a: number;
    c: string;
  }[];
}
interface Missile extends Base {
  k: "missile";
  x: number;
  y: number;
  x0: number;
  y0: number;
  tx: number;
  ty: number;
}
interface Puff extends Moving {
  k: "puff";
  drag: number;
  r0: number;
  r1: number;
  a: number;
  c: string;
}
interface Fire extends Moving {
  k: "fire";
  drag: number;
  r: number;
}
/** 花火が開いた瞬間の、色のついた光のにじみ。 */
interface Glow extends Base {
  k: "glow";
  x: number;
  y: number;
  r: number;
  c: string;
}
interface Ring extends Base {
  k: "ring";
  x: number;
  y: number;
}

type Part =
  | Rocket
  | Spark
  | Paper
  | Ribbon
  | Popper
  | ClapIcon
  | BigClap
  | Flash
  | Party
  | Missile
  | Puff
  | Fire
  | Glow
  | Ring;

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const pick = (list: readonly string[]): string =>
  list[Math.floor(Math.random() * list.length)] ?? "#ffffff";

export class EffectEngine {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly clap = new Path2D(CLAP_PATH);
  private readonly parts: Part[] = [];
  private queue: { t: number; fn: () => void }[] = [];
  /** 再生中のエフェクトが終わる時刻（`performance.now()`）。 */
  private endsAt: number[] = [];
  private time = 0;
  private last = 0;
  private raf = 0;
  private shake = 0;
  /** 仮想空間の高さ。 */
  private h = 720;
  private scale = 1;

  /** `reducedMotion` では画面の揺れを止め、全面の光を弱める。 */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly reducedMotion: boolean,
  ) {
    this.ctx = canvas.getContext("2d");
  }

  /** 表示サイズ（CSS px）に合わせる。 */
  resize(cssWidth: number, cssHeight: number): void {
    if (cssWidth <= 0 || cssHeight <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);
    this.scale = this.canvas.width / W;
    this.h = this.canvas.height / this.scale;
  }

  /** 再生しなかったら `false`（上限に達している・タブが裏にある）。 */
  play(effect: EffectType): boolean {
    // 裏のタブでは requestAnimationFrame が止まる。受けた分を溜めると、戻った瞬間にまとめて
    // 再生してタブが固まるので、見えていない間のものは捨てる。
    if (document.hidden) return false;
    const now = performance.now();
    this.endsAt = this.endsAt.filter((t) => t > now);
    if (this.endsAt.length >= MAX_ACTIVE_EFFECTS) return false;
    this.endsAt.push(now + DURATION_MS[effect]);
    this.spawn(effect);
    if (!this.raf) {
      this.last = now;
      this.raf = requestAnimationFrame(this.tick);
    }
    return true;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.parts.length = 0;
    this.queue = [];
    this.endsAt = [];
  }

  private readonly tick = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    this.step(dt);
    this.draw();
    this.raf =
      this.parts.length > 0 || this.queue.length > 0
        ? requestAnimationFrame(this.tick)
        : 0;
  };

  private at(delay: number, fn: () => void): void {
    this.queue.push({ t: this.time + delay, fn });
  }

  private flash(a: number, max: number, c: string): void {
    this.parts.push({
      k: "flash",
      life: 0,
      max,
      a: this.reducedMotion ? a * 0.3 : a,
      c,
    });
  }

  private spawn(effect: EffectType): void {
    const P = this.parts;
    const H = this.h;
    switch (effect) {
      case "fireworks": {
        // `time` 秒かけて高さ `ty` まで昇り、そこで開く。
        const launch = (
          x: number,
          ty: number,
          time: number,
          size: Rocket["size"],
          c: string,
        ): void => {
          P.push({
            k: "rocket",
            x,
            y: H,
            x0: x,
            y0: H,
            tx: x + (size === "normal" ? rand(-40, 40) : 0),
            ty,
            vx: 0,
            vy: 0,
            life: 0,
            max: time,
            c,
            size,
          });
        };
        for (let i = 0; i < 12; i++) {
          this.at(i * 0.3 + rand(0, 0.12), () =>
            launch(
              rand(160, 1120),
              rand(H * 0.14, H * 0.45),
              rand(0.95, 1.2),
              "normal",
              pick(COLORS),
            ),
          );
        }
        // 締め: 中央に大玉を 1 つ、少し遅れて周りに小さいもの。
        const cy = H * 0.42;
        const k = H / 720;
        this.at(3.7, () => launch(W / 2, cy, 1.15, "big", "#ffd23f"));
        const around: [number, number][] = [
          [-390, 20],
          [-260, -140],
          [260, -140],
          [390, 20],
          [-170, 180],
          [170, 180],
        ];
        around.forEach(([dx, dy], i) => {
          this.at(4.2 + i * 0.09, () =>
            launch(W / 2 + dx, cy + dy * k, 0.95, "small", pick(COLORS)),
          );
        });
        break;
      }
      case "clap": {
        P.push({ k: "big", life: 0, max: 2.3 });
        for (let i = 0; i < 4; i++) {
          this.at(i * 0.25, () => this.flash(0.09, 0.22, "#ffd23f"));
        }
        for (let i = 0; i < 52; i++) {
          this.at(rand(0.1, 2), () =>
            P.push({
              k: "icon",
              x: rand(40, W - 40),
              y: H + 50,
              vy: rand(-430, -250),
              sz: rand(34, 84),
              ph: rand(0, TAU),
              vph: rand(5, 9),
              life: 0,
              max: rand(1.6, 2.6),
              c: pick(CLAP_COLORS),
            }),
          );
        }
        break;
      }
      case "party": {
        const beams: Party["beams"] = LIGHT_COLORS.map((c, i) => ({
          a: -1 + i * 0.4,
          w: rand(0.8, 1.7),
          ph: rand(0, TAU),
          c,
        }));
        const dots: Party["dots"] = [];
        for (let i = 0; i < 80; i++) {
          dots.push({
            x: rand(0, 1400),
            y: rand(20, H - 20),
            v: rand(120, 260) * (i % 2 ? 1 : -1),
            ph: rand(0, TAU),
            r: rand(4, 11),
            a: rand(0.35, 0.8),
            c: pick([...LIGHT_COLORS, "#ffffff", "#ffffff"]),
          });
        }
        // 画面を暗くする層なので、ほかの粒子より下に描く。
        P.unshift({ k: "party", life: 0, max: 5.6, beams, dots });
        break;
      }
      case "cracker": {
        const pop = (left: boolean): void => {
          const dir = left ? 1 : -1;
          // クラッカーの口の位置（`drawPopper` の本体の先）。
          const x0 = left ? 129 : W - 129;
          const y0 = H - 179;
          const shoot = (
            minDeg: number,
            maxDeg: number,
            minV: number,
            maxV: number,
          ): { vx: number; vy: number } => {
            const a = (rand(minDeg, maxDeg) * Math.PI) / 180;
            const v = rand(minV, maxV);
            return { vx: dir * Math.cos(a) * v, vy: -Math.sin(a) * v };
          };
          for (let i = 0; i < 9; i++) {
            P.push({
              k: "ribbon",
              x: x0,
              y: y0,
              ...shoot(32, 78, 700, 1500),
              g: 520,
              drag: 1.7,
              term: 150,
              ph: rand(0, TAU),
              vph: rand(9, 15),
              amp: rand(10, 20),
              pts: [],
              life: 0,
              max: rand(2.6, 3.4),
              c: pick(COLORS),
            });
          }
          for (let i = 0; i < 110; i++) {
            P.push({
              k: "paper",
              x: x0,
              y: y0,
              ...shoot(30, 80, 500, 1500),
              g: 700,
              drag: 1.5,
              term: 300,
              sway: 50,
              rot: rand(0, TAU),
              vr: rand(-6, 6),
              ph: rand(0, TAU),
              vph: rand(4, 10),
              w: rand(8, 14),
              h: rand(10, 20),
              life: 0,
              max: 7,
              c: pick(COLORS),
            });
          }
          for (let i = 0; i < 36; i++) {
            P.push({
              k: "spark",
              x: x0,
              y: y0,
              ...shoot(25, 85, 300, 1100),
              g: 300,
              drag: 2.2,
              life: 0,
              max: rand(0.5, 1),
              c: "#ffe9a8",
              sz: rand(2, 3.5),
            });
          }
          this.flash(0.1, 0.25, "#ffe9a8");
        };
        P.push({ k: "popper", left: true, life: 0, max: 3.2, pops: [0.4, 1.52] });
        P.push({ k: "popper", left: false, life: 0, max: 3.2, pops: [0.52, 1.4] });
        this.at(0.4, () => pop(true));
        this.at(0.52, () => pop(false));
        this.at(1.4, () => pop(false));
        this.at(1.52, () => pop(true));
        break;
      }
      case "missile":
        P.push({
          k: "missile",
          x0: -90,
          y0: -30,
          tx: W / 2,
          ty: H * 0.55,
          x: -90,
          y: -30,
          life: 0,
          max: 0.95,
        });
        break;
    }
  }

  private burst(p: Rocket): void {
    const big = p.size === "big";
    const small = p.size === "small";
    const n = big ? 440 : small ? 80 : 170;
    const v0 = big ? 700 : small ? 210 : rand(330, 480);
    const lifeScale = big ? 1.7 : small ? 0.9 : 1.2;
    const second = big || Math.random() < 0.35 ? "#ffffff" : p.c;
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU);
      const v = v0 * (0.3 + 0.7 * Math.sqrt(Math.random()));
      this.parts.push({
        k: "spark",
        x: p.x,
        y: p.y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        g: 150,
        drag: 1.7,
        life: 0,
        max: rand(0.9, 1.6) * lifeScale,
        c: i % 4 ? p.c : second,
        sz: (big ? 4.5 : small ? 2.5 : 3.2) + rand(0, 2),
      });
    }
    // 芯: 中心の近くに残る白い火花で、開いた形をはっきりさせる。
    for (let i = 0; i < n / 4; i++) {
      const a = rand(0, TAU);
      const v = v0 * rand(0.1, 0.45);
      this.parts.push({
        k: "spark",
        x: p.x,
        y: p.y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        g: 120,
        drag: 1.7,
        life: 0,
        max: rand(0.6, 1.1) * lifeScale,
        c: "#fff3d6",
        sz: (big ? 3.5 : 2.2) + rand(0, 1.2),
      });
    }
    this.parts.push({
      k: "glow",
      x: p.x,
      y: p.y,
      r: v0 * (big ? 0.75 : 0.6),
      c: p.c,
      life: 0,
      max: big ? 0.9 : 0.55,
    });
    this.flash(big ? 0.28 : small ? 0.06 : 0.13, big ? 0.55 : 0.3, p.c);
  }

  private explode(x: number, y: number): void {
    const P = this.parts;
    if (!this.reducedMotion) this.shake = 1;
    for (let i = 0; i < 16; i++) {
      const a = rand(0, TAU);
      const v = rand(40, 260);
      P.push({
        k: "puff",
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 60,
        drag: 1.6,
        r0: rand(40, 70),
        r1: rand(120, 190),
        a: 0.6,
        c: "#2b2622",
        life: 0,
        max: rand(1.6, 2.6),
      });
    }
    for (let i = 0; i < 34; i++) {
      const a = rand(0, TAU);
      const v = rand(80, 760);
      P.push({
        k: "fire",
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        drag: 3.2,
        r: rand(50, 120),
        life: 0,
        max: rand(0.55, 1.1),
      });
    }
    for (let i = 0; i < 130; i++) {
      const a = rand(0, TAU);
      const v = rand(250, 1250);
      P.push({
        k: "spark",
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 150,
        g: 620,
        drag: 1.3,
        life: 0,
        max: rand(0.7, 1.7),
        c: i % 3 ? "#ffb347" : "#fff3c4",
        sz: rand(2, 4.5),
      });
    }
    P.push({ k: "ring", x, y, life: 0, max: 0.65 });
    this.flash(0.75, 0.45, "#fff3c4");
  }

  private step(dt: number): void {
    this.time += dt;
    this.shake *= Math.exp(-5 * dt);
    if (this.shake < 0.01) this.shake = 0;

    const due = this.queue.filter((e) => e.t <= this.time);
    this.queue = this.queue.filter((e) => e.t > this.time);
    for (const e of due) e.fn();

    const H = this.h;
    const added: Part[] = [];
    // `burst` / `explode` は this.parts の末尾へ足す。走査は今ある分だけにし、足された分は残す。
    // 予約した処理（`at`）が配列を掴んでいるので、作り直さずに同じ配列を詰める。
    const current = this.parts;
    const count = current.length;
    let kept = 0;
    for (let i = 0; i < count; i++) {
      const p = current[i];
      if (!p) continue;
      p.life += dt;
      let dead = p.life >= p.max;
      switch (p.k) {
        case "rocket": {
          // 実物と同じく、勢いよく上がって頂点の手前で減速し、ほぼ止まったところで開く。
          const rest = Math.max(0, 1 - p.life / p.max);
          const eased = 1 - Math.pow(rest, ROCKET_EASE);
          const speed = (ROCKET_EASE * Math.pow(rest, ROCKET_EASE - 1)) / p.max;
          p.x = p.x0 + (p.tx - p.x0) * eased;
          p.y = p.y0 + (p.ty - p.y0) * eased;
          // 尾の長さに使う。
          p.vx = (p.tx - p.x0) * speed;
          p.vy = (p.ty - p.y0) * speed;
          if (dead) this.burst(p);
          break;
        }
        case "spark": {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy = p.vy * d + p.g * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          break;
        }
        case "paper": {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy = Math.min(p.term, p.vy * d + p.g * dt);
          p.ph += p.vph * dt;
          p.rot += p.vr * dt;
          p.x += (p.vx + Math.sin(p.ph * 0.6) * p.sway) * dt;
          p.y += p.vy * dt;
          if (p.y > H + 40 || p.x < -80 || p.x > W + 80) dead = true;
          break;
        }
        case "ribbon": {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy = Math.min(p.term, p.vy * d + p.g * dt);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.ph += p.vph * dt;
          const speed = Math.hypot(p.vx, p.vy) || 1;
          const offset = Math.sin(p.ph) * p.amp;
          for (const point of p.pts) point.y += 28 * dt;
          // 進む向きと直角に振って、波打った紙テープにする。
          p.pts.push({
            x: p.x - (p.vy / speed) * offset,
            y: p.y + (p.vx / speed) * offset,
          });
          if (p.pts.length > 34) p.pts.shift();
          break;
        }
        case "icon":
          p.y += p.vy * dt;
          p.ph += p.vph * dt;
          break;
        case "missile": {
          const e = Math.pow(Math.min(1, p.life / p.max), 1.8);
          p.x = p.x0 + (p.tx - p.x0) * e;
          p.y = p.y0 + (p.ty - p.y0) * e;
          added.push({
            k: "puff",
            x: p.x + rand(-5, 5),
            y: p.y + rand(-5, 5),
            vx: 0,
            vy: -20,
            drag: 0,
            r0: 10,
            r1: 34,
            a: 0.55,
            c: "#c9ced8",
            life: 0,
            max: 0.9,
          });
          if (dead) this.explode(p.tx, p.ty);
          break;
        }
        case "puff":
        case "fire": {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy *= d;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          break;
        }
        default:
          break;
      }
      if (!dead) current[kept++] = p;
    }
    for (let i = count; i < current.length; i++) {
      const p = current[i];
      if (p) current[kept++] = p;
    }
    current.length = kept;
    for (const p of added) current.push(p);
  }

  private draw(): void {
    const c = this.ctx;
    if (!c) return;
    const H = this.h;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const shake = this.shake * 22 * this.scale;
    c.setTransform(
      this.scale,
      0,
      0,
      this.scale,
      rand(-0.5, 0.5) * shake,
      rand(-0.5, 0.5) * shake,
    );
    c.lineCap = "round";
    c.lineJoin = "round";
    for (const p of this.parts) {
      const u = p.life / p.max;
      switch (p.k) {
        case "rocket":
        case "spark": {
          const rocket = p.k === "rocket";
          const tail = rocket ? 0.05 : 0.06;
          c.globalCompositeOperation = "lighter";
          c.globalAlpha = rocket ? 0.9 : Math.max(0, 1 - u * u);
          c.strokeStyle = rocket ? "#fff3d6" : p.c;
          c.lineWidth = p.k === "rocket" ? 3 : p.sz;
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(p.x - p.vx * tail, p.y - p.vy * tail);
          c.stroke();
          break;
        }
        case "paper":
          c.globalCompositeOperation = "source-over";
          c.globalAlpha = u > 0.85 ? Math.max(0, (1 - u) / 0.15) : 1;
          c.fillStyle = p.c;
          c.save();
          c.translate(p.x, p.y);
          c.rotate(p.rot);
          // 裏返りながら落ちるように見せる。
          c.scale(1, Math.cos(p.ph));
          c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          c.restore();
          break;
        case "ribbon": {
          const [first, ...rest] = p.pts;
          if (!first || rest.length === 0) break;
          c.globalCompositeOperation = "source-over";
          c.globalAlpha = u > 0.75 ? Math.max(0, (1 - u) / 0.25) : 1;
          c.strokeStyle = p.c;
          c.lineWidth = 4;
          c.beginPath();
          c.moveTo(first.x, first.y);
          for (const point of rest) c.lineTo(point.x, point.y);
          c.stroke();
          break;
        }
        case "popper":
          this.drawPopper(c, p, H);
          break;
        case "icon":
          c.globalCompositeOperation = "source-over";
          c.globalAlpha =
            Math.min(1, u / 0.1) * (u > 0.7 ? Math.max(0, (1 - u) / 0.3) : 1);
          c.fillStyle = p.c;
          c.save();
          c.translate(p.x + Math.sin(p.ph) * 14, p.y);
          c.rotate(Math.sin(p.ph) * 0.22);
          c.scale(p.sz / 512, p.sz / 512);
          c.translate(-256, -256);
          c.fill(this.clap);
          c.restore();
          break;
        case "big": {
          const t = Math.min(1, p.life / 0.35);
          // 少し行き過ぎてから戻る（ease-out-back）。
          const back =
            1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);
          const beat = Math.sin(p.life * Math.PI * 4);
          const size = back * (1 + 0.09 * Math.abs(beat));
          const alpha = u > 0.75 ? Math.max(0, (1 - u) / 0.25) : 1;
          const cy = H * 0.46;
          c.globalCompositeOperation = "source-over";
          c.globalAlpha = 0.4 * alpha;
          c.fillStyle = "#000000";
          c.beginPath();
          c.arc(W / 2, cy, 210 * size, 0, TAU);
          c.fill();
          c.globalAlpha = alpha;
          c.fillStyle = "#ffd23f";
          c.save();
          c.translate(W / 2, cy);
          c.rotate(beat * 0.05);
          c.scale((280 * size) / 512, (280 * size) / 512);
          c.translate(-256, -256);
          c.fill(this.clap);
          c.restore();
          break;
        }
        case "flash":
          c.globalCompositeOperation = "lighter";
          c.globalAlpha = p.a * (1 - u);
          c.fillStyle = p.c;
          c.fillRect(-40, -40, W + 80, H + 80);
          break;
        case "party":
          this.drawParty(c, p, H);
          break;
        case "puff":
          c.globalCompositeOperation = "source-over";
          c.globalAlpha = p.a * (1 - u);
          c.fillStyle = p.c;
          c.beginPath();
          c.arc(p.x, p.y, p.r0 + (p.r1 - p.r0) * u, 0, TAU);
          c.fill();
          break;
        case "fire":
          c.globalCompositeOperation = "lighter";
          c.globalAlpha = 0.85 * (1 - u);
          c.fillStyle = u < 0.25 ? "#fff3c4" : u < 0.55 ? "#ffb347" : "#ff5a1f";
          c.beginPath();
          c.arc(p.x, p.y, p.r * (0.5 + 0.9 * u), 0, TAU);
          c.fill();
          break;
        case "glow": {
          const gradient = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
          gradient.addColorStop(0, p.c);
          gradient.addColorStop(1, "rgba(0,0,0,0)");
          c.globalCompositeOperation = "lighter";
          c.globalAlpha = 0.55 * (1 - u);
          c.fillStyle = gradient;
          c.beginPath();
          c.arc(p.x, p.y, p.r, 0, TAU);
          c.fill();
          break;
        }
        case "ring":
          c.globalCompositeOperation = "lighter";
          c.globalAlpha = 0.7 * (1 - u);
          c.strokeStyle = "#ffffff";
          c.lineWidth = 14 * (1 - u) + 2;
          c.beginPath();
          c.arc(p.x, p.y, 40 + 820 * (1 - Math.pow(1 - u, 2)), 0, TAU);
          c.stroke();
          break;
        case "missile":
          this.drawMissile(c, p);
          break;
      }
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
  }

  /** 画面の下の隅から滑り込み、弾けるたびに反動で下がるクラッカー本体。 */
  private drawPopper(c: CanvasRenderingContext2D, p: Popper, H: number): void {
    const t = p.life;
    const env = Math.max(0, Math.min(1, t / 0.25, (p.max - t) / 0.3));
    let recoil = 0;
    for (const at of p.pops) {
      if (t > at) recoil += 24 * Math.exp(-(t - at) * 9);
    }
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 1;
    c.save();
    c.translate(p.left ? 95 : W - 95, H - 130);
    c.scale(p.left ? 1 : -1, 1);
    c.rotate((-55 * Math.PI) / 180);
    c.translate(-(240 * (1 - env) * (1 - env) + recoil), 0);
    c.beginPath();
    c.moveTo(-78, 0);
    c.lineTo(60, -42);
    c.lineTo(60, 42);
    c.closePath();
    c.fillStyle = "#ffd23f";
    c.fill();
    c.save();
    c.clip();
    c.fillStyle = "#ff4d5e";
    for (let i = 0; i < 4; i++) {
      const x = -62 + i * 36;
      c.beginPath();
      c.moveTo(x, -50);
      c.lineTo(x + 14, -50);
      c.lineTo(x + 2, 50);
      c.lineTo(x - 12, 50);
      c.fill();
    }
    c.restore();
    c.beginPath();
    c.ellipse(60, 0, 13, 42, 0, 0, TAU);
    c.fillStyle = "#4a2f12";
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = "#fff3d6";
    c.stroke();
    c.restore();
  }

  /** 画面を少し暗くし、ミラーボールと光の筋、流れる光の粒を描く。 */
  private drawParty(c: CanvasRenderingContext2D, p: Party, H: number): void {
    const t = p.life;
    const env = Math.max(0, Math.min(1, t / 0.5, (p.max - t) / 0.7));
    const cx = W / 2;
    const by = -70 + 150 * (1 - Math.pow(1 - env, 3));
    const reach = Math.hypot(W / 2, H) + 100;
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 0.5 * env;
    c.fillStyle = "#07051a";
    c.fillRect(-40, -40, W + 80, H + 80);
    c.globalCompositeOperation = "lighter";
    for (const b of p.beams) {
      const angle = b.a + Math.sin(t * b.w + b.ph) * 0.45;
      const half = 0.07;
      const gradient = c.createLinearGradient(
        cx,
        by,
        cx + Math.sin(angle) * reach,
        by + Math.cos(angle) * reach,
      );
      gradient.addColorStop(0, b.c);
      gradient.addColorStop(1, "rgba(0,0,0,0)");
      c.globalAlpha = 0.5 * env;
      c.fillStyle = gradient;
      c.beginPath();
      c.moveTo(cx, by);
      c.lineTo(
        cx + Math.sin(angle - half) * reach,
        by + Math.cos(angle - half) * reach,
      );
      c.lineTo(
        cx + Math.sin(angle + half) * reach,
        by + Math.cos(angle + half) * reach,
      );
      c.fill();
    }
    for (const d of p.dots) {
      const x = ((((d.x + t * d.v) % 1400) + 1400) % 1400) - 60;
      const y = d.y + Math.sin(t * 1.3 + d.ph) * 18;
      c.globalAlpha = env * d.a * (0.6 + 0.4 * Math.sin(t * 6 + d.ph));
      c.fillStyle = d.c;
      c.beginPath();
      c.ellipse(x, y, d.r * 1.6, d.r, 0, 0, TAU);
      c.fill();
    }
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 1;
    c.strokeStyle = "#8a93a8";
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(cx, -10);
    c.lineTo(cx, by - 44);
    c.stroke();
    const ball = c.createRadialGradient(cx - 15, by - 16, 4, cx, by, 44);
    ball.addColorStop(0, "#ffffff");
    ball.addColorStop(1, "#7f89a3");
    c.fillStyle = ball;
    c.beginPath();
    c.arc(cx, by, 44, 0, TAU);
    c.fill();
    c.strokeStyle = "rgba(20,24,40,0.45)";
    c.lineWidth = 1.5;
    for (let i = -2; i <= 2; i++) {
      const half = Math.sqrt(44 * 44 - i * i * 225);
      c.beginPath();
      c.moveTo(cx - half, by + i * 15);
      c.lineTo(cx + half, by + i * 15);
      c.stroke();
    }
    // 縦の継ぎ目の幅を変えて、回っているように見せる。
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.ellipse(cx, by, 44 * Math.abs(Math.sin(t * 0.8 + i * 1.05)), 44, 0, 0, TAU);
      c.stroke();
    }
  }

  private drawMissile(c: CanvasRenderingContext2D, p: Missile): void {
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 1;
    c.save();
    c.translate(p.x, p.y);
    c.rotate(Math.atan2(p.ty - p.y0, p.tx - p.x0));
    c.scale(1.7, 1.7);
    c.fillStyle = "#ffd23f";
    c.beginPath();
    c.moveTo(-46, -7);
    c.lineTo(-76 - rand(0, 34), 0);
    c.lineTo(-46, 7);
    c.fill();
    c.fillStyle = "#ff4d5e";
    c.beginPath();
    c.moveTo(-30, -9);
    c.lineTo(-58, -24);
    c.lineTo(-46, -9);
    c.fill();
    c.beginPath();
    c.moveTo(-30, 9);
    c.lineTo(-58, 24);
    c.lineTo(-46, 9);
    c.fill();
    c.fillStyle = "#d7dbe3";
    c.fillRect(-46, -9, 68, 18);
    c.fillStyle = "#2a2f3d";
    c.fillRect(-4, -9, 7, 18);
    c.fillStyle = "#ff4d5e";
    c.beginPath();
    c.moveTo(22, -9);
    c.quadraticCurveTo(46, -7, 54, 0);
    c.quadraticCurveTo(46, 7, 22, 9);
    c.fill();
    c.restore();
  }
}
