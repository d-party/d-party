import { Reveal } from "@/components/motion/Reveal";
import { Card, type CardColor } from "@/components/ui/Card";

import { HeartIcon, SyncIcon } from "./icons";
import { Loop } from "./Loop";
import styles from "./Features.module.css";

const ICON_STROKE = 1.9;

function ShieldIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3 5 6v5.2c0 4.4 3 8.1 7 9.8 4-1.7 7-5.4 7-9.8V6l-7-3Z" />
      <rect x="9.2" y="10.6" width="5.6" height="4.6" rx="1" />
      <path d="M10.4 10.6V9.4a1.6 1.6 0 0 1 3.2 0v1.2" />
    </svg>
  );
}

function TagIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1 1 0 0 1 0 1.4l-7.3 7.3a1 1 0 0 1-1.4 0Z" />
      <circle cx="8" cy="8" r="1.4" />
    </svg>
  );
}

function UpdateIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1L20.5 8.5" />
      <path d="M20.5 3.5v5h-5" />
      <path d="M12 8v4.5l3 2" />
    </svg>
  );
}

function OpenIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 4h6v6" />
      <path d="M20 4l-8.5 8.5" />
      <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
    </svg>
  );
}

const FEATURES: {
  title: string;
  color: CardColor;
  icon: React.ReactNode;
  text: React.ReactNode;
}[] = [
  {
    title: "再生を自動シンク",
    color: "red",
    icon: <SyncIcon strokeWidth={ICON_STROKE} />,
    text: "ルーム参加者の再生・一時停止・シークを自動で同期。「せーの」の掛け声はもう必要ありません。",
  },
  {
    title: "リアクション",
    color: "fw",
    icon: <HeartIcon strokeWidth={ICON_STROKE} />,
    text: "視聴しながらリアクションを送り合って、離れていても同じ部屋にいるみたいに盛り上がれます。",
  },
  {
    title: "セキュリティ",
    color: "mono",
    icon: <ShieldIcon />,
    text: "ユーザーの個人情報を一切送信、保存しない設計です。",
  },
  {
    title: "完全無料・広告なし",
    color: "mono",
    icon: <TagIcon />,
    text: (
      <>
        料金も広告も一切なし。<span className="nw">dアニメストア</span>・
        <span className="nw">DMM TV</span>{" "}
        を利用していれば、追加コストゼロで使えます。
      </>
    ),
  },
  {
    title: "自動アップデート",
    color: "mono",
    icon: <UpdateIcon />,
    text: "インストールはすぐ完了し、再起動も不要。アップデートも自動なので常に最新の状態です。",
  },
  {
    title: "便利機能つき",
    color: "mono",
    icon: <OpenIcon />,
    text: (
      <>
        「別タブで動画を開く」など、<span className="nw">dアニメストア</span>
        をちょっと快適に使える機能も入っています。
      </>
    ),
  },
];

/** 機能（6 枚のカード。角に色の光。後ろにすみれの光がゆっくり漂う）。 */
export function Features(): React.JSX.Element {
  return (
    <section
      id="features"
      className={`sec ${styles.feat}`}
      aria-labelledby="features-title"
    >
      <Loop className={styles.glow} />
      <div className="wrap">
        <Reveal className="sec-head">
          <p className="kicker">機能</p>
          <h2 id="features-title" className="sec-title">
            <span className="nw">dアニメストア</span>・
            <span className="nw">DMM TV</span> を同時視聴で、もっと楽しく
          </h2>
        </Reveal>
        <ul className={`grid-3 ${styles.grid}`}>
          {FEATURES.map(({ title, color, icon, text }, i) => (
            <Reveal as="li" key={title} delay={i * 0.08}>
              <Card
                color={color}
                icon={icon}
                no={String(i + 1).padStart(2, "0")}
                title={title}
                className={styles.card}
              >
                {text}
              </Card>
            </Reveal>
          ))}
        </ul>
      </div>
    </section>
  );
}
