import type { Metadata } from "next";

import { docPath } from "@/components/docs/chapters";
import { DocArticle, DocSection } from "@/components/docs/DocArticle";
import { DocFigure, DocJumpList, Ui } from "@/components/docs/DocsContent";
import { docMetadata } from "@/components/docs/metadata";
import { TextLink } from "@/components/ui/TextLink";
import {
  CHROME_WEBSTORE_URL,
  FEEDBACK_FORM_URL,
  GITHUB_REPO_URL,
} from "@/lib/links";

export const metadata: Metadata = docMetadata("troubleshooting");

const PROBLEMS = [
  { id: "no-sidebar", title: "サイドバーが表示されない" },
  { id: "room-not-found", title: "「ルームが見つかりませんでした」と出る" },
  {
    id: "outdated",
    title:
      "「拡張機能が見つかりませんでした」「拡張機能が最新ではありません」と出る",
  },
  {
    id: "disabled",
    title: "「d-party の設定で … での利用は無効になっています」と出る",
  },
  { id: "join-failed", title: "「ルームに参加できませんでした」と出る" },
  {
    id: "disconnected",
    title: "「サーバーとの通信が終了」と出た・接続失敗になった",
  },
  { id: "maintenance", title: "接続状態が「メンテナンス中」になっている" },
  { id: "out-of-sync", title: "再生がずれる・合わない" },
  { id: "cannot-operate", title: "「一方通行モードでは操作できません」と出る" },
  { id: "no-reactions", title: "リアクションが表示されない・送れない" },
  { id: "name", title: "名前が「ユーザー」のまま・変わらない" },
  {
    id: "after-update",
    title: "拡張機能を更新したあと動かない・動きがおかしい",
  },
  {
    id: "announcements",
    title: "閉じたお知らせがまた出る・人によってお知らせが違う",
  },
  { id: "contact", title: "それでも解決しないとき" },
] as const;

