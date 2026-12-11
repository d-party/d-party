import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpen, Download, ShieldCheck } from "lucide-react";

import { cn } from "@d-party/ui";

import { ChapterReel } from "@/components/docs/ChapterReel";
import {
  DOC_CHAPTERS,
  type DocSlug,
  docPath,
} from "@/components/docs/chapters";
import { DocFigure, Ui } from "@/components/docs/DocsContent";
import styles from "@/components/docs/DocsIndex.module.css";
import { Reveal } from "@/components/motion/Reveal";
import { BgGlow } from "@/components/ui/BgGlow";
import { Callout } from "@/components/ui/Callout";
import { PageRule } from "@/components/ui/PageHead";
import { PHRASED_CLASS, phrases } from "@/components/ui/phrases";
import { Prose } from "@/components/ui/Prose";
import { TextLink } from "@/components/ui/TextLink";
import { pad2 } from "@/lib/format";
import {
  CHROME_WEBSTORE_URL,
  D_ANIME_STORE_URL,
  DMM_TV_URL,
  GOOGLE_CHROME_URL,
  MICROSOFT_EDGE_URL,
} from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  path: "/docs",
  title: "使い方（利用マニュアル）",
  description:
    "d-party の使い方。Chrome / Edge への拡張機能のインストールから、dアニメストア・DMM TV でのルームの作り方と招待、サイドバーの見方、再生の同期のしくみ、リアクション、設定、退室、よくあるトラブルまでをスクリーンショットつきで解説します。",
});

/** 「3 分でわかる流れ」の手順。`to` は詳しい説明のある章（`hash` はその中の節）。 */
const FLOW: {
  /** 文節に区切った題（語の途中で折らない）。 */
  title: readonly string[];
  text: React.ReactNode;
  to: DocSlug;
  hash?: string;
  go: string;
}[] = [
  {
    title: ["PC\u00a0の", "ブラウザと", "動画配信サービスを", "用意する"],
    text: (
      <>
        PC 版の <TextLink href={GOOGLE_CHROME_URL}>Google Chrome</TextLink> か{" "}
        <TextLink href={MICROSOFT_EDGE_URL}>Microsoft Edge</TextLink>{" "}
        を使います（スマートフォンでは使えません）。本家の{" "}
        <TextLink href={D_ANIME_STORE_URL}>dアニメストア</TextLink> か{" "}
        <TextLink href={DMM_TV_URL}>DMM TV</TextLink>{" "}
        を契約し、ログインしておきます。一緒に見る人も全員、同じサービスが必要です。
      </>
    ),
    to: "getting-started",
    hash: "requirements",
    go: "必要なもの",
  },
  {
    title: ["拡張機能を", "インストール"],
    text: "Chrome ウェブストアから d-party をインストールします。",
    to: "getting-started",
    go: "はじめる準備",
  },
  {
    title: ["ルームを", "作る"],
    text: (
      <>
        dアニメストア・DMM TV の作品ページで <Ui>パーティールームを作成</Ui>{" "}
        ボタンを押し、サイドバーの <Ui>ルームを作成</Ui> を押します。
      </>
    ),
    to: "create-room",
    go: "ルームを作る",
  },
  {
    title: ["リンクを", "送る"],
    text: "サイドバーに出る招待リンクを、LINE や Discord などで友だちに送ります。受け取った人はリンクを開くだけで参加できます。",
    to: "invite",
    go: "招待と参加",
  },
  {
    title: ["一緒に", "再生する"],
    text: "だれかが再生・一時停止・シークすると、全員のプレイヤーが同じように動きます（一方通行モードのルームではオーナーの操作だけ）。",
    to: "sync",
    go: "再生の同期",
  },
];

