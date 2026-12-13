# プライバシーポリシー / Privacy Policy

最終更新日: 2026-12-13

本ポリシーは、Chrome 拡張機能 **d-party**（以下「本拡張機能」）および
これに付随するウェブサイト `https://d-party.net`、ならびにバックエンドサービス
（以下総称して「本サービス」）における利用者情報の取り扱いについて定めるものです。

本サービスは、動画配信サービス「dアニメストア」（株式会社 NTT ドコモが運営）と
「DMM TV」上で、利用者同士が動画の再生・一時停止・シーク等を同期して同時視聴
（ウォッチパーティー）するための機能を提供します。本サービスは dアニメストア・DMM TV の
公式サービスではなく、有志による非営利のオープンソースプロジェクトです。

## 1. 運営者

- プロジェクト名: d-party
- 運営: d-party 開発チーム（個人有志によるオープンソースプロジェクト）
- ソースコード: <https://github.com/d-party>
- 連絡先: 上記 GitHub Organization の各リポジトリの Issue

## 2. 取得する情報と利用目的

本サービスは、サービスの提供に必要最小限の情報のみを取得します。

### 2.1 本拡張機能がローカルに保存する情報

以下の情報は、利用者のブラウザ内（`chrome.storage.sync`）に保存されます。常設ルームの
オーナーの鍵と入ったことのある常設ルームを除き、本サービスのサーバには送信されません
（Chrome の同期設定により Google アカウントを通じて利用者自身の他端末と同期される場合が
あります）。

| 項目 | 内容 | 目的 |
|---|---|---|
| 表示名・表示アイコン | ルーム内で表示するニックネームとアイコンの種類 | 同時視聴ルームでの識別 |
| 表示・動作の設定 | リアクションの表示方法、追加したエクストラリアクション、通知・別タブ・ピクチャーインピクチャー等の設定 | 拡張機能の動作の切り替え |
| 個人の利用統計 | 作成・参加したルーム数、送信したリアクション数・エフェクト数、接続時間の合計 | ポップアップと設定タブでの表示（サーバには送信しません） |
| 常設ルームのオーナーの鍵 | 初めて常設ルームを作るときに本拡張機能が作るランダムな文字列 | 常設ルームのオーナーであることの確認。常設ルームを作る・管理するときにサーバへ送信します（サーバには、この鍵から計算したハッシュ値だけを保存します） |
| 入ったことのある常設ルーム | 最近入った・読み込んだ・ロビーを開いた常設ルームのコードと、その時刻（10 件まで） | 「常設ルームに読み込む」の一覧の表示。今の状態を調べるために、コードをサーバへ送信します |

このほか、初回インストール時に使い方ページを開いたかどうかのフラグと、閉じた運営からのお知らせ（アナウンス）の ID を `chrome.storage.local` に保存します（サーバには送信しません）。お知らせの取得では、利用者を識別する情報は送信しません。

### 2.2 ルーム参加時にサーバへ送信される情報

利用者が同時視聴ルームを作成・参加した際に、WebSocket 経由でバックエンドへ
以下の情報が送信され、必要な期間サーバに保存されます。

| 項目 | 内容 | 保存形式 |
|---|---|---|
| ルーム ID | サーバが生成するランダム UUID | 平文 |
| 視聴中作品の `part_id` | 動画配信サービスのエピソード識別子（dアニメストアの `partId`、DMM TV の `season` / `content` の ID） | 平文 |
| ユーザー ID | サーバが生成するランダム UUID（アカウントではない） | ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しない |
| 表示名 | 上記 2.1 の表示名 | ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しない |
| 表示アイコン | 上記 2.1 のアイコンの種類 | ルームに参加している間だけサーバのメモリ上に保持。データベースには保存しない |
| 作品タイトル | ルーム作成時に開いていたエピソードのタイトル（ページの表示から取得） | 平文。ルームのリンクの OGP 画像・タイマー画面の表示に使用 |
| ホスト権限フラグ | ルーム作成者かどうか | ルームが続く間だけサーバのメモリ上に保持。データベースには保存しない |
| ルームの詳細設定 | 一方通行モード・オーナー退室時の自動削除・リアクション禁止 | 平文 |
| 参加の件数 | ルームへの参加があった日と時間帯ごとの件数 | 件数だけを統計のために保存。誰がいつ参加したかは保存しない |
| プレイヤー操作イベント | 再生 / 一時停止 / シーク位置 / 再生速度 / 視聴中のエピソードタイトル | 同期のため一時的にメモリ上で配信。永続化されない |
| リアクション | 5 種類のデフォルトリアクション（cry / smile / thumbs_up / fav / middle_finger）とエクストラリアクション | デフォルトリアクションは、日別・種類別の件数だけを統計目的で保存（誰がいつ押したかは保存しない。ルームが続く間はサーバのメモリ上で数え、ルーム終了時に件数へ加算）。エクストラリアクションは配信のみで保存しない |
| エフェクト | 5 種類のエフェクト（fireworks / clap / party / cracker / missile） | 日別・種類別の件数だけを統計目的で保存（誰がいつ送ったかは保存しない。ルームが続く間はサーバのメモリ上で数え、ルーム終了時に件数へ加算） |

