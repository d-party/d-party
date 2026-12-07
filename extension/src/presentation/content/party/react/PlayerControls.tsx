import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { FaSyncAlt } from "react-icons/fa";

import { ReactionIcon } from "@/components/reactionIcons";
import type { ReadableStore } from "@/components/storageStore";
import {
  EFFECTS,
  EFFECT_COOLDOWN_MS,
  EFFECT_MENU_ICON,
  type EffectType,
} from "@/domain/effects";
import { findExtraReaction } from "@/domain/extraReactions";
import { DEFAULT_REACTIONS, type ReactionType } from "@/domain/reactions";
import type { Settings } from "@/domain/settings";

const HOST_ID = "d-party-player-controls";

/** マウントされたら最前面のレイヤーへ出す。描画のたびに呼ばれるので、出ていれば何もしない。 */
function showAsPopover(element: HTMLElement | null): void {
  if (element && !element.matches(":popover-open")) element.showPopover();
}

/** 一覧を開いている間、操作 UI が消えていないかを確かめる間隔。 */
const CONTROLS_WATCH_MS = 200;

/**
 * 利用者に見えているか。サイトによって消し方が違う（`display: none` · `visibility: hidden` ·
 * `opacity: 0` · 画面の外へずらす）ので、どれでも見えていない扱いにする。
 */
function isShown(element: HTMLElement): boolean {
  if (
    !element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    })
  ) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

/** 要素の中心に当たるのが、その要素（か中身）か。切り取られたり覆われたりしていると当たらない。 */
function isOnTop(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const hit = document.elementFromPoint(
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
  );
  return hit !== null && element.contains(hit);
}

/** 待ち時間の経過を測る時計。クリックの処理の中でだけ読む。 */
const clock = (): number => performance.now();

export interface PlayerControlsHandlers {
  onSync: () => void;
  onReaction: (id: string) => void;
  /** 送らなかった（入室していない）ときは `false`。次を送れるまでの待ち時間を始めない。 */
  onEffect: (effect: EffectType) => boolean;
}

interface PlayerControlsProps {
  /** 設定（リアクションのボタンの表示・エクストラリアクション）の変更に追従する。 */
  settings: ReadableStore<Settings>;
  handlers: PlayerControlsHandlers;
}

/** player.css の hover 配色が参照するクラス。 */
const DEFAULT_BUTTON_CLASS: Record<ReactionType, string> = {
  thumbs_up: "thumbs_button",
  fav: "fav_button",
  smile: "smile_button",
  cry: "cry_button",
  middle_finger: "middle_finger_button",
};
const EXTRA_BUTTON_CLASS = "reaction_button";

export function mountPlayerControls({
  anchor,
  ...props
}: PlayerControlsProps & { anchor: Element }): void {
  const parent = anchor.parentElement;
  if (!parent) return;
  if (document.getElementById(HOST_ID)) return;
  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.display = "contents";
  parent.insertBefore(host, anchor);
  createRoot(host).render(<PlayerControls {...props} />);
}

/** Sync, the default reactions, the user's extra reactions and the effect menu. */
function PlayerControls({
  settings,
  handlers,
}: PlayerControlsProps) {
  const { hideReactionIcon, extraReactions } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
  );

  const reactions = [
    ...DEFAULT_REACTIONS.map((r) => ({
      ...r,
      buttonClass: DEFAULT_BUTTON_CLASS[r.id],
    })),
    ...extraReactions
      .map(findExtraReaction)
      .filter((r) => r !== undefined)
      .map((r) => ({ ...r, buttonClass: EXTRA_BUTTON_CLASS })),
  ];

  return (
    <>
      <div
        className="sync_button controll_button"
        role="button"
        onClick={handlers.onSync}
      >
        <FaSyncAlt className="buttonArea_icon" />
      </div>
      {reactions.map((r) => (
        <div
          key={r.id}
          className={`${r.buttonClass} controll_button`}
          style={hideReactionIcon ? { display: "none" } : undefined}
          title={r.label}
          role="button"
          onClick={() => handlers.onReaction(r.id)}
        >
          <ReactionIcon
            iconKey={r.reactIcon}
            className="buttonArea_icon reaction_icon"
          />
        </div>
      ))}
      {!hideReactionIcon && <EffectMenu onEffect={handlers.onEffect} />}
    </>
  );
}

/**
 * エフェクトのボタン。押すと一覧が開き、選ぶと送る。送った後 `EFFECT_COOLDOWN_MS` は選べず、
 * その間はボタンのまわり（と一覧の見出し）に、減っていく輪を出す。
 *
 * 一覧は Popover API で最前面のレイヤー（top layer）に出し、画面を基準に置く。コントロールバーの
 * `overflow` で切られず、祖先の `transform` などで基準がずれることもない（ただの `position: fixed` だと、
 * DMM TV では祖先が基準になって左へずれる）。位置は開くときにボタンの位置から決める。
 * 最前面にあるので、操作 UI が消えても一緒には消えない。開いている間はボタンが見えているかを
 * 確かめ、見えなくなったら閉じる。
 */
