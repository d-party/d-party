---
name: open-pull-request
description: Open a pull request on d-party the house way - branch from main with the naming rules, run gates.sh for the areas touched, commit (Conventional Commits with a scope, in Japanese), push, write a PR body from the template that stands on its own, and publish the evidence as GitHub pull request artifacts (スクリーンショット with images and videos for screen changes, 検証レポート built from gates.sh's summary.md, 契約の変更 for public interfaces) with scripts/artifact.py, link them from the body, and republish them after every push. Use when asked to open, create or send a PR ("PR を作って", "PR を出して", "プルリクにして"), to add screenshots, a verification report or other evidence to a PR (new or existing), or to bring a PR's artifacts and body up to date after new commits. Not for Dependabot PRs (dependabot-review-and-merge) or releases (release).
---

# Open pull request (d-party)

変更を `main` への PR にするまでの手順。証跡（スクリーンショット · 検証の結果 · 契約の変更）は
**PR のアーティファクト**（GitHub の [pull request artifacts](https://docs.github.com/ja/pull-requests/reference/pull-request-artifacts)。
パブリックプレビュー）に置き、本文は結論と判断に絞る。

| § | 段階 | すること |
| --- | --- | --- |
| 1 | ブランチ | `main` から `feature/*` · `fix/*` · `chore/*` · `docs/*` を切る |
| 2 | 検査 | 触った区分の `gates.sh` を回し、画面が変わるなら撮る |
| 3 | コミット | Conventional Commits（スコープ付き、日本語） |
| 4 | PR | push して `gh pr create`。本文はテンプレートの節で、本文だけで判断できるように |
| 5 | アーティファクト | `scripts/artifact.py publish` で上げ、本文からリンクする |
| 6 | push のあと | CI を見る。コミットを足したらアーティファクトを上げ直し、本文も直す |

マージはしない（頼まれたときだけ）。

## 1. ブランチ

- `main` から切る。`main` へ直接コミットしない。名前は小文字の kebab-case（`CONTRIBUTING.md`「ブランチ命名」）。
- backend · frontend · 拡張機能にまたがる変更も 1 本のブランチ · 1 本の PR にする。
- worktree からでもよい。開発環境（`dev.sh up`）はスタックが同時に 1 つだけ。

## 2. 検査

触ったパスから `gates.sh`（`.claude/skills/maintenance/scripts/gates.sh`）の区分を選ぶ。結果の表は
`$GATES_LOG_DIR/summary.md` にも Markdown で出る（§5 の検証レポートに貼る）。

| 触ったもの | 区分 |
| --- | --- |
| `backend/**` | `backend` |
| `extension/**` · `frontend/**` · `packages/**` | `web`（拡張機能なら `bundle`、frontend なら `smoke` も） |
| ルート `AGENTS.md`「公開インターフェース」の契約 | `backend web`（backend の契約テストは拡張機能のファイルも読む） |
| `compose*.yml` · `.env.*` | `compose` |
| `nginx/**` | `nginx` |
| `infra/**` | `infra`（バックアップの chart · スクリプトなら `backup` も） |
| `.github/**` · シェルスクリプト · YAML | `repo` |
| Dockerfile | `docker` |

```bash
W=<scratchpad>/pr          # 作業用（リポジトリの外）
GATES_LOG_DIR="$W/gates" .claude/skills/maintenance/scripts/gates.sh backend web
```

- REST API を変えたら `spectacular` と `pnpm run api:generate` を回し、生成物もコミットする（ルート `AGENTS.md`「REST API の型連携」）。
- 同期のコアを変えたら、開発環境で `extension/tests/sync/live.mjs` を回す（`extension/AGENTS.md`）。配信の経路を
  変えたら k6（`loadtest/README.md`）も。結果は検証レポートに載せる。
- 画面が変わるなら撮る。撮り方はルート `AGENTS.md`「画面の確認とスクリーンショット」。拡張機能と公開サイトは
  ダーク固定なのでダークだけ、管理画面（Unfold）はライトとダーク。動きを見せたいときは playwright の
  `recordVideo`（webm）で録る。画像はコミットしない。

## 3. コミット

- Conventional Commits にスコープを付ける（`feat(extension): …` · `fix(backend): …` · `docs: …` · `ci: …`）。要約は日本語。
- `git status` で意図しない変更を入れない。とくに `dev.sh up` の後に next dev が `frontend/AGENTS.md` へ足す
  ブロック、撮った画像、作業用のファイル。
- backend を触ると pre-commit（ruff · 整形）が走る。直されたら add し直してコミットする。

## 4. PR を作る

```bash
git push -u origin <branch>
gh pr create --base main --title "<主なコミットと同じ形>" --body-file "$W/body.md"   # 途中なら --draft
```

本文は `.github/PULL_REQUEST_TEMPLATE.md` の節（これはなに？ · やったこと · テスト・動作確認 · その他・備考）で書く。
**本文だけで判断できるようにする。** アーティファクトは Feature preview（Pull Request Artifacts）を有効にした人にしか
見えず、上げてもタイムラインに出ない（通知も無い）。

- 本文に必ず書く: 変更の理由 · 本番への影響 · 出す順番と互換性（migrate は post-upgrade hook で新しい Pod が先に
  動く · 古い版の拡張機能）· 確認の結論の 1 行（「`gates.sh backend web` がすべて PASS」「pytest 1474 passed」
  「live.mjs 27/27 OK」など）· 確かめていないこと。
- 画面が変わるなら、大事な画像を 1〜3 枚、アーティファクトに上げた URL で本文にも貼る。
- 「テスト・動作確認」にアーティファクトへのリンクを並べる（§5 の `artifact.py links`）。
- 本文の生成は PR を作った後でもよい（アーティファクトは PR が無いと上げられないので、先に PR を作り、
  上げてから `gh pr edit <PR> --body-file` で直す）。

## 5. アーティファクト

最初に一度だけ `gh extension install github/gh-pr-artifact`。上げるのは `scripts/artifact.py` で行う。

```bash
S=.claude/skills/open-pull-request/scripts/artifact.py
python3 "$S" publish <PR> スクリーンショット "$W/screenshots.md"   # Markdown の ./ の画像 · 動画を添付して上げる
python3 "$S" links <PR>                                          # 本文に貼るリンクの行
```

`publish` は、Markdown の `./` から始まる画像 · 動画を `--attach` して上げ、`<img src="./x.png">` の URL も埋め、
最後に `{"artifact": <URL>, "assets": {"./x.png": "https://github.com/user-attachments/assets/<id>"}}` を出す。
本文に貼る画像はこの URL を使う。手元の HEAD が PR の head と違うと止まる（先に push する）。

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

- 管理画面は列を `| | ライト | ダーク |` にする。前の画像は `git show origin/main:<path>` か、origin/main の
  worktree の Storybook で撮る。
- 動画は `![説明](./x.webm)` を**単独の段落**に書く（プレーヤーになる。`<video>` タグは使えない。動画に alt は付かない）。
- 幅を指定したいときだけ `<img src="./x.png" width="360" alt="…">` を使う。

### 検証レポート

```markdown
<$GATES_LOG_DIR/summary.md をそのまま（コミット · 作業ツリー · 区分 · 検査の表）>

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

<details><summary>FAIL したログの末尾</summary>

…

</details>
```

- FAIL を残したまま上げない。直してから回し直す（直せないものは理由を書く）。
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

- 名前に使えるのは文字 · 数字 · 空白 · `.` · `-` · `_`。括弧 · `·` · `/` · `:` は使えない（231 文字まで）。型は後から変えられない。
- 版は上げたときの PR の head に結び付く。push すると既定の一覧から外れる（画面では Outdated）ので、中身が変わったら
  同じ名前で上げ直す。
- `gh pr-artifact edit` を直接使うときは `--commit <head の OID>` を付ける。省くと、ヘルプの説明と違って新しい版の
  結び付きが外れ、既定の一覧に直す前の版が出る。
- リンクは絶対 URL で書く（`./AGENTS.md` のような相対リンクは解決されない）。`style` 属性は消える。表 · `<details>` ·
  `> [!NOTE]` · mermaid は使える。
- 添付は 1 回に 50 個まで、画像は 10 MB、動画は 100 MB まで（プランによってはもっと小さい）。数 MB の表のような
  大きい本文は 503 が返ることがある（その版は保存されている）。
- 公開リポジトリなので、誰でも見られる前提で書く。秘密 · 個人情報を載せない。データは架空にする。
- 削除（`gh pr-artifact delete`）は戻せない。添付した画像の URL は消えずに残る。

## 6. push のあと

- `gh pr checks <PR> --watch` で CI を見る。落ちたら直して push する。
- コミットを足したら、検査を回し直して検証レポートを上げ直す。画面が変わったらスクリーンショットも上げ直し、
  本文の画像の URL を替える（`gh pr edit <PR> --body-file`）。
- draft にしていたら、そろったところで `gh pr ready <PR>`。
