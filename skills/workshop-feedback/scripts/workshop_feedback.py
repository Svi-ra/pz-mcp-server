"""Collect and triage Steam Workshop feedback (comments + discussion threads).

Usage:
  python workshop_feedback.py fetch     # download everything into build/feedback/feedback.json
  python workshop_feedback.py new       # print items that have no entry in the triage ledger yet
  python workshop_feedback.py report    # regenerate docs/WORKSHOP_FEEDBACK.md from the ledger

Only public pages are read; no Steam key or login is needed. The item id and owner come from .claude/workshop.json
and the public GetPublishedFileDetails API.

Ledger: docs/feedback/triage.json
  {"issues": {"<ID>-1": {"title", "kind": bug|crash|compat|request|question,
                        "status": new|need-info|confirmed|fixing|fixed|wontfix|duplicate,
                        "area", "fixed_in", "notes"}},
   "items":  {"<item id>": {"issue": "<ID>-1" | null, "label": bug|crash|compat|request|question|praise|noise,
                            "replied": false}}}
Items are comment / post ids (strings). An item with issue null is triaged but needs no work (praise, noise,
answered question).
"""
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path.cwd()  # run it from the mod repo root
CACHE = ROOT / "build" / "feedback" / "feedback.json"
LEDGER = ROOT / "docs" / "feedback" / "triage.json"
REPORT = ROOT / "docs" / "WORKSHOP_FEEDBACK.md"
UA = "Mozilla/5.0 (workshop-feedback script)"


def get(url, data=None):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 4:
                raise
            wait = 15 * (attempt + 1)
            print(f"Steam rate limit (429), waiting {wait}s...", file=sys.stderr)
            time.sleep(wait)


def item_details(file_id):
    body = urllib.parse.urlencode({"itemcount": 1, "publishedfileids[0]": file_id}).encode()
    d = json.loads(get("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/", body))
    return d["response"]["publishedfiledetails"][0]


def clean(fragment):
    s = re.sub(r"<br\s*/?>", "\n", fragment)
    s = re.sub(r"<blockquote.*?</blockquote>", "[quote]", s, flags=re.S)
    s = re.sub(r"<[^>]+>", "", s)
    return html.unescape(s).strip()


COMMENT_RE = re.compile(
    r'class="commentthread_comment .*?id="comment_(\d+)".*?commentthread_author_link[^>]*href="([^"]+)".*?<bdi>(.*?)</bdi>'
    r'.*?data-timestamp="(\d+)".*?id="comment_content_\d+">(.*?)</div>',
    re.S,
)


def parse_comments(h):
    for cid, profile, author, ts, text in COMMENT_RE.findall(h):
        yield {"id": cid, "author": clean(author), "profile": profile, "time": int(ts), "text": clean(text)}


def fetch_comments(owner, file_id):
    out, start = [], 0
    while True:
        url = f"https://steamcommunity.com/comment/PublishedFile_Public/render/{owner}/{file_id}/?start={start}&count=100"
        d = json.loads(get(url))
        page = list(parse_comments(d["comments_html"]))
        for c in page:
            c.update(source="comment", url=f"https://steamcommunity.com/sharedfiles/filedetails/comments/{file_id}")
        out += page
        start += 100
        if not page or start >= int(d["total_count"]):
            return out


def fetch_discussions(file_id):
    out = []
    listing = get(f"https://steamcommunity.com/workshop/filedetails/discussions/{file_id}")
    topics = sorted(set(re.findall(rf'https://steamcommunity.com/workshop/filedetails/discussion/{file_id}/(\d+)/', listing)))
    for tid in topics:
        base = f"https://steamcommunity.com/workshop/filedetails/discussion/{file_id}/{tid}/"
        page_no, seen = 1, set()
        while True:
            h = get(f"{base}?ctp={page_no}")
            title = clean(re.search(r'class="topic"[^>]*>(.*?)</div>', h, re.S).group(1))
            if page_no == 1:
                op = re.search(r'forum_op_author[^>]*href="([^"]+)"[^>]*>(.*?)<.*?data-timestamp="(\d+)".*?'
                               r'id="forum_op_content_\d+">(.*?)</div>', h, re.S)
                if op:
                    out.append({"id": tid, "source": "topic", "topic": title, "author": clean(op.group(2)),
                                "profile": op.group(1), "time": int(op.group(3)), "text": clean(op.group(4)),
                                "url": base})
            new = [c for c in parse_comments(h) if c["id"] not in seen]
            for c in new:
                seen.add(c["id"])
                c.update(source="reply", topic=title, url=f"{base}#c{c['id']}")
            out += new
            if not new or f"ctp={page_no + 1}" not in h:
                break
            page_no += 1
            time.sleep(1)
    return out


