#!/usr/bin/env python3
"""PR のアーティファクト（GitHub の pull request artifacts）を gh pr-artifact で上げる補助。

  artifact.py publish <PR> <名前> <file.md> [--commit OID|--no-commit]
      Markdown の中のローカルの画像 · 動画（./ から始まる相対パス）を拾って --attach し、
      <名前> のアーティファクトとして publish する（同じ名前なら新しい版になる）。最後に
      アーティファクトの URL と、ファイル → https://github.com/user-attachments/assets/<id> の対応を JSON で出す。
  artifact.py links <PR>
      PR のアーティファクトを、本文に貼る Markdown のリンクの行で出す。

gh pr-artifact が書き換えるのは Markdown の画像記法とリンクだけで、<img src="./x.png"> の中のパスは
残り、画像は本文の末尾に足される。ここでは <img> を一時的に画像記法にして上げ、置き換わった URL を
元のタグへ戻して edit する（幅の指定を残すため）。動画は ![説明](./x.webm) を単独の段落に書く
（プレーヤーになる。<video> タグは使えない）。
"""

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

MEDIA = r"[^\s)\"'<>]+\.(?:png|jpe?g|gif|webp|svg|mp4|mov|webm)"
MD_REF = re.compile(r"(\]\()(\./" + MEDIA + r")(\))", re.IGNORECASE)  # ![alt](./x) と [text](./x)
IMG_TAG = re.compile(r"<img\s[^>]*?\bsrc=[\"'](\./" + MEDIA + r")[\"'][^>]*>", re.IGNORECASE)
FENCE = re.compile(r"^(```|~~~).*?^\1", re.MULTILINE | re.DOTALL)
ASSET = re.compile(r"https://github\.com/user-attachments/assets/[0-9a-f-]{36}")


# git と gh はこのスクリプトがあるチェックアウトで呼ぶ（Markdown は scratchpad に置いてよい）
ROOT = subprocess.run(
    ["git", "-C", str(Path(__file__).resolve().parent), "rev-parse", "--show-toplevel"],
    capture_output=True,
    text=True,
    check=True,
).stdout.strip()


def run(*args, cwd=ROOT):
    r = subprocess.run(args, capture_output=True, text=True, cwd=cwd)
    if r.returncode != 0:
        sys.exit(f"{' '.join(args[:3])} ...: {r.stderr.strip() or r.stdout.strip()}")
    return r.stdout


def repo_args(repo):
    return ["-R", repo] if repo else []


def outside_fences(text):
    """コードフェンスの中を空白に置き換えた写し（位置は保つ）。フェンスの中のパスは添付しない。"""
    return FENCE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)


def find_artifact(pr, name, repo):
    me = json.loads(run("gh", "api", "user"))["login"]
    arts = json.loads(
        run(
            "gh",
            "pr-artifact",
            "list",
            str(pr),
            *repo_args(repo),
            "--commit",
            "all",
            "--json",
            "number,name,creator,url",
        )
    )
    mine = [a for a in arts if a["name"] == name and (a.get("creator") or {}).get("login") == me]
    if len(mine) != 1:
        sys.exit(f"アーティファクト「{name}」が見つからない（{len(mine)} 件）")
    return mine[0]


def check_commit(pr, repo, commit, no_commit):
    """版を結び付けるコミットを返す（--no-commit なら None）。"""
    if no_commit:
        return None
    if commit:
        return commit
    head = json.loads(run("gh", "pr", "view", str(pr), *repo_args(repo), "--json", "headRefOid"))["headRefOid"]
    local = run("git", "rev-parse", "HEAD").strip()
    dirty = run("git", "status", "--porcelain").strip()
    if head != local:
        sys.exit(
            f"PR の head（{head[:7]}）と手元の HEAD（{local[:7]}）が違う。push してから上げるか、"
            "撮ったコミットを --commit で渡す"
        )
    if dirty:
        print("注意: 作業ツリーに未コミットの変更がある（版は head のコミットに結び付く）", file=sys.stderr)
    return head


