#!/usr/bin/env python3
"""PR のアーティファクト（GitHub の pull request artifacts）を gh pr-artifact で扱う補助。

  artifact.py publish <PR> <名前> <file.md> [--commit OID | --no-commit]
      Markdown の中の ./ から始まる画像 · 動画を添付して、<名前> のアーティファクトとして上げる
      （同じ名前なら新しい版）。最後にアーティファクトの URL と、ファイル → 添付の URL の対応を JSON で出す。
  artifact.py retag <PR> [<名前>...]
      自分のアーティファクトのうち、最新の版が PR の head に結び付いていないものを、中身はそのまま
      head に結び付け直す（push の後、中身が変わらないもの）。検証レポート（本文のコミットが head と違う）は
      結び付け直さない（回し直して publish する）。
  artifact.py links <PR>
      PR のアーティファクトを、本文に貼る Markdown のリンクの行で出す。

gh pr-artifact が添付の URL に書き換えるのは Markdown の画像記法 · リンク · 参照定義だけで、<img src> や
HTML のブロックの中のパスは残す。どこが書き換わるかを当てにしないよう、本文の ./ のパスをいったん gh が
触らないアンカー（#ATTACH-<k>）にして上げる。添付はすべて参照されていない扱いになり、本文の末尾に添付の順で
足される（画像は alt が ATTACH-<k>、動画は URL だけの段落）。その URL で本文のパスを埋め、同じコミットを
指定して edit する（1 回の publish で版が 2 つできる。1 つ目は埋める前のもの）。
"""

