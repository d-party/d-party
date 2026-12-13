import type { Metadata } from "next";
import { SmilePlus } from "lucide-react";
// 標準の 5 つは、拡張機能のリアクションのボタン（extension/src/components/reactionIcons.tsx）と同じ
// Font Awesome の絵にする（読む人が画面のボタンと見比べるため）。サイトのアイコンは lucide-react か
// インラインの SVG が原則で、react-icons はここと常設ルームのアイコン（`@d-party/ui/room-icons`）だけの例外
// （版の指定は拡張機能と揃える）。
import {
  FaFaceSadCry,
  FaFaceSmileBeam,
  FaHandMiddleFinger,
  FaHeart,
  FaThumbsUp,
} from "react-icons/fa6";

import { docPath } from "@/components/docs/chapters";
import { DocArticle, DocSection } from "@/components/docs/DocArticle";
import {
  DefinitionList,
  DocFigure,
  DocSubheading,
  Step,
  Steps,
  Ui,
} from "@/components/docs/DocsContent";
import { docMetadata } from "@/components/docs/metadata";
import { Callout } from "@/components/ui/Callout";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = docMetadata("reactions");

export default function ReactionsPage(): React.JSX.Element {
  return (
    <DocArticle
      slug="reactions"
      lead="d-party にはチャットがない代わりに、動画の上に絵文字のアニメーションを飛ばせるリアクションがあります。盛り上がる場面で気軽に送ってみましょう。"
    >
      <DocSection id="send" title={["リアクションを", "送る"]}>
        <p>
          ルームに入ると、コントロールバーの時間表示の右にリアクションのボタンが並びます。押すと自分の画面にすぐ表示され、同時にルームの全員の画面にも表示されます。
        </p>
        <DocFigure
          name="reaction-normal"
          preload
          alt="動画の上にいいね・拍手・笑顔・お気に入り（ハート）・すいせい（彗星）の絵文字が浮かび上がっている"
          caption="リアクションが表示されたところ（通常表示）"
        />
        <DefinitionList
          items={[
            {
              icon: <FaThumbsUp aria-hidden="true" />,
              term: "いいね",
              description: "標準のリアクションです。",
            },
            {
              icon: <FaHeart aria-hidden="true" />,
              term: "お気に入り",
              description: "標準のリアクションです。",
            },
            {
              icon: <FaFaceSmileBeam aria-hidden="true" />,
              term: "笑顔",
              description: "標準のリアクションです。",
            },
            {
              icon: <FaFaceSadCry aria-hidden="true" />,
              term: "涙",
              description: "標準のリアクションです。",
            },
            {
              icon: <FaHandMiddleFinger aria-hidden="true" />,
              term: "ブーイング",
              description: "標準のリアクションです。",
            },
            {
              icon: <SmilePlus aria-hidden="true" />,
              term: "追加したリアクション",
              description: (
                <>
                  ポップアップで追加したエクストラリアクションが、標準の 5
                  つの右に並びます（
                  <TextLink href="#extra">リアクションを追加する</TextLink>）。
                </>
              ),
            },
          ]}
        />
        <Callout kind="note" title="リアクションが送られないとき">
          <p>
            ルームの詳細設定で <Ui>リアクションを禁止する</Ui>{" "}
            がオンになっていると、リアクションはほかの人に送られず、自分の画面にだけ表示されます。
          </p>
        </Callout>
      </DocSection>

      <DocSection id="display" title={["表示方法を", "選ぶ"]}>
        <p>
          リアクションの見え方は 3 種類から選べます。ポップアップの{" "}
          <Ui>設定</Ui> → <Ui>同時視聴設定</Ui> →{" "}
          <Ui>リアクションの表示方法</Ui>{" "}
          で変更します。表示方法は自分の画面だけの設定で、ほかの人の画面はそれぞれの設定で表示されます。
        </p>
        <DocSubheading>通常表示（既定）</DocSubheading>
        <p>
          画面の下の方のランダムな位置から上へ浮かび上がり、少し止まってから消えます。上の画像がこの表示です。
        </p>
        <DocSubheading>バッジ表示</DocSubheading>
        <p>
          画面の右下に「名前 :
          リアクション」が小さく積み重なり、数秒で消えます。だれが送ったか分かり、動画の邪魔になりにくい表示です。
        </p>
        <DocFigure
          name="reaction-badge"
          alt="動画の右下に、送った人の名前とリアクションのアイコン（たけしは笑顔、ゆうきはハート、さくらはコーヒー）の小さなバッジが縦に並んでいる"
          caption="バッジ表示（サイドバーは縮小しています）"
        />
        <DocSubheading>左寄り表示</DocSubheading>
        <p>画面の左側を、ゆらゆら揺れながら下から上へゆっくり移動します。</p>
        <DocFigure
          name="reaction-left"
          alt="動画の左端に沿って、絵文字がいくつか縦に連なって上っている"
          caption="左寄り表示"
        />
      </DocSection>

      <DocSection
        id="extra"
        title={["リアクションを", "追加する", "（エクストラ", "リアクション）"]}
      >
        <p>
          標準の 5 つのほかに、約 200
          種類のエクストラリアクションから好きなものを追加できます。
        </p>
        <Steps>
          <Step
            title={
              <>
                ポップアップの <Ui>リアクション</Ui> タブを開く
              </>
            }
          >
            <p>
              ツールバーの d-party のアイコンを押し、上に並ぶタブから{" "}
              <Ui>リアクション</Ui> を選びます。
            </p>
          </Step>
          <Step
            title={
              <>
                <Ui>＋ 追加</Ui> を押して選ぶ
              </>
            }
          >
            <p>
              一覧からアイコンを押すと追加され、赤くチェックが付きます。「ハート」「笑い」のように名前で検索することもできます。
            </p>
          </Step>
          <Step title="プレイヤーに反映される">
            <p>
              追加したリアクションは「追加したリアクション」に並び、開いているプレイヤーにもすぐにボタンが出ます。×
              の付いたボタンを押すと取り除けます。
            </p>
          </Step>
        </Steps>
        <DocFigure
          name="popup-reactions"
          alt="ポップアップのリアクションタブ。変更できないデフォルトの 5 つ、追加したリアクション（すいせい・拍手・コーヒー）、検索欄とエクストラリアクションの一覧"
          caption="リアクションタブ（「追加」を開いた状態）"
          maxWidth={360}
        />
        <Callout kind="tip" title="ヒント">
          <p>
            エクストラリアクションは、相手が追加していなくても相手の画面に表示されます。追加はボタンを出すためだけの設定です。
          </p>
        </Callout>
      </DocSection>

      <DocSection id="effects" title={["エフェクトを", "送る"]}>
        <p>
          エフェクトは、リアクションより大きい、画面全体に出る演出です。コントロールバーのリアクションの右にある杖のボタンを押すと一覧が開き、選ぶと自分とルームの全員の画面に表示されます。画面の上には、誰が送ったかも出ます。
        </p>
        <DefinitionList
          items={[
            {
              term: "花火",
              description:
                "連発のあと、中央の大玉と周りの小さな花火で締めます。",
            },
            {
              term: "大拍手",
              description:
                "中央に大きな拍手が出て、下から拍手が湧き上がります。",
            },
            {
              term: "パーティー",
              description:
                "ミラーボールとライトで、画面をパーティールームにします。",
            },
            {
              term: "クラッカー",
              description:
                "左右の下からクラッカーが弾け、紙吹雪と紙テープが飛び出します。",
            },
            {
              term: "ミサイル",
              description: "ミサイルが飛んできて、中央で爆発します。",
            },
          ]}
        />
        <Callout kind="note" title="続けては送れません">
          <p>
            エフェクトを送ると、杖のボタンのまわりに輪が出ます。輪が消えるまでの
            5 秒ほどは、次のエフェクトを送れません。
            <Ui>リアクションを禁止する</Ui>{" "}
            がオンのルームでは、エフェクトもほかの人に送られず、自分の画面にだけ表示されます。
          </p>
        </Callout>
        <p>
          送ったエフェクトの数は、種類ごとに設定タブの{" "}
          <TextLink href={`${docPath("settings")}#stats`}>実績</TextLink>{" "}
          に記録されます（ポップアップの実績には出ません）。リアクション禁止のルームや接続が切れている間に押したものは数えません。d-party
          全体で送られた数は <TextLink href="/stats">統計</TextLink>{" "}
          のページで見られます。
        </p>
      </DocSection>

      <DocSection id="hide" title={["リアクションを", "表示しない"]}>
        <p>
          ポップアップの <Ui>同時視聴設定</Ui> で、次の 3 つを切り替えられます（
          <TextLink href={`${docPath("settings")}#sync-settings`}>
            同時視聴設定
          </TextLink>
          ）。
        </p>
        <DefinitionList
          items={[
            {
              term: "リアクションを表示",
              description:
                "オフにすると、ほかの人から届いたリアクションを表示しません。動画に集中したいときに。",
            },
            {
              term: "エフェクトを表示",
              description:
                "オフにすると、ほかの人から届いたエフェクトを表示しません。自分が送ったものは表示されます。",
            },
            {
              term: "リアクションボタンを表示",
              description:
                "オフにすると、コントロールバーのリアクションボタンとエフェクトのボタンを隠します。",
            },
          ]}
        />
        <p>
          標準の 5 つのリアクションは、送った数がポップアップの{" "}
          <TextLink href={`${docPath("settings")}#stats`}>実績</TextLink>{" "}
          に記録されます。エクストラリアクションと、リアクション禁止のルームや接続が切れている間に押したものは数えません。
        </p>
      </DocSection>
    </DocArticle>
  );
}
