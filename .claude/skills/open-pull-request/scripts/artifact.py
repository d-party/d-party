#!/usr/bin/env python3
"""PR のアーティファクト（GitHub の pull request artifacts）を gh pr-artifact で扱う補助。

  artifact.py publish <PR> <名前> <file.md> [--commit OID | --no-commit]
      Markdown の中の ./ から始まる画像 · 動画を添付して、<名前> のアーティファクトとして上げる
      （同じ名前なら新しい版）。最後にアーティファクトの URL と、ファイル → 添付の URL の対応を JSON で出す。
  artifact.py retag <PR> [<名前>...]
      自分のアーティファクトのうち、最新の版が PR の head に結び付いていないものを、中身はそのまま
      head に結び付け直す（push の後、中身が変わらないもの）。
  artifact.py links <PR>
      PR のアーティファクトを、本文に貼る Markdown のリンクの行で出す。

gh pr-artifact が添付の URL に書き換えるのは Markdown の画像記法 · リンク · 参照定義だけで、<img src> や
HTML のブロックの中のパスは残し、その添付を本文の末尾に足す。ここでは添付ごとに alt を ATTACH-<k> にして
上げ、末尾に足されたものの URL を元の位置へ戻してから、同じコミットを指定して edit する。
"""

import argparse
import difflib
import json
import re
import subprocess
import sys
import tempfile
import urllib.parse
from pathlib import Path

IMAGE_EXT = ("png", "jpg", "jpeg", "gif", "webp", "svg")
VIDEO_EXT = ("mp4", "mov", "webm")
EXT = "|".join(IMAGE_EXT + VIDEO_EXT)
ANGLE = re.compile(rf"<(\./[^<>\n]+?\.(?:{EXT}))>", re.IGNORECASE)  # ![a](<./my shot.png>)
PLAIN = re.compile(rf"(?<![<\w./])(\./[^\s()\"'<>\[\]]+?\.(?:{EXT}))(?![\w.])", re.IGNORECASE)
RELATIVE_LINK = re.compile(r"(?:\]\(\s*|\]:\s*|\b(?:href|src)=[\"'])(<[^>\n]*>|\.{1,2}/[^)\s\"'>]*)")
VIDEO_TAG = re.compile(r"<video\b", re.IGNORECASE)
REPORT_COMMIT = re.compile(r"コミット: `([0-9a-f]{40})`")
REPORT_DIRTY = "作業ツリー: 未コミットの変更あり"
ASSET = re.compile(r"https://github\.com/user-attachments/assets/[0-9a-f-]{36}")
APPENDED = re.compile(rf"\n*!\[ATTACH-(\d+)\]\(({ASSET.pattern})\)\n*")
FENCE_OPEN = re.compile(r"^[ \t]*(`{3,}|~{3,})")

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


def blank(s):
    return re.sub(r"[^\n]", " ", s)


def mask_code(text):
    """コード（フェンス · インラインコード）と HTML コメントを空白に置き換えた写し（位置は保つ）。
    この中のパスは添付しないし、gh も書き換えない。字下げだけのコードブロックは見分けない。"""
    out, fence = [], None
    for line in text.split("\n"):
        m = FENCE_OPEN.match(line)
        if fence:
            out.append(blank(line))
            if (
                m
                and m.group(1)[0] == fence[0]
                and len(m.group(1)) >= len(fence)
                and not line.strip()[len(m.group(1)) :]
            ):
                fence = None
            continue
        if m:
            fence = m.group(1)
            out.append(blank(line))
            continue
        out.append(line)
    masked = "\n".join(out)  # 閉じていないフェンスは末尾まで
    masked = re.sub(r"<!--.*?-->", lambda m: blank(m.group(0)), masked, flags=re.DOTALL)
    return re.sub(r"(`+)(?!`)(.+?)(?<!`)\1(?!`)", lambda m: blank(m.group(0)), masked)


def local_refs(text):
    """コードの外にある ./ の画像 · 動画を、書かれた形（%20 や <> の中身もそのまま）と位置で返す。"""
    masked = mask_code(text)
    hits = [(m.start(1), m.group(1)) for m in ANGLE.finditer(masked)]
    taken = {s for s, _ in hits}
    hits += [(m.start(1), m.group(1)) for m in PLAIN.finditer(masked) if m.start(1) not in taken]
    return sorted(hits)