import argparse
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
QUOTED_SRC = re.compile(rf"\bsrc=[\"'](\./[^\"'\n]+?\.(?:{EXT}))[\"']", re.IGNORECASE)  # <img src="./my shot.png">
PLAIN = re.compile(rf"(?<![<\w./])(\./[^\s()\"'<>\[\]]+?\.(?:{EXT}))(?![\w.\-])", re.IGNORECASE)
LINK_TARGET = re.compile(  # リンク先: ](…) · 参照定義 · href= / src=（引用符の中は空白を含んでよい）
    r"\]\(\s*(<[^>\n]*>|[^)\s]+)"
    r"|^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]*>|\S+)"
    r"|\b(?:href|src)=(?:\"([^\"\n]*)\"|'([^'\n]*)'|([^\s>]+))",
    re.MULTILINE,
)
REMOTE = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|#)", re.IGNORECASE)  # https: · mailto: · #anchor
VIDEO_TAG = re.compile(r"<video\b", re.IGNORECASE)
REPORT_COMMIT = re.compile(r"コミット: `([0-9a-f]{40})`")
REPORT_DIRTY = "作業ツリー: 未コミットの変更あり"
ASSET = re.compile(r"https://github\.com/user-attachments/assets/[0-9a-f-]{36}")
FENCE_OPEN = re.compile(r"^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})")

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
    この中のパスは添付しない。字下げだけのコードブロックは見分けない。"""
    out, fence = [], None
    for line in text.split("\n"):
        m = FENCE_OPEN.match(line)
        if fence:
            out.append(blank(line))
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line[m.end() :].strip():
                fence = None
            continue
        if m:
            fence = m.group(1)
            out.append(blank(line))
            continue
        out.append(line)
    masked = "\n".join(out)  # 閉じていないフェンスは末尾まで
    masked = re.sub(r"(`+)(?!`)(.+?)(?<!`)\1(?!`)", lambda m: blank(m.group(0)), masked)
    return re.sub(r"<!--.*?-->", lambda m: blank(m.group(0)), masked, flags=re.DOTALL)


def local_refs(text):
    """コードの外にある ./ の画像 · 動画を (位置, 書かれた形) で返す（%20 や <> の中身もそのまま）。"""
    masked = mask_code(text)
    hits = {}
    for pattern in (ANGLE, QUOTED_SRC, PLAIN):
        for m in pattern.finditer(masked):
            if not any(s <= m.start(1) < s + len(p) for s, p in hits.items()):
                hits[m.start(1)] = m.group(1)
    return sorted(hits.items())


def file_of(written):
    return urllib.parse.unquote(written)


def is_video(path):
    return path.rsplit(".", 1)[-1].lower() in VIDEO_EXT


def video_paragraph(masked, start, written):
    """動画の参照が ![説明](./x.webm) だけの段落か（前後が空行。HTML の中では Markdown として読まれない）。"""
    lines = masked.split("\n")
    i = masked.count("\n", 0, start)
    alone = re.fullmatch(rf"!\[[^\]\n]*\]\(<?{re.escape(written)}>?\)[ \t]*", lines[i])
    before = i == 0 or not lines[i - 1].strip()
    after = i == len(lines) - 1 or not lines[i + 1].strip()
    return bool(alone) and before and after


def preflight(text, base, oid):
    """上げる前に止めるもの。上げてから気づくと、壊れた版が残る。添付するファイルの一覧を返す。"""
    masked = mask_code(text)
    errors = []
    refs = local_refs(text)
    for m in LINK_TARGET.finditer(masked):
        target = next(g for g in m.groups() if g is not None).strip("<>")
        if REMOTE.match(target) or (target.startswith("./") and re.search(rf"\.(?:{EXT})$", target, re.I)):
            continue
        errors.append(f"リンク先 {target} は解決されない（絶対 URL にする。添付できるのは ./ の画像 · 動画だけ）")
    if VIDEO_TAG.search(masked):
        errors.append("<video> タグは使えない。動画は ![説明](./x.webm) を単独の段落に書く")
    files = list(dict.fromkeys(file_of(p) for _, p in refs))
    for f in files:
        if not (base / f).is_file():
            errors.append(f"ファイルが無い: {f}")
    for start, written in refs:
        if is_video(written) and not video_paragraph(masked, start, written):
            errors.append(
                f"動画 {written} は ![説明]({written}) だけの段落に書く（前後を空行にする。プレーヤーになる）"
            )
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


def pr_head(pr, repo):
    return json.loads(run("gh", "pr", "view", str(pr), *repo_args(repo), "--json", "headRefOid"))["headRefOid"]


def target_commit(a, exists):
    """版を結び付けるコミット（--no-commit なら None）。既定は PR の head で、手元の HEAD と同じであること。"""
    if a.no_commit:
        if exists:
            sys.exit("--no-commit は新しいアーティファクトにだけ使える（既にある版の結び付きは外せない）")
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


def write_temp(body, directory=None):
    with tempfile.NamedTemporaryFile("w", suffix=".md", prefix=".artifact-", dir=directory, delete=False) as f:
        f.write(body)
        return Path(f.name)


def read_appended(published, upload, files):
    """末尾に足された添付の URL を、添付の順に読む。画像は alt の番号と順が合うことを確かめる。"""
    _, sep, tail = published.partition(upload.rstrip("\n"))
    if not sep:
        sys.exit("上げた本文が見つからない（gh の書き方が変わったかもしれない）。gh pr-artifact view で確かめる")
    appended = [p.strip() for p in re.split(r"\n\s*\n", tail.strip()) if p.strip()]
    if len(appended) != len(files):
        sys.exit(f"末尾に足された添付の数が合わない（{len(appended)} / {len(files)}）")
    urls = {}
    for k, (f, para) in enumerate(zip(files, appended, strict=True)):
        image = re.fullmatch(rf"!\[ATTACH-(\d+)\]\(({ASSET.pattern})\)", para)
        if is_video(f) and ASSET.fullmatch(para):
            urls[f] = para
        elif not is_video(f) and image and int(image.group(1)) == k:
            urls[f] = image.group(2)
        else:
            sys.exit(f"{k} 番目の添付（{f}）が末尾に見当たらない: {para[:80]}")
    return urls


def fill(text, refs, urls):
    """本文のパスを URL で埋める。動画は段落ごと URL だけにする（プレーヤーになる）。"""
    body = text
    for start, written in reversed(refs):
        url = urls[file_of(written)]
        if is_video(written):
            line_start = body.rfind("\n", 0, start) + 1
            line_end = body.find("\n", start)
            body = body[:line_start] + url + (body[line_end:] if line_end >= 0 else "")
        else:
            body = body[:start] + url + body[start + len(written) :]
    return body


def publish(a):
    md_path = Path(a.file).resolve()
    base = md_path.parent
    text = md_path.read_text().replace("\r\n", "\n")
    exists = any(x["name"] == a.name for x in my_artifacts(a.pr, a.repo))
    oid = target_commit(a, exists)
    files = preflight(text, base, oid)
    refs = local_refs(text)

    # 本文の ./ のパスを #ATTACH-<k> にして上げる（gh はアンカーを書き換えないので、添付はすべて末尾に並ぶ）
    index = {f: k for k, f in enumerate(files)}
    upload = text
    for start, written in reversed(refs):
        upload = upload[:start] + f"#ATTACH-{index[file_of(written)]}" + upload[start + len(written) :]
    tmp = write_temp(upload, base)
    try:
        cmd = ["gh", "pr-artifact", "publish", str(a.pr), *repo_args(a.repo), "--name", a.name, "--body-file", tmp.name]
        cmd += ["--commit", oid or ""]  # 空文字はコミットに結び付けない
        for k, f in enumerate(files):
            cmd += ["--attach", f if is_video(f) else f"{f}#ATTACH-{k}"]
        print(run(*cmd, cwd=base).strip(), file=sys.stderr)
    finally:
        tmp.unlink(missing_ok=True)

    mine = [x for x in my_artifacts(a.pr, a.repo) if x["name"] == a.name]
    if len(mine) != 1:
        sys.exit(f"アーティファクト「{a.name}」が見つからない（{len(mine)} 件）")
    art = mine[0]
    view = ["gh", "pr-artifact", "view", str(a.pr), str(art["number"]), *repo_args(a.repo), "--json", "body"]
    if not files:  # 添付が無ければ、上げたままでよい
        print(json.dumps({"artifact": art["url"], "name": a.name, "assets": {}}, ensure_ascii=False, indent=2))
        return
    urls = read_appended(json.loads(run(*view))["body"], upload, files)
    body = fill(text, refs, urls)
    fixed = write_temp(body)
    try:
        # edit は --commit を省くと、ヘルプの説明と違って新しい版の結び付きを外す（null になる）。
        # 既定の一覧は head に結び付いた版を出すので、外れると埋める前の版が表に出る
        commit = ["--commit", oid] if oid else []
        edit = ["gh", "pr-artifact", "edit", str(a.pr), str(art["number"]), *repo_args(a.repo)]
        run(*edit, "--body-file", str(fixed), *commit)
    finally:
        fixed.unlink(missing_ok=True)
    final = json.loads(run(*view))["body"]
    if final.rstrip("\n") != body.rstrip("\n"):
        sys.exit("埋めた本文と、保存された本文が違う。gh pr-artifact view で確かめる")
    print(json.dumps({"artifact": art["url"], "name": a.name, "assets": urls}, ensure_ascii=False, indent=2))


def retag(a):
    head = pr_head(a.pr, a.repo)
    arts = my_artifacts(a.pr, a.repo)
    unknown = [n for n in a.names if n not in {x["name"] for x in arts}]
    if unknown:
        sys.exit(f"アーティファクトが無い: {', '.join(unknown)}")
    for art in arts:
        if a.names and art["name"] not in a.names:
            continue
        view = ["gh", "pr-artifact", "view", str(a.pr), str(art["number"]), *repo_args(a.repo)]
        cur = json.loads(run(*view, "--json", "commitOid,body"))
        if cur["commitOid"] == head:
            print(f"{art['name']}: head のまま")
            continue
        stale = [s for s in REPORT_COMMIT.findall(cur["body"]) if s != head]
        if stale:
            print(f"{art['name']}: 本文のコミット {stale[0][:7]} が head と違う。回し直して publish する")
            continue
        run("gh", "pr-artifact", "edit", str(a.pr), str(art["number"]), *repo_args(a.repo), "--commit", head)
        print(f"{art['name']}: {str(cur['commitOid'])[:7]} → {head[:7]}")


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
    g.add_argument("--no-commit", action="store_true", help="コミットに結び付けない（新しいアーティファクトだけ）")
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
