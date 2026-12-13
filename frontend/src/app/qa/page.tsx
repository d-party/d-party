import type { Metadata } from "next";
import Link from "next/link";

import { Contact } from "@/components/qa/Contact";
import { Faq, PrayIcon, type FaqEntry } from "@/components/qa/Faq";
import { BgGlow } from "@/components/ui/BgGlow";
import { PageHead } from "@/components/ui/PageHead";
import { TextLink } from "@/components/ui/TextLink";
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

/** 途中で折り返さない語（サービスの名前）。 */
function Nw({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="nw">{children}</span>;
}

const ENTRIES: FaqEntry[] = [
  {
    question: ["d-party は", "無料ですか？"],
    answer: (
      <p>
        はい、完全無料・広告なしで使えます。別途必要なのは、観るサービス（
        <Nw>dアニメストア</Nw>・<Nw>DMM TV</Nw>
        ）の利用料のみで、d-party に課金はありません。
      </p>
    ),
  },
  {
    question: ["どの", "動画配信", "サービスで", "使えますか？"],
    answer: (
      <p>
        <Nw>dアニメストア</Nw>と <Nw>DMM TV</Nw>{" "}
        で使えます。どちらも作品の再生ページで、再生の同期・リアクション・サイドバーが使えます。拡張機能なしで再生状況を見られるタイマー画面と、「別タブで動画を開く」やピクチャーインピクチャーのボタンなどの便利機能は、いまのところ{" "}
        <Nw>dアニメストア</Nw>だけです。
      </p>
    ),
  },
  {
    question: ["なぜ", "無料なの？"],
    answer:
      "レンタルサーバーを利用せず持て余した Raspberry Pi の余剰リソースで運営しています。そのため、サーバーの安定性には一定の不安定さが発生しています。",
  },
  {
    question: ["対応している", "ブラウザは？"],
    answer:
      "PC 版の Google Chrome および Microsoft Edge に対応しています（どちらも Chrome 拡張機能が動作します）。スマートフォン版や、その他のブラウザでは利用できません。",
  },
  {
    question: ["dアニメストア・", "DMM TV の", "契約は", "必要ですか？"],
    answer: (
      <p>
        必要です。動画は各自のブラウザで再生するので、参加者それぞれが観るサービスを利用できる必要があります。
        <Nw>dアニメストア</Nw>は本家本元の{" "}
        <TextLink href={D_ANIME_STORE_URL}>dアニメストア</TextLink>
        のアカウントが必要で、「dアニメストア for Prime Video」や「dアニメストア
        ニコニコ支店」では利用できません。
        <Nw>DMM TV</Nw> は <TextLink href={DMM_TV_URL}>DMM TV</TextLink>{" "}
        で、その作品を視聴できる状態にしておいてください。
      </p>
    ),
  },
  {
    question: ["スマートフォンで", "使えますか？"],
    answer:
      "使えません。d-party は Chrome 拡張機能のため、PC の Google Chrome でご利用ください。",
  },
  {
    question: ["何人で", "一緒に", "視聴できますか？"],
    answer:
      "10人までは検証しています。理論上はもっと大人数で一緒に視聴できますが、ちょっと拡張機能の実装がいまいちで、大人数だと同期ずれなどが報告されています。",
  },
  {
    question: ["再生は", "どのように", "同期されますか？"],
    answer:
      "ルーム参加者のプレイヤーの再生・一時停止・シーク（巻き戻し/早送り）が自動的に同期されます。「せーの」で合わせる必要はありません。",
  },
  {
    question: ["ルームの", "リンクは", "安全ですか？"],
    answer:
      "招待リンクは完全にランダムで生成されます。ルームから人がいなくなれば自動的に無効化され、第三者が勝手に参加することはありません。また、流出したとしても重要な情報は含まれていません。",
  },
  {
    question: ["ルームの", "リンクは SNS などで", "公開しても", "よいですか？"],
    answer: "大丈夫です！もちろん、知らない人が入ってくる可能性があります。",
  },
  {
    question: ["招待された", "人も", "インストールが", "必要ですか？"],
    answer: (
      <p>
        必要です。リンクを開くと自動的にプレイヤーが開くため、参加者も事前に
        d-party をインストールしておく必要があります。手順は{" "}
        <Link href="/docs/getting-started">
          利用マニュアルの「はじめる準備」
        </Link>{" "}
        をご覧ください。
      </p>
    ),
  },
  {
    question: ["アップデートは", "どうなりますか？"],
    answer:
      "インストールはすぐ完了し、再起動は不要です。拡張機能のアップデートはブラウザが自動的に実行するため、常に最新の状態で利用できます。新しい権限が必要なアップデートでは、Chrome で承認するまで拡張機能が止まります。",
  },
  {
    question: ["不具合の", "報告や", "要望は", "どこへ", "送ればいい？"],
    answer: (
      <p>
        <TextLink href={FEEDBACK_FORM_URL}>ご意見フォーム</TextLink> または{" "}
        <TextLink href={GITHUB_ISSUES_URL}>GitHub</TextLink>{" "}
        までお寄せください。
      </p>
    ),
  },
  {
    question: ["配信で", "使ってよい？"],
    answer: (
      <p>
        大歓迎です。ただし、大量のユーザーがアクセスする場合に同期ずれなどが発生するかもしれません。バグったら申し訳ない
        <PrayIcon />
      </p>
    ),
  },
  {
    question: ["どういう", "仕組みなの？"],
    answer:
      "動画のプレイヤーの状態を、d-party のサーバーに送信し、ほかのユーザーの画面に同期しています。動画の画面を直接送っているわけではないため、法律上の問題をクリアしています。",
  },
  {
    question: ["セキュリティは", "大丈夫？"],
    answer: (
      <>
        <p>
          基本的にユーザーの認証情報などにはアクセスしていません。また、表示名以上の個人にまつわる情報を保存しないようにしています。万が一攻撃者がサーバーに対してアクセスしたとしても、大した情報を取得できないように構築しています。
        </p>
        <p>
          全てのコードは{" "}
          <TextLink href={GITHUB_ORG_URL}>公開しています</TextLink>
          ので、どうしても気になればレビューしてみてください。
        </p>
      </>
    ),
  },
  {
    question: ["なんで", "チャット機能が", "ないの？"],
    answer: (
      <>
        <p>
          チャット機能を実装するためには、電気通信事業法に基づく届け出が必要なためです。また、保有する情報の機密性が格段に上がるため、昨今の情勢を鑑みて実装の予定はありません。
        </p>
        <p>
          申し訳ありませんがリアクション機能や外部のチャットサービスをご活用ください。
        </p>
      </>
    ),
  },
  {
    question: ["寄付を", "受け付けている？"],
    answer: (
      <p>
        はい、 <TextLink href={GITHUB_SPONSORS_URL}>GitHub Sponsors</TextLink>{" "}
        で受け付けています。いただいた支援はサーバーの運用費などに大切に使わせていただきます。
      </p>
    ),
  },
];

export default function QaPage(): React.JSX.Element {
  return (
    <>
      <BgGlow />
      {/* Q&A はシークバーのような飾りを付けないので、ページの頭の罫（再生バー）も出さない。 */}
      <PageHead
        kicker="よくある質問と回答"
        title="Q&A"
        rule={false}
        lead={
          <>
            詳しい操作方法やトラブルの対処は{" "}
            <Link
              href="/docs"
              className="font-bold whitespace-nowrap text-ink underline decoration-red/70 decoration-[1.5px] underline-offset-[5px] transition-colors hover:text-white hover:decoration-red"
            >
              利用マニュアル
            </Link>{" "}
            をご覧ください。
          </>
        }
      />

      <section aria-label="よくある質問と回答">
        <Faq entries={ENTRIES} />
      </section>

      <Contact />
    </>
  );
}
