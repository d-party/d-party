import type { Metadata } from "next";
import { CalendarDays, EyeOff, FileText } from "lucide-react";
import Link from "next/link";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { BgGlow } from "@/components/ui/BgGlow";
import { Prose } from "@/components/ui/Prose";
import {
  GITHUB_ISSUES_URL,
  GITHUB_ORG_URL,
  GITHUB_REPO_URL,
} from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";

import { Toc, type TocItem } from "./Toc";
import styles from "./privacy.module.css";

export const metadata: Metadata = pageMetadata({
  path: "/privacy",
  title: "プライバシーポリシー",
  description:
    "d-party のプライバシーポリシー。取得する情報、利用目的、第三者提供、保存期間、および問い合わせ先を定めます。",
});

const UPDATED_AT = "2026-12-04";

const SOURCE_URL = `${GITHUB_REPO_URL}/blob/main/extension/PRIVACY.md`;

/** 節の見出し（番号は並びの順）。本文の h2 と目次は、ここから作る。 */
const SECTION_TITLES = [
  "運営者",
  "取得する情報と利用目的",
  "情報の利用目的",
  "第三者提供",
  "外部サービスとの関係",
  "データの保存期間",
  "Cookie 等のトラッキング技術",
  "拡張機能の権限について",
  "利用者の権利",
  "セキュリティ",
  "未成年者の利用",
  "本ポリシーの変更",
  "お問い合わせ",
];

const sectionId = (n: number): string => `s${n}`;

const TOC: TocItem[] = SECTION_TITLES.map((title, i) => ({
  id: sectionId(i + 1),
  title,
}));

/**
 * プライバシーポリシー。本文は正本（`extension/PRIVACY.md`）と同じ文で、ここでは形だけを付ける。
 * 文を変えるときは正本と一緒に変え、`UPDATED_AT` を進める。読み物なので、動きは静かに。
 */
