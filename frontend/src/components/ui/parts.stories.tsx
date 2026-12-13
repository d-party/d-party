import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import {
  ArrowRight,
  BookOpen,
  Check,
  Download,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

import { Reveal } from "@/components/motion/Reveal";

import { BgGlow } from "./BgGlow";
import { Callout } from "./Callout";
import { Card } from "./Card";
import { PageHead } from "./PageHead";
import { Prose } from "./Prose";

/**
 * ページの共通の部品の見本（デザインの Shell.dc.html と同じ並び）。ページの頭 · 節の見出し · カード ·
 * ボタン · チップ · 注記 · 読み物の本文 · 表 · 背景の光。
 */
const meta: Meta = {
  title: "UI/Parts",
  parameters: {
    layout: "fullscreen",
    nextjs: { appDirectory: true },
  },
};

export default meta;

export const Shell: StoryObj = {
  render: () => (
    <div className="relative pb-24">
      <BgGlow />
      <PageHead
        kicker="共通の外枠"
        title="部品の見本"
        lead="全ページは、このヘッダー・フッター・色・書体・部品から作ります。下位ページの頭は、小見出し・見出し・リード文の 3 つと、再生バーの罫です。"
      />

      <section className="wrap sec" aria-labelledby="cards-title">
        <Reveal className="sec-head">
          <p className="kicker">カード</p>
          <h2 id="cards-title" className="sec-title">
            カードは 3 枚まで横に並べる
          </h2>
          <p className="sec-lead">
            色は意味で決めて、color で渡します。押せるカードは href
            を渡すと、浮いて矢印が進みます。
          </p>
        </Reveal>
        <ul className="grid-3 mt-11">
          <Reveal as="li">
            <Card
              color="red"
              icon={<RefreshCw aria-hidden />}
              no="01"
              title="再生を自動シンク"
            >
              ルーム参加者の再生・一時停止・シークを自動で同期。「せーの」の掛け声はもう必要ありません。
            </Card>
          </Reveal>
          <Reveal as="li" delay={0.08}>
            <Card
              color="mono"
              icon={<ShieldCheck aria-hidden />}
              no="02"
              title="セキュリティ"
            >
              ユーザーの個人情報を一切送信、保存しない設計です。
            </Card>
          </Reveal>
          <Reveal as="li" delay={0.16}>
            <Card
              color="missile"
              icon={<BookOpen aria-hidden />}
              no="03"
              title="はじめる準備"
              href="/docs/getting-started"
            >
              対応ブラウザ、<span className="nw">dアニメストア</span>・
              <span className="nw">DMM TV</span>{" "}
              の契約、拡張機能のインストール、表示名とアイコンの設定まで。
            </Card>
          </Reveal>
        </ul>
      </section>

      <section className="wrap sec" aria-labelledby="buttons-title">
        <Reveal className="sec-head">
          <p className="kicker">ボタン · チップ</p>
          <h2 id="buttons-title" className="sec-title">
            押せるものは 44px 以上
          </h2>
        </Reveal>
        <Reveal className="btn-row mt-10">
          <a className="btn btn-pri" href="#buttons-title">
            <Download aria-hidden />
            今すぐインストール
          </a>
          <a className="btn btn-sec" href="#buttons-title">
            使い方を見る
            <ArrowRight aria-hidden />
          </a>
          <a className="btn btn-sec btn-sm" href="#buttons-title">
            Q&amp;A を見る
          </a>
          <a className="more" href="#buttons-title">
            <span>詳しい使い方を見る</span>
            <ArrowRight aria-hidden />
          </a>
        </Reveal>
        <Reveal className="mt-8">
          <ul className="chips" aria-label="特長">
            <li className="chip">
              <Check aria-hidden strokeWidth={2.4} />
              完全無料
            </li>
            <li className="chip">
              <Check aria-hidden strokeWidth={2.4} />
              Microsoft Edge 対応
            </li>
            <li className="chip c-missile">
              <span className="chip-dot" />
              メモ
            </li>
            <li className="chip c-party">
              <span className="chip-dot" />
              ヒント
            </li>
            <li className="chip c-cracker">
              <span className="chip-dot" />
              注意
            </li>
          </ul>
        </Reveal>
      </section>

      <section className="wrap sec" aria-labelledby="prose-title">
        <Reveal className="sec-head">
          <p className="kicker">読み物</p>
          <h2 id="prose-title" className="sec-title">
            読み物の本文は Prose に入れる
          </h2>
        </Reveal>
        <Prose className="mt-12">
          <h2>2. 取得する情報と利用目的</h2>
          <p>
            本サービスは、サービスの提供に必要最小限の情報のみを取得します。
          </p>
          <h3>2.1 本拡張機能がローカルに保存する情報</h3>
          <p>
            以下の情報は、利用者のブラウザ内（<code>chrome.storage.sync</code>
            ）にのみ保存され、本サービスのサーバには送信されません。
          </p>
          <div
            className="table-wrap table-stack"
            role="region"
            aria-label="ローカルに保存する情報"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">項目</th>
                  <th scope="col">内容</th>
                  <th scope="col">目的</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>表示名・表示アイコン</td>
                  <td data-label="内容">
                    ルーム内で表示するニックネームとアイコンの種類
                  </td>
                  <td data-label="目的">同時視聴ルームでの識別</td>
                </tr>
              </tbody>
            </table>
          </div>
          <h3>3 分でわかる流れ</h3>
          <ol>
            <li>拡張機能をインストール</li>
            <li>ルームを作る</li>
          </ol>
          <ul>
            <li>
              ソースコード: <a href="#prose-title">github.com/d-party</a>
            </li>
          </ul>
          <Callout kind="note" title="同期されないもの">
            <p>
              音量や画質、全画面表示、ピクチャーインピクチャー、サイドバーの縮小は、それぞれの画面だけの設定です。
            </p>
          </Callout>
          <Callout kind="tip" title="ヒント">
            <p>
              <span className="ui">シェア</span>{" "}
              タブからリンクをコピーできます。
            </p>
          </Callout>
          <Callout kind="warn" title="注意">
            <p>注記は 3 種（メモ · ヒント · 注意）。</p>
          </Callout>
        </Prose>
      </section>
    </div>
  ),
};

/** Q&A のページの頭（再生バーの罫を付けない）。 */
export const PageHeadWithoutRule: StoryObj = {
  render: () => (
    <PageHead kicker="Q&A" title="Q&A" lead="よくある質問と回答" rule={false} />
  ),
};
