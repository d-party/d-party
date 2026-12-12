import type { Metadata } from "next";
import { Check } from "lucide-react";

import { docPath } from "@/components/docs/chapters";
import { DocArticle, DocSection } from "@/components/docs/DocArticle";
import {
  DefinitionList,
  DocFigure,
  DocFigureRow,
  Ui,
  UiIcon,
} from "@/components/docs/DocsContent";
import { docMetadata } from "@/components/docs/metadata";
import { Callout } from "@/components/ui/Callout";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = docMetadata("settings");

export default function SettingsPage(): React.JSX.Element {
  return (
    <DocArticle
      slug="settings"
      lead="ブラウザのツールバーにある d-party のアイコンを押すと、設定のポップアップが開きます。ポップアップ右上の歯車のボタンを押すと、同じ設定を新しいタブの広い画面で開けます。変更はその場で保存され、多くの設定は開いている dアニメストア・DMM TV のページにもすぐに反映されます（表示名とアイコンは次にルームへ入ったときから）。"
    >
      <DocSection id="popup" title={["ポップアップの", "構成"]}>
        <p>
          ポップアップには 5
          つのタブ（設定・固定ルーム・リアクション・実績・情報）があります。固定ルームのタブは{" "}
          <TextLink href={docPath("fixed-room")}>固定ルーム</TextLink>{" "}
          の章で説明します。選んでいるタブだけ名前が表示され、ほかのタブはマウスを乗せると名前が出ます。いちばん下には拡張機能のバージョンが表示されます。右上の歯車のボタン（マウスを乗せると「設定を別タブで開く」と表示）を押すと、同じ設定を新しいタブで開けます（
          <TextLink href="#settings-tab">別タブで開く</TextLink>）。
        </p>
        <DefinitionList
          items={[
            {
              term: "設定（歯車）",
              description:
                "表示名・アイコン、サービスごとの有効化、同時視聴の設定、便利機能の設定。",
            },
            {
              term: "リアクション（笑顔）",
              description: "エクストラリアクションの追加と削除。",
            },
            {
              term: "実績（グラフ）",
              description: "これまでに作成・参加したルームの数などの記録。",
            },
            {
              term: "情報（i）",
              description: "公式サイトや Chrome ウェブストアなどへのリンク。",
            },
          ]}
        />
        <p>
          タブの上には、d-party
          の運営からの短いお知らせが表示されることがあります（メンテナンスの予定など）。お知らせはポップアップを開くたびに取得し、ないときは何も表示されません。「重要」のお知らせは三角の警告アイコンと「重要」の文字で始まり、そのほかのお知らせは小さな丸と灰色の文字で表示されます。一度に表示されるのは最新の
          1 件だけです。右端の <Ui>×</Ui>{" "}
          で閉じたお知らせは、ポップアップにもサイドバーにも二度と表示されず、ほかにもお知らせがあれば次のものが表示されます（
          <TextLink href={`${docPath("room")}#announcements`}>
            運営からのお知らせ
          </TextLink>
          ）。
        </p>
        <DocFigure
          name="popup-announcements"
          alt="ポップアップのタブの上に、三角の警告アイコンと「重要」の文字で始まるメンテナンスのお知らせが 1 行表示されている"
          caption="タブの上に表示される運営からのお知らせ"
          maxWidth={360}
        />
        <Callout kind="note" title="設定の保存先">
          <p>
            設定はブラウザ（Chrome の拡張機能用ストレージ）に保存され、d-party
            のサーバーには送られません。Chrome の同期をオンにしていると、同じ
            Google アカウントのほかの PC
            にも同期されることがあります。表示名とアイコンだけは、ルームを作成・参加したときに
            d-party
            のサーバーへ送られ、参加者に表示されます（サーバーにも保存されます）。
          </p>
        </Callout>
      </DocSection>

      <DocSection
        id="settings-tab"
        title={["別タブで", "開く", "（設定タブ）"]}
      >
        <p>
          ポップアップ右上の歯車のボタンを押すと、同じ設定が新しいタブで開きます（すでに開いていれば、そのタブに切り替わります）。
          <Ui>設定</Ui>・<Ui>リアクション</Ui>・<Ui>実績</Ui>・<Ui>情報</Ui>{" "}
          が上から順に 1
          つのページに並び、ポップアップのように枠を開け閉めしなくても、下へスクロールしてすべての設定を見られます。エクストラリアクションの一覧も広く表示されます。
        </p>
        <p>
          左のメニュー（ウィンドウが狭いときは上）を押すと、その項目まで移動します。スクロールすると、表示している項目に合わせてメニューの選択も切り替わります。
        </p>
        <p>
          ポップアップと設定タブは同じ設定を読み書きするので、どちらで変えても結果は同じです。ツールバーの
          d-party のアイコンを右クリックして <Ui>オプション</Ui>{" "}
          を選んでも開けます。
        </p>
        <DocFigure
          name="options-settings"
          alt="新しいタブで開いた設定。左に 設定・固定ルーム・リアクション・実績・情報 のメニューが並んで 設定 が選ばれ、右にユーザー設定、d-party の有効化、同時視聴設定（リアクションの表示方法の 3 つの選択肢を含む）、ユーティリティ設定が開いた状態で上から順に並んでいる"
          caption="別タブで開いた設定（設定タブ）"
        />
      </DocSection>

      <DocSection
        id="user"
        title={["ユーザー設定", "（表示名と", "アイコン）"]}
      >
        <p>
          ルームで表示される名前（15
          文字以下）とアイコンです。鉛筆のボタンで編集し、名前は{" "}
          <UiIcon icon={Check} label="チェックのボタン" />{" "}
          で確定、アイコンは選んだ時点で保存されます。何も設定しないと表示名は「ユーザー」になります。変更はルームを作成・参加したときに使われるので、入室中に変えた場合は次のルームから反映されます。
        </p>
        <DocFigureRow>
          <DocFigure
            name="popup-settings"
            alt="設定タブ。ユーザー設定、d-party の有効化、同時視聴設定、ユーティリティ設定の 4 つの枠"
            caption="設定タブ"
            maxWidth={360}
          />
          <DocFigure
            name="popup-profile-edit"
            alt="ユーザー設定の編集画面。表示名の入力欄とアイコンの一覧"
            caption="表示名とアイコンの編集"
            maxWidth={360}
          />
        </DocFigureRow>
      </DocSection>

      <DocSection
        id="enable"
        title={[
          <span key="d-party" className="nw">
            d-party の
          </span>,
          "有効化",
        ]}
      >
        <p>
          <Ui>d-party の有効化</Ui> を押すと開きます。サービスごとに d-party
          を使うかを選べます。どちらも既定はオンです。片方のサービスだけで使うときは、もう片方をオフにしておくと、そのサービスのページには何も足されません。
        </p>
        <DocFigure
          name="popup-enable-settings"
          alt="d-party の有効化を開いたポップアップ。DMM TV で有効にする、dアニメストアで有効にする の 2 つのスイッチと、反映についての注意書き"
          caption="d-party の有効化"
          maxWidth={360}
        />
        <DefinitionList
          items={[
            {
              term: "DMM TV で有効にする",
              description:
                "オフにすると、DMM TV の作品ページの「パーティールームを作成」、再生ページのサイドバー・リアクションとエフェクトのボタンが出なくなります。",
            },
            {
              term: "dアニメストアで有効にする",
              description:
                "オフにすると、dアニメストアの一覧のボタン、詳細画面の「別タブで視聴する」、プレイヤーのサイドバー・リアクションとエフェクトのボタン・ピクチャーインピクチャーのボタンが出なくなります。「動画は全て別タブで開く」も働きません。",
            },
          ]}
        />
        <p>
          オフにしたサービスのルームの招待リンクを開くと、プレイヤーへは移らずに「d-party
          の設定で … での利用は無効になっています」と案内されます（
          <TextLink href={`${docPath("troubleshooting")}#disabled`}>
            無効になっていると出る
          </TextLink>
          ）。作品ページや一覧のボタンには切り替えるとすぐに反映されますが、開いているプレイヤーには再読み込みすると反映されます。
        </p>
      </DocSection>

      <DocSection id="sync-settings" title="同時視聴設定">
        <p>
          <Ui>同時視聴設定</Ui>{" "}
          を押すと開きます（設定タブでははじめから開いています）。ルームの中での表示に関する設定です。
        </p>
        <DocFigure
          name="popup-sync-settings"
          alt="同時視聴設定を開いたポップアップ。リアクションを表示、リアクションボタンを表示、自分の操作を通知のスイッチと、リアクションの表示方法の 3 つの選択肢"
          caption="同時視聴設定（リアクションの表示方法を開いた状態）"
          maxWidth={360}
        />
        <DefinitionList
          items={[
            {
              term: "リアクションを表示",
              description:
                "ほかの人から届いたリアクションを表示します。既定はオン。",
            },
            {
              term: "エフェクトを表示",
              description:
                "ほかの人から届いたエフェクト（花火など、画面全体の演出）を表示します。既定はオン。",
            },
            {
              term: "リアクションボタンを表示",
              description:
                "コントロールバーにリアクションとエフェクトのボタンを出します。既定はオン。",
            },
            {
              term: "自分の操作を通知",
              description:
                "自分が再生・停止・スキップなどをしたときにも、自分の画面に通知を出して履歴に残します。既定はオン。",
            },
            {
              term: "リアクションの表示方法",
              description: (
                <>
                  通常表示（既定）・バッジ表示・左寄り表示から選びます（
                  <TextLink href={`${docPath("reactions")}#display`}>
                    表示方法を選ぶ
                  </TextLink>
                  ）。
                </>
              ),
            },
          ]}
        />
      </DocSection>

      <DocSection id="utility" title={["ユーティリティ", "設定"]}>
        <p>
          ルームに関係なく、dアニメストアを少し便利にする設定です。DMM TV
          には効きません。
        </p>
        <DocFigure
          name="popup-utility-settings"
          alt="ユーティリティ設定を開いたポップアップ。動画は全て別タブで開く、ピクチャーインピクチャーを有効 の 2 つのスイッチ"
          caption="ユーティリティ設定"
          maxWidth={360}
        />
        <DefinitionList
          items={[
            {
              term: "動画は全て別タブで開く",
              description: (
                <>
                  既定はオン。作品ページの詳細画面の「視聴する」や、一覧の再生リンク・「続きから視聴する」を押したとき、プレイヤーを新しいタブで開きます。オフにすると
                  dアニメストア本来の動きに戻り、詳細画面の「視聴する」ボタンの右端に、別タブで開くための小さなアイコン（マウスを乗せると「別タブで視聴する」と表示）が出ます。
                </>
              ),
            },
            {
              term: "ピクチャーインピクチャーを有効",
              description:
                "既定はオン。プレイヤーの全画面ボタンの左にピクチャーインピクチャーのボタンを出します。押すと動画が小さなウィンドウに切り出され、ほかの作業をしながら見られます。もう一度押すと戻ります。",
            },
          ]}
        />
      </DocSection>

      <DocSection id="reaction-tab" title={["リアクション", "タブ"]}>
        <p>
          エクストラリアクションを追加・削除します。使い方は{" "}
          <TextLink href={`${docPath("reactions")}#extra`}>
            リアクションを追加する
          </TextLink>{" "}
          を見てください。
        </p>
      </DocSection>

      <DocSection id="stats" title="実績タブ">
        <p>
          自分がこれまでに d-party
          をどれくらい使ったかの記録です。記録は設定と同じくブラウザ（Chrome
          の拡張機能用ストレージ）に保存され、d-party
          のサーバーには送られません。
        </p>
        <DocFigure
          name="popup-stats"
          alt="実績タブ。作成したルーム 8、参加したルーム 15、送ったリアクション 144、接続時間 26時間、リアクション内訳の棒グラフ"
          caption="実績タブ"
          maxWidth={360}
        />
        <DefinitionList
          items={[
            { term: "作成したルーム", description: "ルームを作成した回数。" },
            {
              term: "参加したルーム",
              description: "招待リンクからルームに参加した回数。",
            },
            {
              term: "送ったリアクション",
              description:
                "標準の 5 つのリアクションを送った回数と、その内訳。エクストラリアクションと、リアクション禁止のルームや接続が切れている間に押したものは数えません。",
            },
            {
              term: "送ったエフェクト",
              description:
                "エフェクトを送った回数と、その内訳。ポップアップには出さず、設定タブ（別タブで開く設定）の実績にだけ表示します。対応版への更新後から数え始めます。リアクション禁止のルームや接続が切れている間に押したものは数えません。",
            },
            {
              term: "接続時間",
              description:
                "ルームに接続していた時間の合計（1 時間以上は時間単位で表示）。",
            },
          ]}
        />
        <p>
          左下に計測を始めた日（「2026/4/3 から計測」など）が表示されます。
          <Ui>リセット</Ui> → <Ui>リセットする</Ui> で記録を 0 に戻せます。
        </p>
      </DocSection>

      <DocSection id="info" title="情報タブ">
        <p>
          d-party のホームページ、この利用マニュアル（<Ui>使い方</Ui>
          ）、dアニメストアと DMM TV のトップ、Chrome
          ウェブストア（レビューの投稿もここから）、開発を支援する GitHub
          Sponsors へのリンクがあります。
        </p>
        <DocFigure
          name="popup-info"
          alt="情報タブ。ホームページ、使い方、dアニメストア、DMM TV、Chrome ウェブストア、寄付（GitHub Sponsors）へのリンク"
          caption="情報タブ"
          maxWidth={360}
        />
      </DocSection>
    </DocArticle>
  );
}