dアニメストアのルームの共有リンクを知っている人は、拡張機能が無くてもタイマー画面
（`?timer=true`）からそのルームの作品タイトルと再生状況（再生中かどうか・再生位置）を
閲覧できます。

**本サービスは以下の情報を取得しません。**

- 氏名、メールアドレス、電話番号、住所等の個人を直接識別する情報
- dアニメストア・DMM TV のアカウント情報、ログイン認証情報、パスワード
- クレジットカード情報、決済情報
- IP アドレスの長期保存（リクエストログとして一時的に記録される場合があります）
- 利用者個人に紐づけた視聴履歴（どの作品のどのエピソードを再生したかは、`part_id` 単位で
  ルームの情報として、常設ルームでは常設ルームの視聴の履歴として保持しますが、誰が見たかは
  記録せず、利用者個人に紐づけた視聴履歴は作成しません）
- 行動ターゲティング広告のためのトラッキング情報

### 2.3 常設ルームで保存する情報

常設ルーム（ずっと同じ URL で集まれ、作品を差し替えられるルーム）を作成・利用すると、
以下の情報がデータベースに保存されます。これらは利用者個人ではなく常設ルームに結び付いた
情報で、誰が見たか・誰が読み込んだかは保存しません。

| 項目 | 内容 | 保存形式 |
|---|---|---|
| 常設ルームのコード・名前・アイコン | 共有 URL のコード（ランダムに生成）と、オーナーが付けた名前・選択肢から選んだアイコン | 平文。名前は共有リンクのプレビュー（OGP 画像）とロビーに、アイコンはロビーに表示 |
| オーナーの鍵のハッシュ値 | 上記 2.1 のオーナーの鍵から計算した SHA-256 | 鍵そのものは保存しません。アカウント等の利用者を識別する情報とは結び付きません |
| 読み込みの設定 | 作品を読み込めるのをオーナーだけにするか | 平文 |
| しおり | 最後に見ていた話（動画配信サービスと `part_id`）・作品タイトル・再生位置・時刻 | 平文。次に続きから見るために使用 |
| 視聴の履歴 | 常設ルームで見た話（動画配信サービス・`part_id`・作品タイトル）と見始めた時刻（新しい方から 100 件） | 平文。常設ルームのロビーに表示 |
| 作成・利用の時刻 | 常設ルームを作った時刻と、最後に集まりを始めた時刻 | 平文 |

常設ルームの URL を知っている人は、拡張機能が無くても、ロビーでその常設ルームの名前・
アイコン・状態（視聴中の人数）・しおり・視聴の履歴を閲覧できます。オーナーは URL を作り直して、
前の URL を使えなくできます。

### 2.4 自動的に取得される情報

サーバ運用のため、Nginx のアクセスログ（アクセス日時・リクエスト先・ステータス
コード等）を取得しますが、これは障害対応を目的とした記録であり、個人を特定する
目的では利用しません。

## 3. 情報の利用目的

取得した情報は、以下の目的のためにのみ利用します。

1. 同時視聴機能の提供（プレイヤー状態の同期、リアクション配信）
2. ルーム参加人数等の表示
3. サービス全体の利用統計（公開ページ `/stats` で匿名集計値として表示）
4. 不正利用・障害対応のための調査
5. サービス品質の改善

