import type { Metadata } from "next";
import { FastForward, Gauge, SkipForward } from "lucide-react";

import { docPath } from "@/components/docs/chapters";
import { DocArticle, DocSection } from "@/components/docs/DocArticle";
import {
  DefinitionList,
  DocFigure,
  Kbd,
  Ui,
} from "@/components/docs/DocsContent";
import { docMetadata } from "@/components/docs/metadata";
import { Callout } from "@/components/ui/Callout";
import { LineIcon } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/TextLink";

export const metadata: Metadata = docMetadata("sync");

/** 再生 / 一時停止の印（lucide-react に無いので、デザインの見本の形をそのまま描く）。 */
function PlayPause(): React.JSX.Element {
  return (
    <LineIcon strokeWidth={2}>
      <path d="M4 5.5v13a.7.7 0 0 0 1.1.6l8.4-6.5a.7.7 0 0 0 0-1.2L5.1 4.9A.7.7 0 0 0 4 5.5Z" />
      <path d="M17 5v14" />
      <path d="M21 5v14" />
    </LineIcon>
  );
}

export default function SyncPage(): React.JSX.Element {
  return (
    <DocArticle
      slug="sync"
      lead="ルームの中では、だれかがプレイヤーを操作すると全員のプレイヤーが同じように動きます。「せーの」で合わせる必要はありません。ここでは、何が同期されるのか、ずれたときにどう直るのかを説明します。"
    >
      <DocSection id="how" title={["同期の", "しくみ"]}>
        <p>
          d-party
          が送っているのは動画の映像ではなく、「どの話の何秒の位置か」「再生中か一時停止中か」「速度は何倍か」といったプレイヤーの状態だけです。動画はそれぞれが自分の
          dアニメストア・DMM TV のアカウントで再生します。
        </p>
        <ul>
          <li>
            d-party のサーバーが、ルームの<strong>再生状況</strong>
            （話・再生位置・再生中か一時停止中か・速度）を持っています。ルームを作った人のプレイヤーの状態から始まり、だれかがプレイヤーを操作するたびに、サーバーがルームの再生状況を変えて全員に知らせます。
          </li>
          <li>
            拡張機能は 0.25
            秒ごとに、自分のプレイヤーとルームの再生状況を見比べます。ずれていれば、再生
            /
            一時停止・速度・再生位置を自動で合わせ直します。ボタンを押す必要はありません。
          </li>
          <li>
            再生位置は、再生中なら 0.5 秒、一時停止中なら 0.1
            秒より離れたときに合わせます。それより小さなずれは、シークで音や映像が途切れないように、あえて直していません。
          </li>
          <li>
            シークに時間がかかるパソコンや回線では、かかる時間を覚えて、その分だけ先の位置へシークします。すぐに合わないときは、間隔を少しずつ空けながら試し続けます。
          </li>
          <li>
            招待リンクから参加したときや入り直したときは、サーバーからルームの今の再生状況を受け取って、すぐに合わせます。入った直後にプレイヤーが自分で再生を始めたり、前回見た続きの位置へ移ったりしても、ルームの再生状況は変わりません。
          </li>
          <li>
            通信が切れたときは、拡張機能が約 1
            分のあいだ自動でつなぎ直し、戻れたらルームの再生状況に合わせ直します。切れている間に自分のプレイヤーでした操作は、ルームには送られません。
          </li>
          <li>
            基準はルームの再生状況で、ホストのプレイヤーではありません。ホストの通信が遅いときや、ホストの接続が切れているときも、同期は続きます。
          </li>
        </ul>
        <Callout kind="tip" title="ずれが直らないとき">
          <p>
            しばらくたっても合わないときは、プレイヤーのタブを閉じてから招待リンクを開き直し、ルームに入り直してください。入った直後に、ルームの再生状況に合わせ直されます。オーナーが入り直すと、ホストの権限はほかの参加者に移ります（
            <TextLink href={`${docPath("troubleshooting")}#out-of-sync`}>
              再生がずれる・合わない
            </TextLink>
            ）。
          </p>
        </Callout>
      </DocSection>

      <DocSection id="synced" title={["同期される", "操作"]}>
        <p>
          ルームの参加者のだれかが次の操作をすると、全員のプレイヤーに反映されます（一方通行モードではオーナーの操作だけ）。
        </p>
        <DefinitionList
          items={[
            {
              icon: <PlayPause />,
              term: "再生 / 一時停止",
              description: (
                <>
                  画面のクリックや再生ボタン、キーボードの <Kbd>Space</Kbd>・
                  <Kbd>Enter</Kbd>・<Kbd>K</Kbd>{" "}
                  など、どの方法で操作しても同期されます。
                </>
              ),
            },
            {
              icon: <FastForward aria-hidden="true" />,
              term: "シーク（早送り・巻き戻し）",
              description: (
                <>
                  シークバーのクリック、プレイヤーの送り・戻しのボタン、
                  <Kbd>J</Kbd>・<Kbd>L</Kbd>・<Kbd>←</Kbd>・<Kbd>→</Kbd>
                  ・数字キーでの移動が同期されます。
                </>
              ),
            },
            {
              icon: <Gauge aria-hidden="true" />,
              term: "再生速度",
              description: "速度メニューで変えた倍率が全員に反映されます。",
            },
            {
              icon: <SkipForward aria-hidden="true" />,
              term: "次の話 / 前の話",
              description:
                "dアニメストアでは、プレイヤーの「次へ」「前へ」のボタンや、再生終了後のサムネイルから話を移ると、全員が同じ話へ移ります。DMM TV でも、「次のエピソード」やエピソード選択で話を移ると全員が同じ話へ移ります。",
            },
          ]}
        />
        <p>
          キーボードの割り当ては dアニメストアのプレイヤーのものです。DMM TV
          でも、再生 /
          一時停止・シーク・再生速度は、どの方法で操作しても同期されます。
        </p>
        <p>
          操作した人以外には「『たけし』さんが停止」「『ゆうき』さんがスキップ」「『ゆうき』さんが×1.25
          倍速」「『さくら』さんが次のエピソード」のような通知が出て、サイドバーの{" "}
          <TextLink href={`${docPath("room")}#tabs`}>履歴</TextLink>{" "}
          にも残ります（前の話への移動は同期だけされ、通知は出ません。DMM TV
          では、話の移動はどれも通知されません）。
        </p>
        <Callout kind="note" title="同期されないもの">
          <p>
            音量や画質、全画面表示、ピクチャーインピクチャー、サイドバーの縮小は、それぞれの画面だけの設定です。
          </p>
        </Callout>
      </DocSection>

      <DocSection id="host" title={["ホスト", "（オーナー）の", "権限"]}>
        <p>
          ルームを作った人が<strong>ホスト（オーナー）</strong>
          です。参加者一覧で王冠のマークが付いている人がホストです。ホストだけが次のことをできます。
        </p>
        <ul>
          <li>
            ルームの詳細設定の変更（
            <TextLink href={`${docPath("create-room")}#settings`}>
              詳細設定
            </TextLink>
            ）
          </li>
          <li>
            一方通行モードのルームでの動画の操作（
            <TextLink href="#one-way">一方通行モード</TextLink>）
          </li>
          <li>
            ルームの削除（
            <TextLink href={`${docPath("leave")}#delete`}>
              ルームを削除する
            </TextLink>
            ）
          </li>
        </ul>
        <p>
          ホストは同期の基準ではありません。ホストのプレイヤーも、ほかの参加者と同じようにルームの再生状況に合わせられます。
        </p>
        <p>
          ホストが退室すると、残っている参加者のうちいちばん早く入室した人にホスト権限が引き継がれ、その人に「ルームのホスト権限を獲得」と通知されます。ただし「オーナー退室時にルーム自動削除」がオンのルームでは、ホストの退室と同時にルームが削除されます。
        </p>
      </DocSection>

      <DocSection id="one-way" title={["一方通行", "モード"]}>
        <p>
          ルームの詳細設定で <Ui>一方通行モード</Ui>{" "}
          をオンにすると、動画を操作できるのはオーナーだけになります。オーナー以外が再生・一時停止・シーク・速度変更などをすると「一方通行モードでは操作できません」と表示され、プレイヤーはルームの再生状況に戻されます。リアクションは送れます。
        </p>
        <DocFigure
          name="player-one-way-guest"
          alt="一方通行モードのルームの参加者の画面。右上に「『一方通行モード』を有効化しました」と「一方通行モードでは操作できません」の通知、サイドバーの操作タブで一方通行モードのスイッチがオンになっている"
          caption="一方通行モードのルームで、参加者が操作しようとしたところ"
        />
      </DocSection>
    </DocArticle>
  );
}
