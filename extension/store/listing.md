# Chrome ウェブストアの掲載物

デベロッパーダッシュボードに手で登録する画像と文章。画像は `src/` のテンプレートから作る（作り方は
`extension/AGENTS.md` の「ストアの掲載物」）。

## 画像

条件は公式の [Supplying images](https://developer.chrome.com/docs/webstore/images) とダッシュボードの表示に合わせる。

| ファイル | ダッシュボードの欄 | 条件 |
| --- | --- | --- |
| `icon.png` | ストア アイコン | 128×128 の PNG。四角いアイコンは 96×96 にし、四辺に 16px の透明な余白。外枠や大きな影は付けない |
| `screenshot-1.png` 〜 `screenshot-3.png` | スクリーンショット（5 枚まで） | 1280×800（か 640×400）。JPEG かアルファなしの 24 ビット PNG。角は四角・余白なし |
| `promo-small.png` | プロモーション タイル（小） | 440×280。JPEG かアルファなしの 24 ビット PNG。文字は控えめにし、半分に縮めても成り立つように |
| `promo-marquee.png` | マーキー プロモーション タイル | 1400×560。同上 |

- スクリーンショットはストアで 640×400 に縮めて表示されるので、文字は大きめにする。
- 中身: 1 はロゴと使えるサービス、2 はサイドバー（シェアタブ）、3 はリアクション。UI は
  Storybook の Manual/Player の場面（架空の作品「星降る町の喫茶店」）から撮る。
- ロゴはサイトのトップ（frontend の Hero）と同じく、角丸の四角に入れた dp マークと白い「d-party」で組む。
  サービスの色は `@d-party/ui/service-colors.css` と同じ値（dアニメストア `#eb5528`・DMM TV `#fff037`）。

## 説明

```text
d-partyは、dアニメストア・DMM TVのユーザー同士で同時に視聴するルーム機能を提供するサードパーティ製アプリケーションです。

>>>v3.0.0 で DMM TV に対応しました！<<<

amazon primeやhuluではウォッチパーティーと呼ばれる機能によって友人や家族と、ネット環境さえあれば距離によらずに一緒に視聴する体験ができるようになりました。
telepartyなどの拡張機能によってnetflixやDisney+でも同様の体験をすることができます。

d-partyはこうした機能からインスパイアを得て、dアニメストアとDMM TVでの同時視聴機能を実現しました。

つまり、dアニメストアとDMM TVにウォッチパーティーと同様の機能を提供します。
※視聴には、参加者それぞれがそのサービスを契約している必要があります。

このコロナ禍で知り合った友達、ネッ友と一緒にアニメライフを満喫しましょう。

本プロジェクトはオープンソースでの開発を行っています。
v3.0.0でDMM TVに対応しました。今後も皆さんのリアクションを見ながら開発を続けていきます。
皆さんの力でより良いd-partyを目指しましょう。
以下のリンクから新機能のリクエストやバグ報告、コントリビュートをお待ちしています。

https://github.com/d-party

以下のリンクにて今後の情報を公開していきます。

https://d-party.net/

使い方は利用マニュアルをご覧ください。

https://d-party.net/docs

また、ストア評価やアンケートにお答えただけると作者の励みになります。

google form(アンケート)
https://docs.google.com/forms/d/e/1FAIpQLSc99oK8Zu97eTcUxOsqwvY09P6PMPwiorT4JfaNDbOVKfN3Cg/viewform

*本アプリはdアニメストア公式・NTT Docomo、DMM TV公式・その運営会社のいずれとも関係のない第三者が開発した非営利目的サービスになります。私たちは運営に対して誠実な第三者であるために、全てのソースコードを公開しています。


リリースノート

v3.0.0
DMM TVに対応しました。
・DMM TVの作品ページと再生ページにある「パーティールームを作成」からルームを作り、招待リンクで友だちを呼べます。再生・一時停止・シーク・再生速度、話の切り替え、リアクションが同期されます。
・タイマー画面と、ユーティリティ設定（別タブで開く・ピクチャーインピクチャー）はdアニメストアのみです。
・DMM TVのルームに招待リンクから参加するには、v3.0.0以降が必要です。
・設定に「d-partyの有効化」を追加し、dアニメストアとDMM TVのそれぞれで使う・使わないを切り替えられるようにしました。
・更新すると、Chromeから新しい権限（DMM TVのページと、今後予定しているサイトの移転先 d-party.u-not.app へのアクセス）の承認を求められます。承認するまで拡張機能は止まるので、Chromeの右上のメニューか拡張機能の管理画面から承認してください。

v2.16.0
設定を、ポップアップのほかに別タブの設定ページでも開けるようにしました（ポップアップ右上の歯車のボタン、またはツールバーのアイコンの右クリック →「オプション」）。

v2.15.0
運営からのお知らせを、ポップアップとサイドバーに表示するようにしました。「情報」タブの「使い方」と初回インストール時のページで、公開サイトの利用マニュアルを開くようにしました。メンテナンス中はルームの作成を止めるようにしました。拡張機能の画面を、OS の設定によらずダークで表示するようにしました。

v2.14.0
作成から48時間を過ぎたルームは、参加者がいても自動で閉じるようにしました。

v2.13.0
不具合の修正とセキュリティの強化を行いました（個人統計の記録が止まることがある不具合などを修正）。

v2.12.0
コードの整理とセキュリティの強化を行いました。プライバシーポリシーの記述を実態に合わせました。

v2.11.0
ルームの詳細設定（一方通行モード・オーナー退室時のルーム自動削除・リアクションの禁止）を追加しました。拡張機能を入れていない人も再生状況を確認できる、タイマー画面（タイマーのみのURL）を追加しました。

v2.10.0
拡張機能の公開の仕組みを修正しました（機能の変更はありません）。

v2.9.0
リアクション機能を拡充しました。

v2.7.0
ユーザーアイコン機能を追加しました。

v2.6.0
別タブで開く機能を強化しました。

v2.5.0
ルーム作成者にオーナーバッジを表示し、ルームを削除できるようにしました。

v2.4.0
サイドバーの履歴を、画面の高さに合わせて自動でページ送りするようにしました。

v2.3.0
ポップアップに「情報」タブを追加し、各項目をアコーディオンで整理しました。

v2.2.0
ポップアップに「統計」タブを追加し、自分の視聴履歴をもとにした個人統計を表示できるようにしました（データは端末内のみで処理します）。

v2.1.0
プレイヤーにピクチャー・イン・ピクチャーボタンを追加しました。ルーム共有時にアニメタイトルが表示されます。

v2.0.0
拡張機能を全面リニューアルし、サイドバー・ポップアップのデザインを刷新しました。リアクション・ピクチャーインピクチャー周りの動作も安定化しています。

v1.0.1
dアニメストアのURLが変更されていたため対応しました
```

## 権限の正当性（プライバシーへの取り組み）

権限を足したら、ここと「プライバシーへの取り組み」タブの両方を書く。書かないと、公開の API が
`Publish condition not met` で失敗する（v3.0.0 で `scripting` を足したときに起きた）。

### scripting

```text
DMM TV（tv.dmm.com）の再生ページでのみ、次の 2 つの用途に使用します。

1. 再生ページに入ったときに、拡張機能に同梱した同時視聴用のスクリプト（js/content-dmm-player.js：サイドバー・再生の同期・リアクション）をそのタブに読み込むため。DMM TV はページを再読み込みせずに画面が切り替わる（SPA）ため、作品ページから再生ページへの移動を manifest の content_scripts だけでは扱えません。またスクリプトが大きいため、DMM TV の全ページには常駐させず、設定で DMM TV を有効にしている場合に、再生ページに入ったときだけ読み込みます。

2. ルームの参加者が別のエピソードへ移ったときに、ページ自身の画面遷移（Next.js のルーター）を MAIN world で呼び出し、同じタブのまま同じエピソードへ移るため。content script からはページのルーターを直接呼べないためです。これにより同時視聴の接続が切れません。

どちらも拡張機能に同梱したコードだけを実行し、外部から取得したコードは実行しません。
```

```text
Used only on DMM TV (tv.dmm.com) playback pages, for two purposes:

1. To load the extension's bundled watch-party script (js/content-dmm-player.js: sidebar, playback sync, reactions) into the tab when the user enters a playback page. DMM TV is a single-page app, so moving from a title page to a playback page does not reload the page and a static content script cannot handle it. The script is also large, so instead of running on every tv.dmm.com page it is injected only when a playback page is entered, and only if the user has DMM TV enabled in the extension's settings.

2. To keep everyone in a room on the same episode: when a member switches episodes, the extension calls the page's own Next.js router (window.next.router.push) in the MAIN world so the tab moves to that episode without reloading and the watch-party connection is kept. Content scripts run in an isolated world and cannot call the page's router.

Only code packaged with the extension is executed; no remote code is fetched or run.
```

### ホスト権限

```text
・animestore.docomo.ne.jp / anime.dmkt-sp.jp：dアニメストアのページに同時視聴のボタン・サイドバー・リアクションを表示し、プレイヤーの再生状態の取得と操作（再生・一時停止・シーク・再生速度）を行うため。
・tv.dmm.com：DMM TV のページに同時視聴のボタン・サイドバー・リアクションを表示し、プレイヤーの再生状態の取得と操作を行うため。
・d-party.net：招待リンク（ロビーページ）で拡張機能の有無とバージョンを確認し、正しいプレイヤーへ案内するため。
・d-party.u-not.app：今後予定しているサイトの移転先です。移転後のロビーページで、同じバージョン確認を行うため。
```

```text
- animestore.docomo.ne.jp / anime.dmkt-sp.jp: to show the watch-party button, sidebar and reactions on d Anime Store pages, and to read and control the player's playback state (play, pause, seek, playback rate).
- tv.dmm.com: to show the watch-party button, sidebar and reactions on DMM TV pages, and to read and control the player's playback state.
- d-party.net: on invite links (lobby pages), to check that the extension is installed and which version it is, and to send the user to the right player.
- d-party.u-not.app: the planned new domain of the site; the lobby pages there will run the same version check after the move.
```