## 4. 第三者提供

取得した情報を、利用者の同意なく第三者に提供することはありません。
ただし、以下の場合を除きます。

- 法令に基づき開示が求められる場合
- 人の生命・身体・財産の保護のために必要であり、本人の同意取得が困難な場合

## 5. 外部サービスとの関係

本サービスは以下の外部サービスと関連しますが、これらは本サービスの運営者とは
**別事業者**であり、それぞれのプライバシーポリシーが適用されます。

- **dアニメストア**（株式会社 NTT ドコモ）: 動画配信の本体。本サービスは
  dアニメストアの提供者ではありません。
- **DMM TV**: 動画配信の本体。本サービスは DMM TV の提供者ではありません。
- **Google Chrome / Chrome Web Store**（Google LLC）: 本拡張機能の配布基盤。
- **GitHub**（GitHub, Inc.）: ソースコードのホスティング。
- **Cloudflare**（Cloudflare, Inc.）: 本番環境では、ウェブサイトとバックエンドへの通信が
  Cloudflare を経由します。

## 6. データの保存期間

- **参加者の情報**（ユーザー ID・表示名・表示アイコン・ホスト権限）:
  データベースには保存しません。ルームに参加している間だけサーバのメモリ上に保持し、
  退室またはルームの終了で削除します（異常終了などで残った場合も、最長 72 時間で消えます）。
  過去にデータベースへ保存していた参加者の情報は、すべて削除しました。
- **ルーム**（ルーム ID・`part_id`・作品タイトル・詳細設定）:
  ルームの終了で無効化（論理削除）されますが、現在のところデータベースからの
  物理削除は行っていません。
- **常設ルーム**（コード・名前・アイコン・オーナーの鍵のハッシュ値・設定・しおり・視聴の履歴）:
  オーナーが削除するまで保存します。削除するとデータベースから物理削除されます。視聴の履歴は
  常設ルームごとに新しい方から 100 件だけを残し、オーナーはいつでも消せます。
- **リアクション・エフェクト**: 個々の記録は保存しません。日別・種類別の件数だけを保持します。
- **公開統計**: 集計値（参加人数、リアクション数、エフェクト数等）は匿名化された集計
  情報として保持される場合があります。

## 7. Cookie 等のトラッキング技術

本サービスのウェブサイトは、サービスの動作に必要な最小限のもの以外、
広告・解析目的の Cookie を使用しません。Google Analytics 等の第三者
トラッキングは導入していません。

## 8. 拡張機能の権限について

本拡張機能は Manifest V3 に基づき、以下の権限を要求します。

| 権限 | 用途 |
|---|---|
| `storage` | 上記 2.1 の設定情報をブラウザに保存するため |
| `scripting` | DMM TV の再生ページに同時視聴の本体（サイドバー・再生の同期）を読み込むためと、ルームの話の切り替えに合わせてページ自身の画面遷移（Next.js のルーター）を呼ぶため。対象は `tv.dmm.com` の再生ページだけです |
| `host_permissions: https://anime.dmkt-sp.jp/*`, `https://animestore.docomo.ne.jp/*` | dアニメストア上で同時視聴 UI を表示し、プレイヤーの状態を取得・制御するため |
| `host_permissions: https://tv.dmm.com/*` | DMM TV 上で同時視聴 UI を表示し、プレイヤーの状態を取得・制御するため |
| `host_permissions: https://d-party.net/*` | ロビーページでバージョン確認を行うため |
| `host_permissions: https://d-party.u-not.app/*` | 今後の移行先のドメイン。移行後のロビーページでバージョン確認を行うため |

これらの権限は、上記目的の範囲外（例: dアニメストア・DMM TV 上での操作内容の
収集・送信、他サイトの閲覧情報の取得等）には使用しません。

## 9. 利用者の権利

利用者は、本サービスに保存されている自身に関する情報について、以下のことが
可能です。

- **削除**: ルームから退室することで、参加者の情報（表示名など）はサーバから削除されます。
  ルーム自体が無人になれば、ルームも無効化されます（上記 6 のとおり、ルームの物理削除はしていません）。
