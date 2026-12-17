import type { Metadata } from "next";
import { Lock, Sofa } from "lucide-react";

import { docPath } from "@/components/docs/chapters";
import { DocArticle, DocSection } from "@/components/docs/DocArticle";
import {
  DefinitionList,
  DocFigure,
  DocFigureRow,
  Step,
  Steps,
  Ui,
} from "@/components/docs/DocsContent";
import { docMetadata } from "@/components/docs/metadata";
import { Callout } from "@/components/ui/Callout";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = docMetadata("fixed-room");

export default function FixedRoomPage(): React.JSX.Element {
  return (
    <DocArticle
      slug="fixed-room"
      lead="常設ルームは、いつも同じ URL で集まれるルームです。見る作品を差し替えても URL は変わらないので、毎週の上映会や決まったメンバーでの視聴に向いています。全員が抜けても、最後に見ていた話と位置を覚えています。"
    >
      <DocSection id="about" title={["ふつうの", "ルームとの", "違い"]}>
        <DefinitionList
          items={[
            {
              term: "ふつうのルーム",
              description:
                "作るたびに新しい招待リンクができます。全員が抜けるか、作成から 24 時間がたつと終わり、リンクは使えなくなります。",
            },
            {
              icon: <Sofa aria-hidden="true" />,
              term: "常設ルーム",
              description:
                "招待リンク（URL）はずっと同じです。作品を読み込むたびに、その URL で新しく集まれます。全員が抜けてもなくならず、次に URL を開いた人は続きから見られます。",
            },
          ]}
        />
        <p>
          常設ルームの中で同期のしかたやリアクション、ホスト権限、詳細設定はふつうのルームと同じです。
        </p>
      </DocSection>

      <DocSection id="create" title={["常設ルームを", "作る"]}>
        <p>
          常設ルームは、新しいタブで開く設定（
          <TextLink href={`${docPath("settings")}#settings-tab`}>
            設定タブ
          </TextLink>
          ）の <Ui>常設ルーム</Ui> で作ります。ツールバーの d-party
          のアイコンからポップアップを開き、
          <Ui>常設ルーム</Ui> タブの <Ui>設定タブで作成・管理</Ui>{" "}
          を押すと、設定タブのこの項目が開きます。名前を入れて <Ui>作成</Ui>{" "}
          を押します。アイコンは初めにランダムで選ばれていて、名前の左のアイコンを押すと一覧から選び直せます（ユーザーのアイコンと同じように、あとから変えられます）。動画のページのサイドバー（
          <Ui>常設ルームに読み込む</Ui> の画面）からも作れます。
        </p>
        <DocFigure
          name="options-fixed-rooms"
          alt="設定タブの常設ルーム。左のメニューで 常設ルーム が選ばれ、右に月のアイコンの「金曜アニメ会」と家のアイコンの「家族用」の 2 つの常設ルームが並ぶ。それぞれに URL のコピー、名前とアイコンの変更、読み込みをオーナーだけにするスイッチ、しおりを外す・履歴を消す・URL を再発行・削除のボタンがあり、その下に新しい常設ルームの名前の欄と 作成 のボタン、さらに下に入ったことのある常設ルームの一覧がある"
          caption="設定タブの「常設ルーム」。作った人がその常設ルームのオーナーです"
        />
        <p>
          作った人がその常設ルームの<strong>オーナー</strong>
          になります。1 人で 5 つまで作れます。名前は招待リンクのプレビュー（SNS
          などに貼ったときのカード）にも出ます。アイコンは、ロビーや読み込み先の一覧で常設ルームを見分ける目印になります。
        </p>
      </DocSection>

      <DocSection id="load" title={["作品を", "読み込む"]}>
        <Steps>
          <Step title="見たい話を、ルームを作るときと同じボタンから開く">
            <p>
              dアニメストアは各話の <Ui>パーティールームを作成</Ui>、DMM TV
              は作品ページ・再生ページの <Ui>パーティールームを作成</Ui> です（
              <TextLink href={docPath("create-room")}>ルームを作る</TextLink>
              ）。
            </p>
          </Step>
          <Step
            title={
              <>
                サイドバーの <Ui>常設ルームに読み込む</Ui> を押す
              </>
            }
          >
            <p>
              <Ui>ルームを作成</Ui> の下にあります。
            </p>
          </Step>
          <Step title="読み込む常設ルームを選んで、読み込む">
            <p>
              自分がオーナーの常設ルームと、入ったことのある常設ルームが、最後に使った順に並びます。それぞれに今の状態（視聴中の人数、前回の話、何も読み込まれていない）が出ます。
            </p>
          </Step>
        </Steps>
        <DocFigureRow>
          <DocFigure
            name="sidebar-fixed-create"
            alt="サイドバーのルーム作成画面。「ルームを作成」の下に「または」と「常設ルームに読み込む」のボタンがある"
            caption="「ルームを作成」の下の「常設ルームに読み込む」"
            maxWidth={320}
            sizes="320px"
          />
          <DocFigure
            name="sidebar-fixed-picker"
            alt="常設ルームに読み込む画面。それぞれのアイコンと一緒に、金曜アニメ会（オーナー・前回：星降る町の喫茶店 第2話）、深夜の映画部（2人が視聴中）、家族用（何も読み込まれていません）、サークルの上映会（オーナーだけが読み込めます・鍵のアイコン）が並び、下に「「金曜アニメ会」に読み込む」のボタン"
            caption="読み込み先を選ぶ画面"
            maxWidth={320}
            sizes="320px"
          />
        </DocFigureRow>
        <p>
          読み込むと、その話がその常設ルームの新しい集まりになり、読み込んだ人がホストになります。サイドバーの{" "}
          <Ui>シェア</Ui> タブに出るリンクは常設ルームの URL
          です（作品を替えても同じです）。
        </p>
        <Callout kind="warn" title="見ている人がいる常設ルームへ読み込むとき">
          <p>
            ほかの人が見ている最中に別の話を読み込むと、見ていた全員が新しい話へ移動します。読み込む前に、人数と見ている話を出して確かめます。移動する人には「『○○』さんが「〜」を常設ルームに読み込みました。移動します」と通知され、数秒後に新しい話の再生ページへ移ります（dアニメストアと
            DMM TV をまたいでも移ります）。
          </p>
        </Callout>
      </DocSection>

      <DocSection id="join" title={["常設ルームに", "参加する"]}>
        <p>常設ルームの URL を開くと、そのときの状態で画面が変わります。</p>
        <DefinitionList
          items={[
            {
              term: "だれかが見ている",
              description:
                "ふつうの招待リンクと同じように、拡張機能を確かめてから再生ページへ移り、そのまま参加します。",
            },
            {
              term: "だれもいない",
              description:
                "前回の続き（話と位置）と「続きから見る」が出ます。押すと、前回の位置で止まった状態から集まりが始まり、押した人がホストになります。あとから URL を開いた人は、その集まりに入ります。",
            },
            {
              term: "何も読み込まれていない",
              description:
                "読み込み方が出ます。このページを開いたまま待てば、だれかが読み込んだときに自動で再生ページへ移ります。",
            },
          ]}
        />
        <DocFigureRow>
          <DocFigure
            name="lobby-fixed-idle"
            alt="常設ルームのページ。月のアイコンと「金曜アニメ会」「いまは誰もいません」、前回の続きとして「星降る町の喫茶店 第2話 雨宿り」「12:34 から · dアニメストア」、「続きから見る」のボタン、下に視聴履歴の一覧"
            caption="だれもいないとき"
          />
          <DocFigure
            name="lobby-fixed-empty"
            alt="常設ルームのページ。家のアイコンと「家族用」「何も再生していません」、読み込み方の 3 つの手順と「dアニメストアで選ぶ」「DMM TV で選ぶ」のボタン"
            caption="何も読み込まれていないとき"
          />
        </DocFigureRow>
        <p>
          ページの下には、その常設ルームの視聴履歴が新しい順に出ます。話の題名を押すと、その話の再生ページが別のタブで開きます。一番下までスクロールすると、続きを読み込みます（常設ルームごとに新しい方から
          1000 件まで残ります）。だれが見たかは記録しません。
        </p>
      </DocSection>

      <DocSection id="end" title={["視聴を", "終わる"]}>
        <p>
          退室のしかたはふつうのルームと同じです（
          <TextLink href={docPath("leave")}>退室とルームの終了</TextLink>
          ）。全員が抜けると集まりは終わりますが、常設ルームは残り、最後に見ていた話と位置（の少し手前）を覚えています。ホストの{" "}
          <Ui>操作</Ui> タブにある <Ui>今回の視聴を終わる</Ui>{" "}
          を使ったときも同じです。
        </p>
      </DocSection>

      <DocSection id="list" title={["常設ルームの", "一覧"]}>
        <p>
          ポップアップの <Ui>常設ルーム</Ui>{" "}
          タブには、自分がオーナーの常設ルームと、入ったことのある常設ルームが並びます。それぞれに今の状態（視聴中の人数、前回の話、何も読み込まれていない）が出て、右のボタンで
          URL
          をコピーできます。ポップアップでは見るだけで、作る・変えるのは設定タブです。
        </p>
        <DocFigure
          name="popup-fixed-rooms"
          alt="ポップアップの常設ルームタブ。上に「設定タブで作成・管理」のボタン、その下にオーナーの常設ルーム（金曜アニメ会・家族用）と入ったことのある常設ルーム（深夜の映画部・サークルの上映会）が、それぞれの状態と URL のコピーのボタンと一緒に並ぶ"
          caption="ポップアップの「常設ルーム」タブ"
          maxWidth={360}
        />
        <p>
          入ったことのある常設ルームは、設定タブの <Ui>常設ルーム</Ui> で ×
          を押すと一覧から外せます。
        </p>
      </DocSection>

      <DocSection id="manage" title={["常設ルームの", "管理", "（オーナー）"]}>
        <p>
          設定タブの <Ui>常設ルーム</Ui> で、オーナーは次のことができます。
        </p>
        <DefinitionList
          items={[
            {
              term: "名前とアイコンを変える",
              description:
                "鉛筆のボタンから変えます。招待リンクのプレビューの名前も変わります。保存かキャンセルを押すまで、しおりを外す・履歴を消す・URL を再発行・削除は押せません。",
            },
            {
              icon: <Lock aria-hidden="true" />,
              term: "読み込みをオーナーだけにする",
              description:
                "オフ（はじめの状態）なら、URL を知っている人ならだれでも作品を読み込めます。オンにすると、読み込めるのはオーナーだけになります（参加はだれでもできます）。",
            },
            {
              term: "しおりを外す",
              description:
                "前回の続きを忘れて、何も読み込まれていない状態に戻します。履歴は残ります。",
            },
            {
              term: "履歴を消す",
              description: "視聴履歴を消します。しおりは残ります。",
            },
            {
              term: "URL を再発行",
              description:
                "新しい URL にします。前の URL は使えなくなり、見ている人がいれば退室になります（しおりは残るので、新しい URL から続きを見られます）。URL が広まりすぎたときに使います。",
            },
            {
              term: "削除",
              description:
                "常設ルームを履歴ごと消します。見ている人がいれば退室になります。",
            },
          ]}
        />
        <Callout kind="tip" title="オーナーの見分け方">
          <p>
            オーナーかどうかは、拡張機能が持つ鍵で見分けます（ログインはありません）。Chrome
            の同期を有効にしていれば、同じ Google
            アカウントの別のパソコンでもオーナーとして管理できます。拡張機能を削除すると鍵も消え、管理できなくなります（常設ルームは
            URL で使い続けられます）。
          </p>
        </Callout>
        <p>
          常設ルームで保存する情報は{" "}
          <TextLink href="/privacy">プライバシーポリシー</TextLink>{" "}
          の「常設ルームで保存する情報」に書いています。
        </p>
      </DocSection>
    </DocArticle>
  );
}
