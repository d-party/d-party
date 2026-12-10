---
name: develop
description: Bring up the whole d-party dev environment from the current checkout (a git worktree works too) - pnpm install, the docker compose stack (nginx · django uvicorn --reload · next dev · postgres · redis) with a freshly built backend image, migrate and collectstatic, the Chrome extension's rspack watch build, and both Storybooks (extension :6006 · frontend :6007) - then check that every piece answers (pages, health API, admin static files, the lobby DOM contract, the WebSocket upgrade, the extension's dist, the Storybooks). Asks before taking the stack over from another checkout. Use when asked to start, boot or bring up the dev environment or the app ("develop", 開発環境を起動), or when a change has to be seen on the running stack.
---

# Develop (d-party)

いまのチェックアウト（worktree でもよい）のコードで開発環境を立ち上げ、全部が応答するところまで
確かめる。手順は `scripts/dev.sh`（以下 `dev.sh`）にまとめてある。

| 部品 | どこで動くか | 変更の反映 |
| --- | --- | --- |
| django（uvicorn の reload）· frontend（next dev） | compose。ソースはこのチェックアウトを bind mount | 保存すれば自動で読み直す |
| nginx · postgres · redis | compose | — |
| 拡張機能 | ホストの `rspack --watch` → `extension/dist/` | 保存で再ビルド。`chrome://extensions` で再読み込みする |
| Storybook | ホストの `storybook dev`。拡張機能は `:6006`、frontend は `:6007` | 保存すれば自動で読み直す |

## 1. 起動する

```bash
.claude/skills/develop/scripts/dev.sh up
```

初回（worktree で初めて起動するときも）は django のイメージの build と frontend の install で
数分かかる。`run_in_background` で起動し、完了の通知を待つ。何度走らせてもよい（動いているものは
そのまま使う）。

| 終了コード | 意味 | 次 |
| --- | --- | --- |
| 0 | 準備完了 | §2 |
| 1 | どこかが落ちた | 表の FAIL と、出力された末尾のログを読む（§3） |
| 3 | 別のチェックアウトのスタックが動いている | 下 |

**3 のときは勝手に切り替えない。** compose.yml の `container_name` が固定なので、スタックは同時に
1 つしか動かせない。向こうは別の作業（ほかの worktree やセッション）の途中かもしれない。
出力に出たディレクトリを添えて `AskUserQuestion` で聞く。

- **切り替える** → `dev.sh up --switch`。向こうを `docker compose down` する。DB のデータと
  node_modules のボリュームは残るので、向こうで `up` し直せば元に戻る
- **向こうのスタックを使う** → 起動しない。backend と frontend がこのチェックアウトのコードでは
  動いていないことを伝える

## 2. 報告する

`dev.sh` の表と、最後に出る案内（URL · 拡張機能を読み込むパス · Storybook · ログの在りか）を伝える。

- 拡張機能は `chrome://extensions` →「デベロッパーモード」→「パッケージ化されていない拡張機能を
  読み込む」で `<チェックアウト>/extension/dist` を選ぶ。worktree ごとにパスが違うので、
  切り替えたら読み込み直す。
- dアニメストアのページから localhost の backend へつなぐには、
  `chrome://flags/#block-insecure-private-network-requests` を Disabled にする（一度だけ）。
- 「管理画面のユーザーがいない」と出たら、ユーザー自身に
  `! docker compose exec django python manage.py createsuperuser` を打ってもらう
  （パスワードを会話に通さない）。

## 3. 知っておくこと

- **DB はチェックアウトごと**（`./postgres/data19` が各チェックアウトの下にある）。worktree で
  初めて起動すると、空の DB から始まる。中身は postgres の uid の所有なので、worktree を消す前に
  `dev.sh down` し、DB も要らなければ
  `docker run --rm -v "$PWD/postgres:/p" postgres:19 rm -rf /p/data19` で消す。
- django のイメージのタグ `backend-django` はチェックアウト間で共有している。`up` は毎回 build
  するので、起動したチェックアウトの依存で動く。
- compose はボリュームのマウント先や生成物（`backend/static` · `frontend/.next` · `.turbo` ·
  `frontend/next-env.d.ts`）を、無ければ root の所有で作る。`up` は先に作っておき、root のものが
  残っていれば持ち主に戻す（`status` の `host paths owner` で分かる）。
- 確認だけ: `dev.sh status`。止める: `dev.sh down`（watch と Storybook を止めてコンテナを消す。
  データは残る）。
- ログ: `docker compose logs -f django frontend`。`dev.sh` の各段階 · 拡張機能の watch · Storybook のログは
  `<git dir>/d-party-dev/` にある（失敗した段階は表にパスが出る）。
- よくある失敗:
  - `compose up` が frontend の healthcheck で時間切れ → 初回の install が遅いだけのことが多い。
    もう一度 `up` する
  - 80 · 8000 · 5432 · 6379 番が使われている → compose の外でそのポートを使うプロセスを止める
  - `extension: watch` が FAIL → コンパイルエラー。watch は残しているので、直して保存すれば
    再ビルドされる
  - `storybook: start` が FAIL → 6006 · 6007 番が使われている（別のチェックアウトの Storybook や
    `http.server` など）か、設定 · story のエラー。表に出たログを読む。compose のスタックは動いている
- `next dev` は `frontend/AGENTS.md` の末尾に `<!-- BEGIN:nextjs-agent-upgrade -->` の英語の
  ブロックを書き足すことがある。自分の変更ではないので、起動した後にコミットするときは
  `git diff frontend/AGENTS.md` を見て、そのブロックだけなら `git checkout frontend/AGENTS.md` で
  戻してからステージする（`git add -A` で混ざりやすい）。
- Storybook の番号はチェックアウト間で共通。別のチェックアウトのものが残っていたら、向こうで
  `dev.sh down` して止める。
- dアニメストア上の動作は有料の実ページでしか確かめられない。この skill が確かめるのは、
  拡張機能のつなぐ先（WebSocket · REST · ロビー）が応答するところまで。