- **常設ルームの削除**: オーナーは、本拡張機能の設定の「常設ルーム」から、常設ルームの削除・
  視聴の履歴の消去・しおりの解除・URL の作り直しができます。オーナーの鍵を失ったなどで
  操作できない場合は、GitHub Issue でご連絡ください（常設ルームの URL は Issue に書かないで
  ください。連絡の方法をご案内します）。
- **設定の消去**: Chrome の拡張機能管理画面から本拡張機能を削除することで、
  `chrome.storage` 上の設定情報（常設ルームのオーナーの鍵を含む）が消去されます。
- **問い合わせ**: その他の照会・削除依頼は GitHub Issue にてご連絡ください。

なお、本サービスは利用者を直接識別する情報を取得していないため、
特定個人に紐づくデータの個別開示・訂正には対応できない場合があります。

## 10. セキュリティ

- 表示名はデータベースに保存しません（ルームに参加している間だけサーバのメモリ上に保持します）。
- 常設ルームのオーナーの鍵は、サーバにはハッシュ値だけを保存します。
- 本サービスへの通信は HTTPS / WSS により暗号化されます（本番環境）。
- ソースコードは MIT License の下でオープンソースとして公開されており、
  第三者による監査が可能です。

## 11. 未成年者の利用

dアニメストア・DMM TV の利用規約に従ってください。本サービス独自に未成年者から
別途同意を取得することはありません。

## 12. 本ポリシーの変更

本ポリシーは、必要に応じて改定されることがあります。改定後の内容は本ファイル
（GitHub リポジトリ）および公式サイト `https://d-party.net/privacy` に
掲載された時点で効力を生じます。重要な変更がある場合は、GitHub リリース等で
お知らせします。

## 13. お問い合わせ

本ポリシーに関するお問い合わせは、以下までお願いします。

- GitHub: <https://github.com/d-party>
- リポジトリの Issue: <https://github.com/d-party/d-party/issues>

---

# Privacy Policy (English summary)

This Chrome extension ("d-party") and its companion website
`https://d-party.net` provide a watch-party feature for the Japanese video
streaming services "dアニメストア" (operated by NTT DOCOMO, INC.) and "DMM TV".
d-party is an unofficial, non-commercial, open-source project.

**Data we collect**

- Locally (in `chrome.storage.sync`, never sent to our servers): your
  display name and icon, display/behaviour settings, and personal usage
  statistics (rooms created/joined, reactions sent, time connected).
- On our servers when you create or join a room: a random room UUID, a random
  user UUID, the streaming service's episode identifier (`part_id`) and episode
  title, your display name (stored encrypted with Fernet) and icon, host flag,
  room settings, join/leave timestamps, real-time player events (not
  persisted), and the five default reactions (aggregated into daily counts
  when the room ends; extra reactions are relayed but not stored).
- Anyone with a dアニメストア room's share link can see its episode title and
  playback state on the timer page, without the extension.
- Permanent rooms (rooms that keep the same URL and whose episode can be
  replaced): their code, name and icon, a SHA-256 hash of the owner key the
  extension generates (the key itself stays in `chrome.storage.sync`), whether
  only the owner may load episodes, a bookmark (last episode, title and
  position) and the episodes watched in them (the latest 100), without
  recording who watched. Anyone with a permanent room's URL can see its name,
  icon, state, bookmark and history. The owner can delete it, which removes
  all of this from the database.

**What we do NOT collect**

- Personal identifiers (name, email, phone, address)
- dアニメストア / DMM TV account credentials
- Payment information
- Cross-site tracking data, advertising identifiers
- Per-user viewing history beyond the lifetime of a room

**Retention.** Rooms and participants are deactivated (soft-deleted) when
people leave or the room ends, but are not currently purged from the
database. Reactions are reduced to daily counts when a room ends. Removing
the extension clears all locally-stored settings.

**Third parties.** d-party does not sell or share user data with third
parties. Related services (dアニメストア, DMM TV, Google Chrome Web Store, GitHub,
Cloudflare) are operated by their respective providers under
their own privacy policies.

**Contact.** Please open an issue at
<https://github.com/d-party/d-party/issues>.