def is_video(path):
    return path.rsplit(".", 1)[-1].lower() in VIDEO_EXT


def preflight(text, base, oid):
    """上げる前に止めるもの。上げてから気づくと、壊れた版が残る。"""
    masked = mask_code(text)
    errors = []
    for m in RELATIVE_LINK.finditer(masked):
        target = m.group(1).strip("<>")
        if not target.startswith(("./", "../")):
            continue
        if target.startswith("../") or not re.search(rf"\.(?:{EXT})$", target, re.IGNORECASE):
            errors.append(f"相対リンク {target} は解決されない（絶対 URL にする。添付は ./ の画像 · 動画だけ）")
    if VIDEO_TAG.search(masked):
        errors.append("<video> タグは使えない。動画は ![説明](./x.webm) を単独の段落に書く")
    files = list(dict.fromkeys(p for _, p in local_refs(text)))
    for p in files:
        if not (base / urllib.parse.unquote(p)).is_file():
            errors.append(f"ファイルが無い: {p}")
        if is_video(p):
            alone = re.compile(rf"^!\[[^\]\n]*\]\(<?{re.escape(p)}>?\)[ \t]*$", re.MULTILINE)
            if not alone.search(masked):
                errors.append(f"動画 {p} は ![説明]({p}) だけの段落に書く（プレーヤーになる）")
    if len(files) > 50:
        errors.append(f"添付は 1 回に 50 個まで（{len(files)} 個）。アーティファクトを分ける")
    for sha in REPORT_COMMIT.findall(text):  # バッククォートの中なので、消す前の本文で見る
        if oid and sha != oid:
            errors.append(
                f"本文のコミット {sha[:7]} が結び付けるコミット {oid[:7]} と違う"
                "（コミットして push してから検査を回し直し、その summary.md を貼る）"
            )
    if REPORT_DIRTY in text:
        errors.append("検査を作業ツリーがクリーンな状態で回し直す（summary.md が未コミットの変更ありと言っている）")
    if errors:
        sys.exit("上げる前に直す:\n- " + "\n- ".join(dict.fromkeys(errors)))
    return files


def my_artifacts(pr, repo):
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
    return [a for a in arts if (a.get("creator") or {}).get("login") == me]


def find_artifact(pr, name, repo):
    mine = [a for a in my_artifacts(pr, repo) if a["name"] == name]
    if len(mine) != 1:
        sys.exit(f"アーティファクト「{name}」が見つからない（{len(mine)} 件）")
    return mine[0]


def pr_head(pr, repo):
    return json.loads(run("gh", "pr", "view", str(pr), *repo_args(repo), "--json", "headRefOid"))["headRefOid"]


def target_commit(a):
    """版を結び付けるコミット（--no-commit なら None）。既定は PR の head で、手元の HEAD と同じであること。"""
    if a.no_commit:
        return None
    if a.commit:
        return a.commit
    head = pr_head(a.pr, a.repo)
    local = run("git", "rev-parse", "HEAD").strip()
    if head != local:
        sys.exit(f"PR の head（{head[:7]}）と手元の HEAD（{local[:7]}）が違う。push してから上げるか、--commit で渡す")
    if run("git", "status", "--porcelain").strip():
        print("注意: 作業ツリーに未コミットの変更がある（版は head のコミットに結び付く）", file=sys.stderr)
    return head


def edit_body(pr, number, repo, body, oid):
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
        f.write(body)
        path = Path(f.name)
    try:
        # edit は --commit を省くと、ヘルプの説明と違って新しい版の結び付きを外す（null になる）。
        # 既定の一覧は head に結び付いた版を出すので、外れると直す前の版が表に出る
        commit = ["--commit", oid] if oid else []
        run("gh", "pr-artifact", "edit", str(pr), str(number), *repo_args(repo), "--body-file", str(path), *commit)
    finally:
        path.unlink(missing_ok=True)


def mapping(text, body, files):
    """行の対応から、ファイル → 添付の URL を引く（gh は行の並びを変えない）。"""
    found = {}
    old, new = text.split("\n"), body.split("\n")
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes():
        if op != "replace" or i2 - i1 != j2 - j1:
            continue
        for o, n in zip(old[i1:i2], new[j1:j2], strict=True):
            paths = [p for _, p in local_refs(o)]
            urls = [u for u in ASSET.findall(n) if u not in o]
            if len(paths) == len(urls):
                found.update(zip(paths, urls, strict=True))
    return {p: found.get(p) for p in files}