export default function PrivacyPage(): React.JSX.Element {
  return (
    <>
      <BgGlow />
      <div className={cn("wrap page-head", styles.head)}>
        <h1 className="page-title enter" style={{ animationDelay: "0.1s" }}>
          プライバシーポリシー
        </h1>
        <p
          className={cn(styles.date, "enter")}
          style={{ animationDelay: "0.18s" }}
        >
          <CalendarDays aria-hidden="true" strokeWidth={1.9} />
          <span>
            最終更新日: <time dateTime={UPDATED_AT}>{UPDATED_AT}</time>
          </span>
        </p>
        <p
          className={cn("page-lead enter", styles.lead)}
          style={{ animationDelay: "0.26s" }}
        >
          本ポリシーは Chrome 拡張機能 <strong>d-party</strong>、ウェブサイト{" "}
          <code>https://d-party.net</code>
          、およびバックエンドサービス（以下総称して「本サービス」）における利用者情報の取り扱いについて定めるものです。本サービスは、動画配信サービス「dアニメストア」（株式会社
          NTT ドコモが運営）と「DMM
          TV」上で利用者同士が動画を同時視聴（ウォッチパーティー）するための機能を提供する、有志による非営利のオープンソースプロジェクトです。dアニメストア・DMM
          TV の公式サービスではありません。
        </p>
        <div
          className="page-rule enter-fade"
          aria-hidden="true"
          style={{ animationDelay: "0.4s" }}
        >
          <i />
        </div>
      </div>

      <div className={cn("wrap", styles.layout)}>
        <Toc items={TOC} />

        <Prose as="article" className={styles.prose}>
          <Sec n={1}>
            <ul>
              <li>プロジェクト名: d-party</li>
              <li>
                運営: d-party
                開発チーム（個人有志によるオープンソースプロジェクト）
              </li>
              <li>
                ソースコード:{" "}
                <ExtLink href={GITHUB_ORG_URL}>github.com/d-party</ExtLink>
              </li>
              <li>連絡先: 上記 GitHub Organization の各リポジトリの Issue</li>
            </ul>
          </Sec>

          <Sec n={2}>
            <p>
              本サービスは、サービスの提供に必要最小限の情報のみを取得します。
            </p>

            <H3 no="2.1">本拡張機能がローカルに保存する情報</H3>
            <p>
              以下の情報は、利用者のブラウザ内（<code>chrome.storage.sync</code>
              ）にのみ保存され、本サービスのサーバには送信されません。Chrome
              の同期設定により、利用者自身の Google
              アカウントを通じて他端末と同期される場合があります。
            </p>
            <Table
              label="本拡張機能がローカルに保存する情報"
              className={styles.t3}
              headers={["項目", "内容", "目的"]}
              rows={[
                [
                  "表示名・表示アイコン",
                  "ルーム内で表示するニックネームとアイコンの種類",
                  "同時視聴ルームでの識別",
                ],
                [
                  "表示・動作の設定",
                  "リアクションの表示方法、追加したエクストラリアクション、通知・別タブ・ピクチャーインピクチャー等の設定",
                  "拡張機能の動作の切り替え",
                ],
                [
                  "個人の利用統計",
                  "作成・参加したルーム数、送信したリアクション数、接続時間の合計",
                  "ポップアップと設定タブでの表示（サーバには送信しません）",
                ],
              ]}
            />
            <p>
              このほか、初回インストール時に使い方ページを開いたかどうかのフラグを{" "}
              <code>chrome.storage.local</code> に保存します。
            </p>

            <H3 no="2.2">ルーム参加時にサーバへ送信される情報</H3>
            <p>
              利用者が同時視聴ルームを作成・参加した際に、WebSocket
              経由でバックエンドへ以下の情報が送信され、必要な期間サーバに保存されます。
            </p>
            <Table
              label="ルーム参加時にサーバへ送信される情報"
              className={styles.t3}
              headers={["項目", "内容", "保存形式"]}
              rows={[
                ["ルーム ID", "サーバが生成するランダム UUID", "平文"],
                [
                  "視聴中作品の part_id",
                  "動画配信サービスのエピソード識別子（dアニメストアの partId、DMM TV の season / content の ID）",
                  "平文",
                ],
                [
                  "ユーザー ID",
                  "サーバが生成するランダム UUID（アカウントではありません）",
                  "ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しません",
                ],
                [
                  "表示名",
                  "上記 2.1 の表示名",
                  "ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しません",
                ],
                [
                  "表示アイコン",
                  "上記 2.1 のアイコンの種類",
                  "ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しません",
                ],
                [
                  "作品タイトル",
                  "ルーム作成時に開いていたエピソードのタイトル（ページの表示から取得）",
                  "平文。ルームのリンクの OGP 画像・タイマー画面の表示に使用",
                ],
                [
                  "ホスト権限フラグ",
                  "ルーム作成者かどうか",
                  "ルームが続く間だけサーバのメモリ上に保持。データベースには保存しません",
                ],
                [
                  "ルームの詳細設定",
                  "一方通行モード・オーナー退室時の自動削除・リアクション禁止",
                  "平文",
                ],
                [
                  "参加の件数",
                  "ルームへの参加があった日と時間帯ごとの件数",
                  "件数だけを統計のために保存。誰がいつ参加したかは保存しません",
                ],
                [
                  "プレイヤー操作イベント",
                  "再生 / 一時停止 / シーク位置 / 再生速度 / 視聴中のエピソードタイトル",
                  "同期のため一時的に配信。永続化されません",
                ],
                [
                  "リアクション",
                  "5 種類のデフォルトリアクションとエクストラリアクション",
                  "デフォルトリアクションは、日別・種類別の件数だけを統計目的で保存（誰がいつ押したかは保存しません。ルームが続く間はサーバのメモリ上で数え、ルーム終了時に件数へ加算）。エクストラリアクションは配信のみで保存しません",
                ],
              ]}
            />
            <p>
              dアニメストアのルームの共有リンクを知っている人は、拡張機能が無くてもタイマー画面からそのルームの作品タイトルと再生状況（再生中かどうか・再生位置）を閲覧できます。
            </p>

            <div className={styles.not}>
              <p className={styles.notT}>
                <EyeOff aria-hidden="true" strokeWidth={1.9} />
                本サービスは以下の情報を取得しません。
              </p>
              <ul>
                <li>
                  氏名、メールアドレス、電話番号、住所等の個人を直接識別する情報
                </li>
                <li>
                  dアニメストア・DMM TV
                  のアカウント情報、ログイン認証情報、パスワード
                </li>
                <li>クレジットカード情報、決済情報</li>
                <li>
                  IP
                  アドレスの長期保存（リクエストログとして一時的に記録される場合があります）
                </li>
                <li>
                  利用者個人に紐づけた視聴履歴（part_id
                  はルーム情報として一時的に保持されますが、個人別の視聴履歴は作成しません）
                </li>
                <li>行動ターゲティング広告のためのトラッキング情報</li>
              </ul>
            </div>

            <H3 no="2.3">自動的に取得される情報</H3>
            <p>
              サーバ運用のため、Nginx
              のアクセスログ（アクセス日時・リクエスト先・ステータスコード等）を取得しますが、これは障害対応を目的とした記録であり、個人を特定する目的では利用しません。
            </p>
          </Sec>

          <Sec n={3}>
            <ol>
              <li>
                同時視聴機能の提供（プレイヤー状態の同期、リアクション配信）
              </li>
              <li>ルーム参加人数等の表示</li>
              <li>
                サービス全体の利用統計（公開ページ{" "}
                <Link href="/stats">統計</Link> で匿名集計値として表示）
              </li>
              <li>不正利用・障害対応のための調査</li>
              <li>サービス品質の改善</li>
            </ol>
          </Sec>

          <Sec n={4}>
            <p>
              取得した情報を、利用者の同意なく第三者に提供することはありません。ただし、法令に基づき開示が求められる場合、または人の生命・身体・財産の保護のために必要であり本人の同意取得が困難な場合を除きます。
            </p>
          </Sec>

          <Sec n={5}>
            <p>
              本サービスは以下の外部サービスと関連しますが、これらは本サービスの運営者とは{" "}
              <strong>別事業者</strong>{" "}
              であり、それぞれのプライバシーポリシーが適用されます。
            </p>
            <ul>
              <li>
                <strong>dアニメストア</strong>（株式会社 NTT ドコモ）:
                動画配信の本体。本サービスは
                dアニメストアの提供者ではありません。
              </li>
              <li>
                <strong>DMM TV</strong>: 動画配信の本体。本サービスは DMM TV
                の提供者ではありません。
              </li>
              <li>
                <strong>Google Chrome / Chrome Web Store</strong>（Google LLC）:
                本拡張機能の配布基盤。
              </li>
              <li>
                <strong>GitHub</strong>（GitHub, Inc.）:
                ソースコードのホスティング。
              </li>
              <li>
                <strong>Cloudflare</strong>（Cloudflare, Inc.）:
                本番環境では、ウェブサイトとバックエンドへの通信が Cloudflare
                を経由します。
              </li>
            </ul>
          </Sec>

          <Sec n={6}>
            <ul>
              <li>
                <strong>参加者の情報</strong>（ユーザー
                ID・表示名・表示アイコン・ホスト権限）:
                データベースには保存しません。ルームに参加している間だけサーバのメモリ上に保持し、退室またはルームの終了で削除します（異常終了などで残った場合も、最長
                72
                時間で消えます）。過去にデータベースへ保存していた参加者の情報は、すべて削除しました。
              </li>
              <li>
                <strong>ルーム</strong>（ルーム
                ID・part_id・作品タイトル・詳細設定）:
                ルームの終了で無効化（論理削除）されますが、現在のところデータベースからの物理削除は行っていません。
              </li>
              <li>
                <strong>リアクション</strong>:
                個々の記録は保存しません。日別・種類別の件数だけを保持します。
              </li>
              <li>
                <strong>公開統計</strong>:
                集計値（参加人数、リアクション数等）は匿名化された集計情報として保持される場合があります。
              </li>
            </ul>
          </Sec>

          <Sec n={7}>
            <p>
              本サービスのウェブサイトは、サービスの動作に必要な最小限のもの以外、広告・解析目的の
              Cookie を使用しません。Google Analytics
              等の第三者トラッキングは導入していません。
            </p>
          </Sec>

          <Sec n={8}>
            <p>本拡張機能は Manifest V3 に基づき、以下の権限を要求します。</p>
            <Table
              label="拡張機能の権限"
              className={styles.tPerm}
              headers={["権限", "用途"]}
              rows={[
                [
                  <code>storage</code>,
                  "上記 2.1 の設定情報をブラウザに保存するため",
                ],
                [
                  <code>scripting</code>,
                  "DMM TV の再生ページに同時視聴の本体（サイドバー・再生の同期）を読み込むためと、ルームの話の切り替えに合わせてページ自身の画面遷移（Next.js のルーター）を呼ぶため。対象は tv.dmm.com の再生ページだけです",
                ],
                [
                  <code>
                    host_permissions:{" "}
                    <span className="nw">anime.dmkt-sp.jp</span> /{" "}
                    <span className="nw">animestore.docomo.ne.jp</span>
                  </code>,
                  "dアニメストア上で同時視聴 UI を表示し、プレイヤーの状態を取得・制御するため",
                ],
                [
                  <code>
                    host_permissions: <span className="nw">tv.dmm.com</span>
                  </code>,
                  "DMM TV 上で同時視聴 UI を表示し、プレイヤーの状態を取得・制御するため",
                ],
                [
                  <code>
                    host_permissions: <span className="nw">d-party.net</span>
                  </code>,
                  "ロビーページでバージョン確認を行うため",
                ],
                [
                  <code>
                    host_permissions:{" "}
                    <span className="nw">d-party.u-not.app</span>
                  </code>,
                  "今後の移行先のドメイン。移行後のロビーページでバージョン確認を行うため",
                ],
              ]}
            />
            <p>
              これらの権限は、上記目的の範囲外（例: dアニメストア・DMM TV
              上での操作内容の収集・送信、他サイトの閲覧情報の取得等）には使用しません。
            </p>
          </Sec>

          <Sec n={9}>
            <ul>
              <li>
                <strong>削除</strong>:
                ルームから退室することで、参加者の情報（表示名など）はサーバから削除されます。ルーム自体が無人になれば、ルームも無効化されます（上記
                6 のとおり、ルームの物理削除はしていません）。
              </li>
              <li>
                <strong>設定の消去</strong>: Chrome
                の拡張機能管理画面から本拡張機能を削除することで、
                <code>chrome.storage</code> 上の設定情報が消去されます。
              </li>
              <li>
                <strong>問い合わせ</strong>: その他の照会・削除依頼は GitHub
                Issue にてご連絡ください。
              </li>
            </ul>
            <p>
              なお、本サービスは利用者を直接識別する情報を取得していないため、特定個人に紐づくデータの個別開示・訂正には対応できない場合があります。
            </p>
          </Sec>

          <Sec n={10}>
            <ul>
              <li>
                表示名はデータベースに保存しません（ルームに参加している間だけサーバのメモリ上に保持します）。
              </li>
              <li>
                本サービスへの通信は HTTPS / WSS
                により暗号化されます（本番環境）。
              </li>
              <li>
                ソースコードは MIT License
                の下でオープンソースとして公開されており、第三者による監査が可能です。
              </li>
            </ul>
          </Sec>

          <Sec n={11}>
            <p>
              dアニメストア・DMM TV
              の利用規約に従ってください。本サービス独自に未成年者から別途同意を取得することはありません。
            </p>
          </Sec>

          <Sec n={12}>
            <p>
              本ポリシーは、必要に応じて改定されることがあります。改定後の内容は
              GitHub リポジトリの{" "}
              <ExtLink href={SOURCE_URL}>PRIVACY.md</ExtLink>{" "}
              および本ページに掲載された時点で効力を生じます。重要な変更がある場合は、GitHub
              リリース等でお知らせします。
            </p>
          </Sec>

          <Sec n={13}>
            <ul>
              <li>
                GitHub:{" "}
                <ExtLink href={GITHUB_ORG_URL}>github.com/d-party</ExtLink>
              </li>
              <li>
                Issue:{" "}
                <ExtLink href={GITHUB_ISSUES_URL}>
                  github.com/d-party/d-party/issues
                </ExtLink>
              </li>
            </ul>
          </Sec>

          <Reveal className={styles.end}>
            <i aria-hidden="true" />
          </Reveal>
          <p className={styles.source}>
            <FileText aria-hidden="true" strokeWidth={1.9} />
            <span>
              本ポリシーの正本（マークダウン版）は{" "}
              <ExtLink href={SOURCE_URL}>GitHub の PRIVACY.md</ExtLink>{" "}
              で公開しています。
            </span>
          </p>
        </Prose>
      </div>
    </>
  );
}

function Sec({
  n,
  children,
}: {
  /** 節の番号（1 始まり）。 */
  n: number;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Reveal as="section" id={sectionId(n)} className={styles.sec}>
      <h2>
        <span className={styles.hNo}>{n}.</span> {SECTION_TITLES[n - 1]}
      </h2>
      {children}
    </Reveal>
  );
}

function H3({
  no,
  children,
}: {
  no: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <h3>
      <span className={styles.hNo}>{no}</span> {children}
    </h3>
  );
}

function ExtLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/**
 * 表。狭い画面では、1 行を縦に積む（`.table-stack`。2 列目からのセルに列名が付く）。
 * 枠はキーボードでも横に動かせるよう、名前付きの region にしてフォーカスを受ける。
 */
function Table({
  label,
  headers,
  rows,
  className,
}: {
  label: string;
  headers: string[];
  rows: React.ReactNode[][];
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className="table-wrap table-stack"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className={className}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} data-label={j > 0 ? headers[j] : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