export default function DocsIndexPage(): React.JSX.Element {
  return (
    <>
      <BgGlow />
      <div className={cn("wrap page-head", styles.dh)}>
        <div>
          <p className="kicker enter" style={{ animationDelay: "0.1s" }}>
            d-party の使い方
          </p>
          <h1 className="page-title enter" style={{ animationDelay: "0.18s" }}>
            利用マニュアル
          </h1>
          <p className="page-lead enter" style={{ animationDelay: "0.28s" }}>
            d-party は、<span className="nw">dアニメストア</span>・
            <span className="nw">DMM TV</span>{" "}
            の動画を友だちと「同時に」見るための PC
            向けブラウザ拡張機能です。このマニュアルでは、インストールからルームの作成・招待、視聴中の画面の見方、困ったときの対処までを順に説明します。まずは下の「3
            分でわかる流れ」で全体をつかみ、詳しいことは各章をご覧ください。
          </p>
          <div className="btn-row enter" style={{ animationDelay: "0.38s" }}>
            <a
              className="btn btn-pri"
              href={CHROME_WEBSTORE_URL}
              target="_blank"
              rel="noreferrer noopener"
            >
              <Download aria-hidden="true" strokeWidth={2.2} />
              Chrome ウェブストアで入手
            </a>
            <Link
              className={cn("btn btn-sec", styles.book)}
              href={docPath("getting-started")}
            >
              <BookOpen aria-hidden="true" />
              はじめる準備から読む
            </Link>
          </div>
        </div>
        <div
          className={cn(styles.dhFig, "enter")}
          style={{ animationDelay: "0.3s" }}
        >
          <DocFigure
            name="player-watching"
            alt="dアニメストアのプレイヤーの右側に d-party のサイドバーが表示され、参加者の操作履歴が並んでいる画面"
            caption="視聴中の画面。プレイヤーの右に d-party のサイドバー、下のコントロールバーにリアクションとエフェクトのボタンが加わります（画面はイメージです）。"
            sizes="(min-width: 1021px) 620px, (min-width: 760px) 720px, 100vw"
            hero
            preload
          />
        </div>
      </div>
      <div className="wrap">
        <PageRule />
      </div>

      <section id="flow" className="wrap sec" aria-labelledby="flow-title">
        <div className={styles.split}>
          <Reveal className={styles.splitHead}>
            <p className="kicker">{FLOW.length} ステップ</p>
            <h2 id="flow-title" className="sec-title">
              3 分でわかる流れ
            </h2>
          </Reveal>
          <ol className={styles.flowList}>
            {FLOW.map((step, i) => (
              <Reveal
                as="li"
                key={step.title.join("")}
                className={styles.flowStep}
              >
                <span className={styles.flowNode} aria-hidden="true">
                  {pad2(i + 1)}
                </span>
                <h3 className={cn(styles.flowTitle, PHRASED_CLASS)}>
                  {phrases(...step.title)}
                </h3>
                <p className={styles.flowText}>{step.text}</p>
                <Link
                  className={styles.flowGo}
                  href={
                    step.hash
                      ? `${docPath(step.to)}#${step.hash}`
                      : docPath(step.to)
                  }
                >
                  <ArrowRight aria-hidden="true" strokeWidth={2.2} />
                  <span>{step.go}</span>
                </Link>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      <section id="chapters" className="wrap sec" aria-labelledby="toc-title">
        <Reveal className="sec-head">
          <p className="kicker">全 {DOC_CHAPTERS.length} 章</p>
          <h2 id="toc-title" className="sec-title">
            目次
          </h2>
        </Reveal>
        <ChapterReel />
      </section>

      <section
        id="privacy"
        className="wrap sec"
        aria-labelledby="privacy-title"
      >
        <div className={styles.split}>
          <Reveal className={styles.splitHead}>
            <span className={styles.splitIco} aria-hidden="true">
              <ShieldCheck strokeWidth={1.9} />
            </span>
            <h2 id="privacy-title" className="sec-title">
              プライバシーについて
            </h2>
          </Reveal>
          <Reveal delay={0.08}>
            <Prose className="max-w-[720px]">
              <p>
                d-party
                はアカウント登録なしで使えます。ルームを作成・参加すると、ポップアップで設定した表示名とアイコン、見ている作品のタイトルと話の
                ID、再生状態（再生 /
                一時停止・再生位置・速度）、送ったリアクションが d-party
                のサーバーに送られ、ルームの参加者へ配信されます。表示名やルームの情報は、ルームを運営するためにサーバーに保存されます。
                dアニメストア・DMM TV
                のログイン情報や決済情報、動画そのものは送りません。そのほかの設定とポップアップの「実績」はブラウザ（Chrome
                の拡張機能用ストレージ）に保存され、d-party
                のサーバーには送られません。
              </p>
              <Callout kind="note" title="招待リンクを知っている人について">
                <p>
                  dアニメストアのルームの招待リンク（とタイマーの
                  URL）を知っている人は、拡張機能がなくてもタイマー画面から作品のタイトルと再生位置を見られます。SNS
                  などで公開するときは、知らない人が参加する可能性があることも覚えておいてください。
                </p>
              </Callout>
              <p>
                取得する情報・保存期間・権限の詳細は{" "}
                <TextLink href="/privacy">プライバシーポリシー</TextLink>{" "}
                をご覧ください。
              </p>
            </Prose>
          </Reveal>
        </div>
      </section>
    </>
  );
}