export default function TroubleshootingPage(): React.JSX.Element {
  return (
    <DocArticle
      slug="troubleshooting"
      lead="うまく動かないときに確かめてほしいことをまとめました。表示されたメッセージから探してください。"
    >
      <DocJumpList label="トラブルの一覧" items={PROBLEMS} />

      <DocSection id="no-sidebar" title="サイドバーが表示されない">
        <ul>
          <li>
            設定の <Ui>d-party の有効化</Ui>{" "}
            で、そのサービスがオフになっていると、ボタンもサイドバーも出ません（
            <TextLink href={`${docPath("settings")}#enable`}>
              d-party の有効化
            </TextLink>
            ）。オンにしたら、開いているプレイヤーを再読み込みしてください。
          </li>
          <li>
            サイドバーは、<Ui>パーティールームを作成</Ui>{" "}
            から開いたときと、招待リンクから参加したときだけ表示されます。dアニメストアのふつうの「視聴する」から開いたプレイヤーには出ません。DMM
            TV では、再生ページの <Ui>パーティールームを作成</Ui>{" "}
            を押すとその場で開きます（
            <TextLink href={`${docPath("create-room")}#episode-buttons`}>
              dアニメストア
            </TextLink>
            ・
            <TextLink href={`${docPath("create-room")}#dmm-tv`}>
              DMM TV
            </TextLink>{" "}
            のボタン）。
          </li>
          <li>
            作品ページにボタンが出ていない場合は、拡張機能が有効になっているか、ブラウザの拡張機能の管理画面で確かめてください。PC
            版の Chrome / Edge 以外では動きません。
          </li>
          <li>
            プレイヤーを全画面にしているとサイドバーは隠れます。全画面を終えてください。縮小してつまみだけになっている場合は、右端のつまみを押すと開きます。
          </li>
          <li>
            それでも出ない場合は、プレイヤーのタブを再読み込みしてください。
          </li>
        </ul>
      </DocSection>

      <DocSection
        id="room-not-found"
        title="「ルームが見つかりませんでした」と出る"
      >
        <p>
          招待リンクのルームがもう終わっているか、リンクが途中で切れています。ルームは、全員が退室して約
          1
          分たったとき、オーナーが削除したとき、自動削除がオンのルームでオーナーが退室したとき、作成から
          48 時間たったときに終わります（
          <TextLink href={`${docPath("leave")}#end`}>
            ルームが終わる条件
          </TextLink>
          ）。リンクを最後までコピーできているか確かめ、だめなら新しいリンクを送ってもらってください。d-party
          のサーバーに障害が起きているときも同じ表示になります。
        </p>
      </DocSection>

      <DocSection
        id="outdated"
        title="「拡張機能が見つかりませんでした」「拡張機能が最新ではありません」と出る"
      >
        <p>
          「見つかりませんでした」は、招待リンクを開いてから約 30
          秒たっても拡張機能が応答しなかったときの表示です。「最新ではありません」は、拡張機能のバージョンが古く今のサーバーに対応していないか、バージョンを確かめる通信に失敗したときに出ます。
        </p>
        <ul>
          <li>
            見つからない場合：PC の Chrome / Edge で開いているか、d-party が{" "}
            <TextLink href={CHROME_WEBSTORE_URL}>インストール</TextLink>{" "}
            され有効になっているかを確かめてください。
          </li>
          <li>
            DMM TV のルームの招待リンクでは、v3.0.0 より前の d-party
            が入っていると「最新ではありません」と「v3.0.0
            以降が必要です」の案内が出ます。アップデートしてから、もう一度リンクを開いてください。
          </li>
          <li>
            最新でない場合：アップデートは通常ブラウザが自動で行います。ブラウザを再起動すると更新されることがあります。拡張機能の管理画面でデベロッパーモードをオンにすると表示される「更新」ボタンでも、すぐに更新できます。
          </li>
          <li>
            拡張機能を入れられない人は、同じ画面の <Ui>タイマーを見る</Ui>{" "}
            で再生位置だけを見られます（dアニメストアのルームだけ。
            <TextLink href={`${docPath("invite")}#timer`}>
              タイマー画面
            </TextLink>
            ）。
          </li>
        </ul>
      </DocSection>

      <DocSection
        id="disabled"
        title="「d-party の設定で … での利用は無効になっています」と出る"
      >
        <p>
          招待リンクを開いたとき、設定の <Ui>d-party の有効化</Ui>{" "}
          でそのルームのサービス（dアニメストアか DMM
          TV）をオフにしていると、プレイヤーへは移らずにこの案内が出ます。ツールバーの
          d-party のアイコンから設定を開き、<Ui>DMM TV で有効にする</Ui> か{" "}
          <Ui>dアニメストアで有効にする</Ui> をオンにしてから、
          <Ui>もう一度開く</Ui> を押してください（
          <TextLink href={`${docPath("settings")}#enable`}>
            d-party の有効化
          </TextLink>
          ）。
        </p>
      </DocSection>

      <DocSection
        id="join-failed"
        title="「ルームに参加できませんでした」と出る"
      >
        <p>
          プレイヤーを開いたあと、ルームに入ろうとした時点でルームが終わっていました（ルームが終わったあとにプレイヤーのタブを再読み込みしたときなど）。続けて「サーバーへの接続に失敗しました」も表示され、接続状態は赤い「接続失敗」になり、どちらも履歴に記録されます。新しい招待リンクをもらって開き直してください。
        </p>
        <DocFigure
          name="player-failed"
          alt="プレイヤーの右上に「ルームに参加できませんでした」と「サーバーへの接続に失敗しました」の警告、サイドバーの接続状態が赤、履歴に同じ 2 つの文言"
          caption="ルームに参加できなかったとき"
        />
      </DocSection>

      <DocSection
        id="disconnected"
        title="「サーバーとの通信が終了」と出た・接続失敗になった"
      >
        <p>
          ルームに入っている間にサーバーとの接続が切れました（ネットワークの切断、PC
          のスリープ、サーバーの再起動など）。「サーバーへの接続に失敗しました」は、最初の接続ができなかったときや、ルームに参加できなかったとき（
          <TextLink href="#join-failed">上の項目</TextLink>
          ）の表示です。接続が切れると、拡張機能は約 1
          分のあいだ自動でつなぎ直し（サイドバーの接続状態が黄色の「再接続中」になります）、戻れればそのまま続けられます。切れている間に自分のプレイヤーでした操作はルームに送られず、戻るとルームの再生状況に合わせ直されます。戻れなかったとき（古い版の拡張機能は自動ではつなぎ直しません）は、次のようにしてください。
        </p>
        <ul>
          <li>参加者は、招待リンクを開き直すとルームに戻れます。</li>
          <li>
            オーナーも招待リンクから入り直せますが、オーナーの権限はほかの参加者に移っています（「オーナー退室時にルーム自動削除」がオンのルームは、その時点で削除されています）。全員が抜けていた場合は、ルームは約
            1 分で閉じられるので、新しくルームを作り直してください。
          </li>
        </ul>
      </DocSection>

      <DocSection
        id="maintenance"
        title="接続状態が「メンテナンス中」になっている"
      >
        <p>
          サイドバーを開いたときに d-party
          のサーバーへ接続できませんでした。サーバーのメンテナンスや障害、または自分のネットワークの問題が考えられます。しばらく待ってからプレイヤーを開き直してください。
        </p>
        <p>
          予定されたメンテナンスは、ポップアップやサイドバーに「重要」のお知らせとして前もって表示されることがあります（
          <TextLink href={`${docPath("room")}#announcements`}>
            運営からのお知らせ
          </TextLink>
          ）。
        </p>
      </DocSection>

      <DocSection id="out-of-sync" title="再生がずれる・合わない">
        <ul>
          <li>
            ずれは自動で直ります。拡張機能は 0.25
            秒ごとに自分のプレイヤーとルームの再生状況を見比べ、ずれていれば合わせ直します（
            <TextLink href={`${docPath("sync")}#how`}>同期のしくみ</TextLink>
            ）。
          </li>
          <li>
            再生中は 0.5 秒以下、一時停止中は 0.1
            秒以下のずれは、シークで音や映像が途切れないように、あえて直していません。
          </li>
          <li>
            しばらくたっても直らないときは、プレイヤーのタブを閉じてから招待リンクを開き直し、ルームに入り直してください（タブを残したまま別のタブで開くと、同じルームに
            2
            人分で入ってしまいます）。入った直後に、ルームの再生状況に合わせ直されます。ただし、オーナーが入り直すとオーナーの権限はほかの参加者に移ります（「オーナー退室時にルーム自動削除」がオンのルームは、その時点で削除されます）。
          </li>
          <li>
            ほかの参加者が別の話へ移ったのに自分の画面が付いていけないときは、ページが自動で読み込み直されて、その話へ移ります。オーナー（ホスト）の画面は読み込み直しません（読み込み直すと、ホストの権限がほかの参加者に移ってしまうため）。オーナーの画面のときや、読み込み直しても移れなかったときは「参加者が別の話へ移りましたが、この画面では自動で移れませんでした。同じ話を開くと同期が続きます」と表示されるので、ほかの参加者と同じ話を開いてください。
          </li>
          <li>
            DMM TV
            のルームに招待リンクから参加した直後は、ブラウザの自動再生の制限のため音が出ないまま再生が始まることがあります。そのときは画面全体に「一度クリックしてください」の案内が出るので、それをクリックすると音が出て、ルームの再生状況に合わせ直されます（案内の上をクリックするので、プレイヤーは止まりません）。
          </li>
          <li>
            読み込みが遅い（通信が不安定な）人がいると、その人だけ遅れることがあります。
          </li>
          <li>
            人数が多いほど同期はずれやすくなります。動作を確かめているのは 10
            人程度までです。
          </li>
        </ul>
      </DocSection>

      <DocSection
        id="cannot-operate"
        title="「一方通行モードでは操作できません」と出る"
      >
        <p>
          ルームが一方通行モードになっていて、オーナー以外は動画を操作できません。操作するとルームの再生状況に戻されます。設定はサイドバーの{" "}
          <Ui>操作</Ui> タブで確認でき、変えられるのはオーナーだけです（
          <TextLink href={`${docPath("sync")}#one-way`}>
            一方通行モード
          </TextLink>
          ）。
        </p>
      </DocSection>

      <DocSection
        id="no-reactions"
        title="リアクションが表示されない・送れない"
      >
        <ul>
          <li>
            ほかの人のリアクションが見えない：ポップアップの{" "}
            <Ui>リアクションを表示</Ui> がオフになっていないか確かめてください。
          </li>
          <li>
            ボタンがない：ポップアップの <Ui>リアクションボタンを表示</Ui>{" "}
            がオフになっていないか確かめてください。ボタンは、ルームを作成・参加したプレイヤーにだけ表示されます。
          </li>
          <li>
            自分の画面にしか出ない：ルームで <Ui>リアクションを禁止する</Ui>{" "}
            がオンになっています。
          </li>
        </ul>
      </DocSection>

      <DocSection id="name" title="名前が「ユーザー」のまま・変わらない">
        <p>
          ポップアップで表示名を設定していないと「ユーザー」になります。表示名とアイコンはルームに入ったときに送られるので、入室中に変えたときは、一度退室して招待リンクから入り直すと反映されます。ただし、オーナーが入り直すとオーナーの権限はほかの参加者に移ります（
          <TextLink href={`${docPath("getting-started")}#profile`}>
            表示名とアイコンを決める
          </TextLink>
          ）。
        </p>
      </DocSection>

      <DocSection
        id="after-update"
        title="拡張機能を更新したあと動かない・動きがおかしい"
      >
        <p>
          新しい権限が必要な更新（DMM TV への対応など）では、Chrome が d-party
          をいったん無効にし、権限を承認するまで動きません。Chrome
          の右上のメニューか拡張機能の管理画面で、d-party
          の新しい権限を承認して有効にしてください。
        </p>
        <p>
          拡張機能が更新・再読み込みされると、それより前から開いていた
          dアニメストア・DMM TV
          のタブでは設定の読み込みなどがうまくいかないことがあります。そのタブを再読み込みしてください。
        </p>
      </DocSection>

      <DocSection
        id="announcements"
        title="閉じたお知らせがまた出る・人によってお知らせが違う"
      >
        <ul>
          <li>
            お知らせを閉じた記録は、そのブラウザの中にだけ残ります。別の PC
            や別の Chrome
            プロファイルでは、閉じたお知らせももう一度表示されます。そのブラウザで改めて{" "}
            <Ui>×</Ui> を押してください。
          </li>
          <li>
            お知らせは拡張機能のバージョンに合わせて配信されるので、バージョンが違う人どうしでは、表示されるお知らせが違うことがあります。
          </li>
        </ul>
      </DocSection>

      <DocSection id="contact" title="それでも解決しないとき">
        <p>
          <TextLink href="/qa">Q&amp;A</TextLink>{" "}
          もあわせてご覧ください。不具合の報告や要望は{" "}
          <TextLink href={FEEDBACK_FORM_URL}>ご意見フォーム</TextLink> か{" "}
          <TextLink href={`${GITHUB_REPO_URL}/issues`}>
            GitHub の Issue
          </TextLink>{" "}
          で受け付けています。ブラウザの種類、拡張機能のバージョン（ポップアップの下に表示）、表示されたメッセージを書いていただけると調べやすくなります。
        </p>
        <p>
          取得している情報については{" "}
          <TextLink href="/privacy">プライバシーポリシー</TextLink>{" "}
          をご覧ください。
        </p>
      </DocSection>
    </DocArticle>
  );
}
