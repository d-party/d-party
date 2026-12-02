import type { Metadata } from "next";
import Link from "next/link";

import { Faq, type FaqEntry } from "@/components/qa/Faq";
import {
  D_ANIME_STORE_URL,
  DMM_TV_URL,
  FEEDBACK_FORM_URL,
  GITHUB_ISSUES_URL,
  GITHUB_ORG_URL,
  GITHUB_SPONSORS_URL,
} from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  path: "/qa",
  title: "Q&A",
  description:
    "d-party のよくある質問と回答。料金、対応サービスとブラウザ、dアニメストア・DMM TV の契約、同時視聴できる人数、うまく同期しないときの対処法などをまとめています。",
});

const ENTRIES: FaqEntry[] = [
  {
    question: "d-party は無料ですか？",
    answer:
      "はい、完全無料・広告なしで使えます。別途必要なのは、観るサービス（dアニメストア・DMM TV）の利用料のみで、d-party に課金はありません。",
  },
  {
    question: "どの動画配信サービスで使えますか？",
    answer:
      "dアニメストアと DMM TV で使えます。どちらも作品の再生ページで、再生の同期・リアクション・サイドバーが使えます。拡張機能なしで再生状況を見られるタイマー画面と、「別タブで動画を開く」やピクチャーインピクチャーのボタンなどの便利機能は、いまのところ dアニメストアだけです。",
  },
  {
    question: "なぜ無料なの？",
    answer:
      "レンタルサーバーを利用せず持て余した Raspberry Pi の余剰リソースで運営しています。そのため、サーバーの安定性には一定の不安定さが発生しています。",
  },
  {
    question: "対応しているブラウザは？",
    answer:
      "PC 版の Google Chrome および Microsoft Edge に対応しています（どちらも Chrome 拡張機能が動作します）。スマートフォン版や、その他のブラウザでは利用できません。",
  },
  {
    question: "dアニメストア・DMM TV の契約は必要ですか？",
    answer: (
      <>
        必要です。動画は各自のブラウザで再生するので、参加者それぞれが観るサービスを利用できる必要があります。dアニメストアは本家本元の{" "}
        <a
          href={D_ANIME_STORE_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-4 hover:underline"
        >
          dアニメストア
        </a>
        のアカウントが必要で、「dアニメストア for Prime
        Video」や「dアニメストア ニコニコ支店」では利用できません。DMM TV は{" "}
        <a
          href={DMM_TV_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-4 hover:underline"
        >
          DMM TV
        </a>{" "}
        で、その作品を視聴できる状態にしておいてください。
      </>
    ),
  },
  {
    question: "スマートフォンで使えますか？",
    answer:
      "使えません。d-party は Chrome 拡張機能のため、PC の Google Chrome でご利用ください。",
  },
  {
    question: "何人で一緒に視聴できますか？",
    answer:
      "10人までは検証しています。理論上はもっと大人数で一緒に視聴できますが、ちょっと拡張機能の実装がいまいちで、大人数だと同期ずれなどが報告されています。",
  },
  {
    question: "再生はどのように同期されますか？",
    answer:
      "ルーム参加者のプレイヤーの再生・一時停止・シーク（巻き戻し/早送り）が自動的に同期されます。「せーの」で合わせる必要はありません。",
  },
  {
    question: "ルームのリンクは安全ですか？",
    answer:
      "招待リンクは完全にランダムで生成されます。ルームから人がいなくなれば自動的に無効化され、第三者が勝手に参加することはありません。また、流出したとしても重要な情報は含まれていません。",
  },
  {
    question: "ルームのリンクは SNS などで公開してもよいですか？",
    answer:
      "大丈夫です！もちろん、知らない人が入ってくる可能性があります。",
  },
  {
    question: "招待された人もインストールが必要ですか？",
    answer: (
      <>
        必要です。リンクを開くと自動的にプレイヤーが開くため、参加者も事前に d-party
        をインストールしておく必要があります。手順は{" "}
        <Link
          href="/docs/getting-started"
          className="text-primary underline-offset-4 hover:underline"
        >
          利用マニュアルの「はじめる準備」
        </Link>{" "}
        をご覧ください。
      </>
    ),
  },
  {
    question: "アップデートはどうなりますか？",
    answer:
      "インストールはすぐ完了し、再起動は不要です。拡張機能のアップデートはブラウザが自動的に実行するため、常に最新の状態で利用できます。新しい権限が必要なアップデートでは、Chrome で承認するまで拡張機能が止まります。",
  },
  {
    question: "不具合の報告や要望はどこへ送ればいい？",
    answer: (
      <>
        <a
          href={FEEDBACK_FORM_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-4 hover:underline"
        >
          ご意見フォーム
        </a>{" "}
        または{" "}
        <a
          href={GITHUB_ISSUES_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-4 hover:underline"
        >
          GitHub
        </a>{" "}
        までお寄せください。
      </>
    ),
  },
  {
    question: "配信で使ってよい？",
    answer:
      "大歓迎です。ただし、大量のユーザーがアクセスする場合に同期ずれなどが発生するかもしれません。バグったら申し訳ない🙏",
  },
  {
    question: "どういう仕組みなの？",
    answer:
      "動画のプレイヤーの状態を、d-party のサーバーに送信し、ほかのユーザーの画面に同期しています。動画の画面を直接送っているわけではないため、法律上の問題をクリアしています。",
  },
  {
    question: "セキュリティは大丈夫？",
    answer: (
      <>
        <p>
          基本的にユーザーの認証情報などにはアクセスしていません。また、表示名以上の個人にまつわる情報を保存しないようにしています。万が一攻撃者がサーバーに対してアクセスしたとしても、大した情報を取得できないように構築しています。
        </p>
        <p className="mt-3">
          全てのコードは{" "}
          <a
            href={GITHUB_ORG_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="text-primary underline-offset-4 hover:underline"
          >
            公開しています
          </a>
          ので、どうしても気になればレビューしてみてください。
        </p>
      </>
    ),
  },
  {
    question: "なんでチャット機能がないの？",
    answer: (
      <>
        <p>
          チャット機能を実装するためには、電気通信事業法に基づく届け出が必要なためです。また、保有する情報の機密性が格段に上がるため、昨今の情勢を鑑みて実装の予定はありません。
        </p>
        <p className="mt-3">
          申し訳ありませんがリアクション機能や外部のチャットサービスをご活用ください。
        </p>
      </>
    ),
  },
  {
    question: "寄付を受け付けている？",
    answer: (
      <>
        はい、{" "}
        <a
          href={GITHUB_SPONSORS_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-4 hover:underline"
        >
          GitHub Sponsors
        </a>{" "}
        で受け付けています。いただいた支援はサーバーの運用費などに大切に使わせていただきます。
      </>
    ),
  },
];

export default function QaPage(): React.JSX.Element {
  return (
    <section className="mx-auto max-w-3xl px-4 py-12">
      <header className="mb-10 text-center">
        <h1 className="text-3xl font-bold tracking-tight">Q&amp;A</h1>
        <p className="mt-3 text-muted-foreground">よくある質問と回答</p>
        <p className="mt-2 text-sm text-muted-foreground">
          詳しい操作方法やトラブルの対処は{" "}
          <Link
            href="/docs"
            className="text-primary underline-offset-4 hover:underline"
          >
            利用マニュアル
          </Link>{" "}
          をご覧ください。
        </p>
      </header>

      <Faq entries={ENTRIES} />
    </section>
  );
}