def load_ledger():
    if LEDGER.exists():
        return json.loads(LEDGER.read_text(encoding="utf-8"))
    return {"issues": {}, "items": {}}


def load_cache():
    if not CACHE.exists():
        sys.exit("No feedback cache yet: run `python workshop_feedback.py fetch` first.")
    return json.loads(CACHE.read_text(encoding="utf-8"))


def day(ts):
    return time.strftime("%Y-%m-%d", time.gmtime(ts))


def cmd_fetch():
    cfg = json.loads((ROOT / ".claude" / "workshop.json").read_text(encoding="utf-8"))
    file_id = cfg["publishedFileId"]
    details = item_details(file_id)
    items = fetch_comments(details["creator"], file_id) + fetch_discussions(file_id)
    for it in items:
        it["by_author"] = it["profile"].rstrip("/").endswith(details["creator"])
    items.sort(key=lambda i: i["time"])
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps({"fetched": int(time.time()), "file_id": file_id,
                                 "time_updated": details["time_updated"], "items": items},
                                ensure_ascii=False, indent=1), encoding="utf-8")
    ledger = load_ledger()
    fresh = [i for i in items if i["id"] not in ledger["items"] and not i["by_author"]]
    print(f"{len(items)} items ({sum(i['source'] == 'comment' for i in items)} comments), "
          f"{len(fresh)} not triaged yet. Last mod update: {day(details['time_updated'])}.")


def cmd_new():
    data, ledger = load_cache(), load_ledger()
    upd = data["time_updated"]
    fresh = [i for i in data["items"] if i["id"] not in ledger["items"] and not i["by_author"]]
    for i in fresh:
        where = i["source"] if i["source"] == "comment" else f"{i['source']} in '{i['topic']}'"
        age = "after last update" if i["time"] >= upd else "before last update"
        print(f"--- {i['id']}  {day(i['time'])} ({age})  {where}  by {i['author']}\n{i['text']}\n")
    # Owner replies help to see what was already answered
    print(f"{len(fresh)} untriaged item(s).")


ORDER = ["crash", "bug", "compat", "request", "question"]
OPEN = ["new", "need-info", "confirmed", "fixing"]


def cmd_report():
    data, ledger = load_cache(), load_ledger()
    by_id = {i["id"]: i for i in data["items"]}
    reports = {}
    for iid, t in ledger["items"].items():
        if t.get("issue"):
            reports.setdefault(t["issue"], []).append(by_id.get(iid, {"id": iid, "time": 0, "author": "?", "text": "",
                                                                      "url": ""}))
    issues = ledger["issues"]

    def key(k):
        v = issues[k]
        return (ORDER.index(v["kind"]) if v["kind"] in ORDER else 9, -len(reports.get(k, [])))

    lines = ["# Workshop feedback", "",
             f"Generated by `python workshop_feedback.py report` from `docs/feedback/triage.json` "
             f"(comments fetched {day(data['fetched'])}). Do not edit by hand.", ""]
    untriaged = [i for i in data["items"] if i["id"] not in ledger["items"] and not i["by_author"]]
    unreplied = [k for k, t in ledger["items"].items() if t.get("issue") and not t.get("replied")]
    lines += [f"- Untriaged items: **{len(untriaged)}**",
              f"- Open issues: **{sum(v['status'] in OPEN for v in issues.values())}**",
              f"- Reports not yet answered: **{len(unreplied)}**", ""]
    for title, pick in (("Open", lambda v: v["status"] in OPEN),
                        ("Done", lambda v: v["status"] not in OPEN)):
        ks = sorted((k for k, v in issues.items() if pick(v)), key=key)
        lines += [f"## {title}", ""]
        if not ks:
            lines += ["_None._", ""]
        for k in ks:
            v, rs = issues[k], reports.get(k, [])
            extra = f", fixed in {v['fixed_in']}" if v.get("fixed_in") else ""
            lines += [f"### {k} — {v['title']}", "",
                      f"`{v['kind']}` · `{v['status']}` · area: {v.get('area') or '?'} · reports: {len(rs)}{extra}", ""]
            if v.get("notes"):
                lines += [v["notes"], ""]
            for r in sorted(rs, key=lambda r: r["time"]):
                text = " ".join(r["text"].split())
                text = text if len(text) <= 300 else text[:297] + "..."
                lines.append(f"- {day(r['time']) if r['time'] else '?'} [{r['author']}]({r['url']}): {text}")
            lines.append("")
    REPORT.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {REPORT.relative_to(ROOT)}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    {"fetch": cmd_fetch, "new": cmd_new, "report": cmd_report}.get(
        sys.argv[1] if len(sys.argv) > 1 else "", lambda: sys.exit(__doc__))()