def publish(a):
    md_path = Path(a.file).resolve()
    base = md_path.parent
    text = md_path.read_text()
    oid = check_commit(a.pr, a.repo, a.commit, a.no_commit)

    scan = outside_fences(text)
    tags = [(m.start(), m.end(), m.group(0), m.group(1)) for m in IMG_TAG.finditer(scan)]
    # <img> を ![IMGTOKEN-k](./x) に置き換えた上げる用の本文
    upload, last = [], 0
    for k, (s, e, _, src) in enumerate(tags):
        upload.append(text[last:s])
        upload.append(f"![IMGTOKEN-{k}]({src})")
        last = e
    upload.append(text[last:])
    upload = "".join(upload)

    refs = [m.group(2) for m in MD_REF.finditer(outside_fences(upload))]
    files = list(dict.fromkeys(refs))
    missing = [f for f in files if not (base / f).is_file()]
    if missing:
        sys.exit(f"ファイルが無い: {', '.join(missing)}")
    if len(files) > 50:
        sys.exit(f"添付は 1 回に 50 個まで（{len(files)} 個）。アーティファクトを分ける")

    with tempfile.NamedTemporaryFile("w", suffix=".md", dir=base, prefix=".artifact-", delete=False) as f:
        f.write(upload)
        tmp = Path(f.name)
    try:
        cmd = ["gh", "pr-artifact", "publish", str(a.pr), *repo_args(a.repo), "--name", a.name, "--body-file", tmp.name]
        cmd += ["--commit", oid or ""]  # 空文字はコミットに結び付けない
        for f in files:
            cmd += ["--attach", f]
        print(run(*cmd, cwd=base).strip(), file=sys.stderr)
    finally:
        tmp.unlink(missing_ok=True)

    art = find_artifact(a.pr, a.name, a.repo)
    body = json.loads(
        run("gh", "pr-artifact", "view", str(a.pr), str(art["number"]), *repo_args(a.repo), "--json", "body")
    )["body"]
    if tags:
        for k, (_, _, tag, src) in enumerate(tags):
            m = re.search(rf"!\[IMGTOKEN-{k}\]\(({ASSET.pattern})\)", body)
            if not m:
                sys.exit(f"<img> の {src} が置き換わっていない")
            body = body.replace(m.group(0), tag.replace(src, m.group(1)), 1)
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
            f.write(body)
            fixed = Path(f.name)
        try:
            run(
                "gh",
                "pr-artifact",
                "edit",
                str(a.pr),
                str(art["number"]),
                *repo_args(a.repo),
                "--body-file",
                str(fixed),
                # edit は --commit を省くと、ヘルプの説明と違って新しい版の結び付きを外す（null になる）。
                # 既定の一覧は head に結び付いた版を出すので、外れると直す前の版が表に出る
                *(["--commit", oid] if oid else []),
            )
        finally:
            fixed.unlink(missing_ok=True)

    # 元の本文にあった URL を除いた新しい URL の並びが、本文での参照（画像記法 · リンク · <img>）の並びに対応する
    before = set(ASSET.findall(text))
    urls = [u for u in dict.fromkeys(ASSET.findall(body)) if u not in before]
    hits = [(m.start(), m.group(2)) for m in MD_REF.finditer(scan)] + [(s, src) for s, _, _, src in tags]
    seq = list(dict.fromkeys(src for _, src in sorted(hits)))
    if len(urls) != len(seq) or re.search(r"\]\(\./|src=[\"']\./", body):
        sys.exit(f"添付の対応が取れない（参照 {len(seq)} · URL {len(urls)}）。本文を gh pr-artifact view で確かめる")
    print(
        json.dumps(
            {"artifact": art["url"], "name": a.name, "assets": dict(zip(seq, urls, strict=True))},
            ensure_ascii=False,
            indent=2,
        )
    )


def links(a):
    arts = json.loads(
        run("gh", "pr-artifact", "list", str(a.pr), *repo_args(a.repo), "--commit", "all", "--json", "number,name,url")
    )
    for art in sorted(arts, key=lambda x: x["number"]):
        print(f"- [{art['name']}]({art['url']})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("-R", "--repo", help="OWNER/REPO（省略時はカレントのリポジトリ）")
    sub = p.add_subparsers(dest="cmd", required=True)
    pp = sub.add_parser("publish")
    pp.add_argument("pr", type=int)
    pp.add_argument("name")
    pp.add_argument("file")
    g = pp.add_mutually_exclusive_group()
    g.add_argument("--commit", help="結び付けるコミット（40 桁）。省略時は PR の head（手元の HEAD と一致を確かめる）")
    g.add_argument("--no-commit", action="store_true", help="コミットに結び付けない（新規のときだけ効く）")
    pl = sub.add_parser("links")
    pl.add_argument("pr", type=int)
    a = p.parse_args()
    if not a.repo:
        a.repo = run("gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner").strip()
    {"publish": publish, "links": links}[a.cmd](a)


if __name__ == "__main__":
    main()