def publish(a):
    md_path = Path(a.file).resolve()
    base = md_path.parent
    text = md_path.read_text()
    oid = target_commit(a)
    files = preflight(text, base, oid)

    cmd = ["gh", "pr-artifact", "publish", str(a.pr), *repo_args(a.repo), "--name", a.name, "--body-file", str(md_path)]
    cmd += ["--commit", oid or ""]  # 空文字はコミットに結び付けない
    for k, p in enumerate(files):
        f = urllib.parse.unquote(p)
        cmd += ["--attach", f if is_video(p) else f"{f}#ATTACH-{k}"]
    print(run(*cmd, cwd=base).strip(), file=sys.stderr)

    art = find_artifact(a.pr, a.name, a.repo)
    view = ["gh", "pr-artifact", "view", str(a.pr), str(art["number"]), *repo_args(a.repo), "--json", "body"]
    body = json.loads(run(*view))["body"]

    # gh が書き換えなかった参照（<img src> · HTML のブロックの中）を埋める。添付が丸ごと参照されていない扱いなら
    # 末尾に ![ATTACH-k](URL) が足されているのでそこから、ほかの所で書き換わっていればその URL で
    published = body
    appended = {files[int(m.group(1))]: m.group(2) for m in APPENDED.finditer(body)}
    if appended:
        body = APPENDED.sub("\n\n", body).rstrip("\n") + "\n"
    known = {p: u for p, u in mapping(text, body, files).items() if u} | appended
    for start, p in reversed(local_refs(body)):
        if p in known:
            body = body[:start] + known[p] + body[start + len(p) :]
    if body != published:
        edit_body(a.pr, art["number"], a.repo, body, oid)
        body = json.loads(run(*view))["body"]

    left = [p for _, p in local_refs(body)]
    if left or "ATTACH-" in mask_code(body):
        sys.exit(f"添付が埋まっていない: {', '.join(left) or 'ATTACH-'}。gh pr-artifact view で本文を確かめる")
    assets = mapping(text, body, files)
    if any(u is None for u in assets.values()):
        print("注意: URL の対応が取れなかったファイルがある（本文は gh pr-artifact view で確かめる）", file=sys.stderr)
    print(json.dumps({"artifact": art["url"], "name": a.name, "assets": assets}, ensure_ascii=False, indent=2))


def retag(a):
    head = pr_head(a.pr, a.repo)
    for art in my_artifacts(a.pr, a.repo):
        if a.names and art["name"] not in a.names:
            continue
        view = ["gh", "pr-artifact", "view", str(a.pr), str(art["number"]), *repo_args(a.repo), "--json", "commitOid"]
        cur = json.loads(run(*view))["commitOid"]
        if cur == head:
            print(f"{art['name']}: head のまま")
            continue
        run("gh", "pr-artifact", "edit", str(a.pr), str(art["number"]), *repo_args(a.repo), "--commit", head)
        print(f"{art['name']}: {str(cur)[:7]} → {head[:7]}")


def links(a):
    arts = json.loads(
        run("gh", "pr-artifact", "list", str(a.pr), *repo_args(a.repo), "--commit", "all", "--json", "number,name,url")
    )
    for art in sorted(arts, key=lambda x: x["number"]):
        print(f"- [{art['name']}]({art['url']})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("-R", "--repo", help="OWNER/REPO（省略時はこのチェックアウトのリポジトリ）")
    sub = p.add_subparsers(dest="cmd", required=True)
    pp = sub.add_parser("publish")
    pp.add_argument("pr", type=int)
    pp.add_argument("name")
    pp.add_argument("file")
    g = pp.add_mutually_exclusive_group()
    g.add_argument("--commit", help="結び付けるコミット（40 桁）。省略時は PR の head（手元の HEAD と同じであること）")
    g.add_argument("--no-commit", action="store_true", help="コミットに結び付けない（新規のときだけ効く）")
    pr = sub.add_parser("retag")
    pr.add_argument("pr", type=int)
    pr.add_argument("names", nargs="*")
    pl = sub.add_parser("links")
    pl.add_argument("pr", type=int)
    a = p.parse_args()
    if not a.repo:
        a.repo = run("gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner").strip()
    {"publish": publish, "retag": retag, "links": links}[a.cmd](a)


if __name__ == "__main__":
    main()