function EffectMenu({
  onEffect,
}: {
  onEffect: PlayerControlsHandlers["onEffect"];
}) {
  const [menuPosition, setMenuPosition] = useState<{
    right: number;
    bottom: number;
    /** 開いた時点で、待ち時間がどこまで進んでいたか。一覧の輪をボタンの輪と揃える。 */
    cooldownElapsedMs: number;
  } | null>(null);
  const [cooling, setCooling] = useState(false);
  /** 待ち時間が始まった時刻（`performance.now()`）。 */
  const coolingSince = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const cooldownTimer = useRef<number | undefined>(undefined);
  const open = menuPosition !== null;

  useEffect(() => () => window.clearTimeout(cooldownTimer.current), []);

  useEffect(() => {
    if (!open) return;
    const close = (): void => setMenuPosition(null);
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    // ボタンが動くと一覧の位置がずれるので閉じる。
    window.addEventListener("resize", close);
    // プレイヤーの操作 UI は、操作しないでいると消える。一覧は最前面のレイヤーにあって一緒には
    // 消えないので、ボタンが見えなくなったら閉じる。
    // 開いた時点でボタンの位置に当たるのがボタン自身だったか。そうなら、当たらなくなったとき
    // （親の高さを 0 にして切り取る · 上に何かをかぶせる消し方）も、消えたものとして扱う。
    const wasOnTop = rootRef.current ? isOnTop(rootRef.current) : false;
    const watch = window.setInterval(() => {
      const root = rootRef.current;
      if (!root) return;
      if (!isShown(root) || (wasOnTop && !isOnTop(root))) close();
    }, CONTROLS_WATCH_MS);
    return () => {
      window.clearInterval(watch);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = (): void => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (open || !rect) {
      setMenuPosition(null);
      return;
    }
    setMenuPosition({
      // ボタンの右端より少し右まで広げる。画面の外には出さない。
      right: Math.max(8, window.innerWidth - rect.right - 44),
      bottom: window.innerHeight - rect.top + 8,
      cooldownElapsedMs: cooling ? clock() - coolingSince.current : 0,
    });
  };

  const send = (effect: EffectType): void => {
    if (cooling || !onEffect(effect)) return;
    setMenuPosition(null);
    coolingSince.current = clock();
    setCooling(true);
    window.clearTimeout(cooldownTimer.current);
    cooldownTimer.current = window.setTimeout(
      () => setCooling(false),
      EFFECT_COOLDOWN_MS,
    );
  };

  return (
    <div ref={rootRef} className="dparty-effect-anchor">
      <div
        className="effect_button controll_button"
        title="エフェクト"
        role="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <ReactionIcon
          iconKey={EFFECT_MENU_ICON}
          className="buttonArea_icon reaction_icon"
        />
        {cooling && <CooldownRing className="dparty-effect-ring" elapsedMs={0} />}
      </div>
      {menuPosition && (
        <div
          className="dparty-effect-menu"
          popover="manual"
          ref={showAsPopover}
          role="menu"
          aria-label="エフェクト"
          style={{ right: menuPosition.right, bottom: menuPosition.bottom }}
        >
          <div className="dparty-effect-menu-head">
            <span>エフェクト</span>
            {cooling && (
              <CooldownRing
                className="dparty-effect-ring-small"
                elapsedMs={menuPosition.cooldownElapsedMs}
              />
            )}
          </div>
          <div className="dparty-effect-grid">
            {EFFECTS.map((effect) => (
              <button
                key={effect.id}
                type="button"
                role="menuitem"
                className="dparty-effect-item"
                disabled={cooling}
                onClick={() => send(effect.id)}
              >
                <span
                  className="dparty-effect-item-icon"
                  style={{ color: effect.color }}
                >
                  <ReactionIcon iconKey={effect.reactIcon} />
                </span>
                <span>{effect.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 次を送れるようになるまでの残りを、減っていく輪で示す（文字では出さない）。
 * `elapsedMs` だけ進んだところから始める。
 */
function CooldownRing({
  className,
  elapsedMs,
}: {
  className: string;
  elapsedMs: number;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 36 36"
      role="img"
      aria-label="次のエフェクトを送れるまで待っています"
    >
      <circle className="dparty-effect-ring-track" cx="18" cy="18" r="16" />
      <circle
        className="dparty-effect-ring-fill"
        cx="18"
        cy="18"
        r="16"
        pathLength={100}
        style={{
          animationDuration: `${EFFECT_COOLDOWN_MS}ms`,
          animationDelay: `${-elapsedMs}ms`,
        }}
      />
    </svg>
  );
}
