---
name: open-pull-request
description: Use when asked to open or send a d-party PR ("PR を作って", "PR を出して", "プルリクにして"), to add screenshots or a verification report to a PR, or to refresh a PR's artifacts after new commits. Covers branch, gates.sh, commit, a self-contained body, and GitHub pull request artifacts (スクリーンショット, 検証レポート, 契約の変更) published with scripts/artifact.py. Dependabot, maintenance and release PRs follow their own skills.
---

# Open pull request (d-party)

変更を `main` への PR にするまでの手順。証跡（スクリーンショット · 検証レポート · 契約の変更）は
**PR のアーティファクト**（GitHub の [pull request artifacts](https://docs.github.com/ja/pull-requests/reference/pull-request-artifacts)。
パブリックプレビュー）に置き、本文は結論と判断に絞る。

| § | 段階 | すること |
| --- | --- | --- |
| 1 | ブランチ | `main` から `feature/*` · `fix/*` · `chore/*` · `docs/*` を切る |
| 2 | 変更とコミット | 直しながら検査を回し、Conventional Commits でコミットする |
| 3 | 検証 | コミットした状態で `gates.sh` を回し直す（検証レポートの元）。画面が変わるなら撮る |
| 4 | PR | push して `gh pr create`。本文はテンプレートの節で、本文だけで判断できるように |
| 5 | アーティファクト | `scripts/artifact.py publish` で上げ、本文からリンクする |
| 6 | push のあと | CI を見る。コミットを足したら §3 · §5 をやり直す |

マージはしない（頼まれたときだけ）。Dependabot の PR は `dependabot-review-and-merge`、保守で作る PR
（セキュリティの修正 · 道具の版）は `maintenance`、リリースは `release` の手順に従う。

## 1. ブランチ

- `main` から切る。`main` へ直接コミットしない。名前は小文字の kebab-case（`CONTRIBUTING.md`「ブランチ命名」）。
- backend · frontend · 拡張機能にまたがる変更も 1 本のブランチ · 1 本の PR にする。
- worktree からでもよい。開発環境（`dev.sh up`）はスタックが同時に 1 つだけ。

## 2. 変更とコミット

触ったパスから `gates.sh`（`.claude/skills/maintenance/scripts/gates.sh`）の区分を選び、直しながら回す。

| 触ったもの | 区分 |
| --- | --- |
| `backend/**` | `backend`（Backup / CI も回る。migration を足したら手元でも `backup`） |
| `extension/**` · `frontend/**` · `packages/**` | `web`（拡張機能なら `bundle`、frontend なら `smoke` も） |
| 上のうち Backend / CI の契約テストが読むもの（拡張機能の `src/**/*.ts` · `tests/sync/fakeServer.mjs` · 統計の `Reactions.tsx` · `Effects.tsx` · `lobby.ts` · `timerClient.ts` · `roomIcons.tsx`） | `backend` も |
| `backend/openapi.json` · `backend/streamer/testdata/**`（拡張機能 · frontend が読む） | `web` も |
| ルートの `package.json` · `pnpm-lock.yaml` · `pnpm-workspace.yaml` · `turbo.json` · `oxlint.base.ts` · `.oxfmtrc.jsonc` | `web` |
| `compose*.yml` · `.env.*` | `compose nginx backend backup` |
| `nginx/**` | `nginx` |
| `infra/**` | `infra`（バックアップの chart · スクリプトなら `backup` も） |
| `.github/**` · シェルスクリプト · YAML | `repo` |
| Dockerfile | `docker` |

- どのファイルがどの CI を動かすかの正は `.github/AGENTS.md` の表（各ワークフローの `paths`）。迷ったらそこで引く。
- `smoke` は `web` と同じ実行で、`web` の後に回す（その場のビルドを叩く）。
- REST API を変えたら `spectacular` と `pnpm run api:generate` を回し、生成物もコミットする（ルート `AGENTS.md`「REST API の型連携」）。
- 同期のコアを変えたら、開発環境で `extension/tests/sync/live.mjs` を回す（`extension/AGENTS.md`）。配信の経路を
  変えたら k6（`loadtest/README.md`）も。結果は検証レポートに載せる。

コミット:

- Conventional Commits。どこを触ったかが分かるようスコープを付ける（`feat(extension): …` · `fix(backend): …`。
  文書だけなら `docs: …`）。要約は日本語。
- `git status` で意図しない変更を入れない。とくに `dev.sh up` の後に next dev が `frontend/AGENTS.md` へ足す
  ブロック、ゲートが書き換えた生成物、証跡のために撮った画像、作業用のファイル。マニュアル
  （`frontend/public/img/docs/`）やストア（`extension/store/`）の画像のように製品の一部であるものはコミットする。
- backend を触ると pre-commit（ruff · 整形）が走る。直されたら add し直してコミットする。

## 3. 検証

検証レポートに貼る結果は、**コミットした状態（作業ツリーがクリーン）で回したもの**にする。`summary.md` は
回し終えたときの HEAD と作業ツリーの状態を書き、`artifact.py` は本文のコミットが結び付ける head と違うと止まる。

```bash
W=<scratchpad>/pr                      # 作業用（リポジトリの外）
G="$W/gates-$(git rev-parse --short HEAD)-$(date +%H%M%S)"   # 回すたびに新しいディレクトリ（前のログと混ぜない）
GATES_LOG_DIR="$G" .claude/skills/maintenance/scripts/gates.sh backend web smoke
cat "$G/summary.md"
```

- FAIL を残したまま上げない。直してコミットし、回し直す。`SKIP` は通ったことにならない（CI で補う）。
- 画面が変わるなら撮る。撮り方はルート `AGENTS.md`「画面の確認とスクリーンショット」。拡張機能と公開サイトは
  ダーク固定なのでダークだけ、管理画面（Unfold）はライトとダーク。動きを見せたいときは playwright の
  `recordVideo`（webm）で録る。撮ったものは `$W` に置き、Markdown から `./` で指す。

## 4. PR を作る

```bash
git push -u origin <branch>
gh pr create --base main --title "<主なコミットと同じ形>" --body-file "$W/body.md"   # 途中なら --draft
```

本文は `.github/PULL_REQUEST_TEMPLATE.md` の節（これはなに？ · やったこと · テスト・動作確認 · その他・備考）で書く。
**本文だけで判断できるようにする。** アーティファクトは Feature preview（Pull Request Artifacts）を有効にした人にしか
見えず、上げてもタイムラインに出ない（通知も無い）。

- 本文に必ず書く: 変更の理由 · 本番への影響 · 出す順番と互換性（migrate は post-upgrade hook で新しい Pod が先に
  動く · 古い版の拡張機能）· 確認の結論の 1 行（「`gates.sh backend web smoke` がすべて PASS」「pytest 1474 passed」
  「live.mjs の OK 27 · FAIL 0」など）· 確かめていないこと。
- 画面が変わるなら、大事な画像を 1〜3 枚、アーティファクトに上げた URL で本文にも貼る。
- 「テスト・動作確認」にアーティファクトへのリンクを並べる（§5 の `artifact.py links`）。
- アーティファクトは PR が無いと上げられない。先に PR を作り、上げてから `gh pr edit <PR> --body-file` で本文を仕上げる。

## 5. アーティファクト

最初に一度だけ `gh extension install github/gh-pr-artifact`。上げるのは `scripts/artifact.py` で行う。

```bash
S=.claude/skills/open-pull-request/scripts/artifact.py
python3 "$S" publish <PR> スクリーンショット "$W/screenshots.md"   # ./ の画像 · 動画を添付して上げる
python3 "$S" links <PR>                                          # 本文に貼るリンクの行
python3 "$S" retag <PR> [名前...]                                # 中身はそのまま、版を今の head に結び付ける
```

`publish` は Markdown の `./` から始まる画像 · 動画を添付し（フェンス · インラインコード · HTML コメントの中は除く。
字下げだけのコードブロックは見分けないので、コードはフェンスで書く）、`<img src>` や HTML の中の参照も含めて URL を埋め、
最後に `{"artifact": <URL>, "assets": {"./x.png": "https://github.com/user-attachments/assets/<id>"}}` を出す。
本文に貼る画像はこの URL を使う。1 回の publish で版が 2 つできる（1 つ目は URL を埋める前のもの）。

上げる前に止まるもの: `./` の画像 · 動画でない相対 · 絶対パスのリンク先、`<video>`、前後が空行の段落に単独でない動画、
無いファイル、本文のコミット（summary.md の行）と結び付けるコミットの食い違い、未コミットの変更ありの summary.md、
手元の HEAD と PR の head の食い違い（先に push する）。`retag` は、本文のコミットが head と違うもの（古い検証レポート）は
結び付け直さない。

### 何を上げるか

名前は下の 3 つに固定する（同じ名前で上げ直すと同じアーティファクトの新しい版になる）。

| 名前 | いつ | 中身 |
| --- | --- | --- |
| スクリーンショット | 画面が変わる（frontend · 拡張機能の UI · 管理画面 · OGP · マニュアルやストアの画像） | 画面ごとの画像 · 前後の比較 · 操作の動画 · 撮っていないもの |
| 検証レポート | コードを変えた PR（文書だけの PR は要らない） | gates.sh の表 · テストの件数 · 追加の確認（同期 · 負荷試験 · migration）· CI に任せたもの · 確かめていないこと |
| 契約の変更 | ルート `AGENTS.md`「公開インターフェース」を変える | 前後の表 · フレームや API の例 · シーケンス図 · 古い版との互換と出す順番 |

型はどれも Markdown（generic）。HTML（`embedded_html`）は使わない: 閲覧する人が「プレビュー」を押すまで
ソースが出るうえ、sandbox の中で `<script>` が動かず、外部の画像 · CSS · フォントも読めない（画像は `data:` だけ）。
JS で描くレポート（k6 の web dashboard · テストランナーの HTML など）は空白になる。

### スクリーンショット

```markdown
コミット `<sha>` · `dev.sh up` の開発環境（Storybook は :6006 / :6007）· データは架空

## <画面>

<見てほしいところを 1 行>

| PC | iPhone 15（WebKit） | Pixel 7（Chromium） |
| --- | --- | --- |
| ![PC](./top-pc.png) | ![iPhone](./top-iphone.png) | ![Pixel](./top-pixel.png) |

## 前後

| 前（main） | 後 |
| --- | --- |
| ![前](./before.png) | ![後](./after.png) |

## 操作

![長押しで消す](./hold-to-delete.webm)

## 撮っていないもの

- iOS Safari の実機（WebKit は Linux 版）· dアニメストア / DMM TV の実ページ
```

- 管理画面は列を `| | ライト | ダーク |` にする。前の画像は、変える前に撮っておくか、`git show origin/main:<path>`
  （コミット済みの画像）で取る。
- 動画は `![説明](./x.webm)` を**単独の段落**に書く（プレーヤーになる。`<video>` タグは使えない。動画に alt は付かない）。
- 幅や配置を指定したいときだけ `<img src="./x.png" width="360" alt="…">` を使う（HTML の中でもよい）。

### 検証レポート

```markdown
<§3 の summary.md をそのまま（コミット · 作業ツリー · 区分 · 検査の表）>

## テスト

- backend pytest: N passed（`NN-backend_pytest.log` の末尾）
- 拡張機能 node --test: N pass

## 追加の確認

<したものだけ。同期の実地確認（live.mjs の OK / FAIL の行）· 負荷試験（条件と指標の表。k6 の閾値と判定、
loadtest/results/summary.json から）· migration（sqlmigrate の SQL と、戻せることの確認）· 手で確かめたこと>

## CI に任せたもの

- SKIP した検査（理由）· CodeQL · イメージの起動（Backend / Build · Frontend / Build）

## 確かめていないこと

- …
```

- ログは全体を貼らない（公開リポジトリ）。表と、要る行だけ。

### 契約の変更

````markdown
| 契約 | 前 | 後 | 古い版の拡張機能 |
| --- | --- | --- | --- |
| WebSocket `video_operation` | … | … | … |

## 例

```json
{ "type": "…" }
```

## 流れ

```mermaid
sequenceDiagram
  拡張機能->>Django: …
```

## 揃えたファイル · 出す順番

- `backend/streamer/format.py` ⇔ `extension/src/domain/protocol.ts`（突き合わせるテスト: …）
````

### 書くときの約束

- 名前に使えるのは文字 · 数字 · 空白 · `.` · `-` · `_`（文字か数字で始めて終える。231 文字まで）。括弧 · `·` · `/` ·
  `:` は使えない。型は後から変えられない。
- 版は上げたときのコミット（既定は PR の head）に結び付く。push すると、head に結び付いた版の無いアーティファクトは
  既定の一覧から外れる（画面では Outdated）。
- `gh pr-artifact edit` を直接使うときは `--commit <head の OID>` を付ける。省くと、ヘルプの説明と違って新しい版の
  結び付きが外れ、既定の一覧に直す前の版が出る。
- リンクは絶対 URL で書く（`./AGENTS.md` のような相対リンクは解決されない）。`style` 属性は消える。表 · `<details>` ·
  `> [!NOTE]` · mermaid は使える。
- 添付は 1 回に 50 個まで、画像は 10 MB、動画は 100 MB まで（プランによってはもっと小さい）。数 MB の表のような
  大きい本文は 503 が返ることがある（その版は保存されている）。
- 公開リポジトリなので、誰でも見られる前提で書く。秘密 · 個人情報を載せない。データは架空にする。
- 削除（`gh pr-artifact delete`）は戻せない。添付した画像の URL は消えずに残る。

## 6. push のあと

- `gh pr checks <PR> --watch` で CI を見る。落ちたら直してコミットし、push する。
- push したら、アーティファクトをすべて今の head に合わせる:
  - 検証レポート: §3 を回し直して上げ直す。
  - スクリーンショット · 契約の変更: 中身が変わったら作り直して上げ直し、本文の画像の URL も替える
    （`gh pr edit <PR> --body-file`）。変わらなければ `artifact.py retag <PR> <名前>`。
- draft にしていたら、そろったところで `gh pr ready <PR>`。
