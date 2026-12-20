#!/usr/bin/env python3
"""
gog-inbox-digest.py — READ-ONLY Gmail inbox digest, delivered to Pedro's Telegram.

Twice a day (systemd user timer gog-inbox-digest.timer, 08:30 and 18:00 Europe/Lisbon)
this scans Gmail INBOX, groups what is there, and sends a compact numbered digest on
Telegram via the Bot API. No model, no tokens. It never marks read, never archives,
never labels, never sends mail — read-only Gmail access.

Groups: NEW (ids not seen before) · AWAITING-YOU (unread) · COUSIN JOE (his requests,
typed) · NOISE / NOTICES (known senders from the registry) · NEW SENDERS (unknown).

Numbering: every item shown gets one action number; the number -> message mapping is
written to state/email/last-digest.json so Pedro's "2 archive" can be resolved later.

State (per host, gitignored): ~/.pi/agent/state/email/
  senders.json      registry: known senders with category noise/notice/invoice/...
  seen.json         ids already surfaced as NEW (drives NEW since last run)
  last-digest.json  last numbered mapping
Log: ~/.pi/agent/logs/gog-inbox-digest.log

Usage:
  gog-inbox-digest.py              # build, deliver to Telegram, update state
  gog-inbox-digest.py --dry-run    # print only; changes nothing, sends nothing
  gog-inbox-digest.py --no-send    # print only; also does NOT update state

Exit codes: 0 ok · 1 gog/Telegram/other failure.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
AGENT_HOME = os.environ.get("PI_CODING_AGENT_DIR", f"{HOME}/.pi/agent")
STATE_DIR = f"{AGENT_HOME}/state/email"
SENDERS_FILE = f"{STATE_DIR}/senders.json"
SEEN_FILE = f"{STATE_DIR}/seen.json"
LAST_DIGEST_FILE = f"{STATE_DIR}/last-digest.json"
LOG_FILE = f"{AGENT_HOME}/logs/gog-inbox-digest.log"

INBOX_MAX = 500
NOTICES_LABEL = "Notices/Services"
NOTICES_WATCH = 'label:"Notices/Services" newer_than:7d'
NOTICES_MAX = 200
SEEN_CAP = 1000
MAX_NEW = 15
MAX_AWAITING = 10
MAX_NOISE = 3
MAX_NOTICES = 3
MAX_SENDERS = 8
MAX_JOE = 5
TELEGRAM_LIMIT = 3900
JOE_MATCH = "jrafaeljulio@gmail.com"


# ---------------------------------------------------------------- logging ----
def log(msg, level="INFO"):
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {msg}"
    print(line, file=sys.stderr)
    try:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")
    except Exception as e:
        print(f"[gog-inbox-digest] cannot write log: {e}", file=sys.stderr)


def load_env():
    """systemd user units carry no EnvironmentFile -> self-load ~/.pi/agent/.env."""
    try:
        with open(f"{AGENT_HOME}/.env") as f:
            for raw in f:
                raw = raw.strip()
                if not raw or raw.startswith("#") or "=" not in raw:
                    continue
                k, v = raw.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                os.environ.setdefault(k, v)
    except FileNotFoundError:
        pass
    except Exception as e:
        log(f"env load warning: {e}", "WARN")


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


# ------------------------------------------------------------------- gog -----
def gog_bin():
    if os.environ.get("GOG_BIN"):
        return os.environ["GOG_BIN"]
    found = shutil.which("gog")
    if found:
        return found
    for p in (f"{AGENT_HOME}/bin/gog", f"{HOME}/.local/bin/gog"):
        if os.access(p, os.X_OK):
            return p
    return "gog"


def _search(query, max_n):
    cmd = [gog_bin(), "gmail", "messages", "search", query,
           "--max", str(max_n), "--json"]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(f"gog gmail search failed: {(r.stderr or r.stdout).strip()[:300]}")
    try:
        data = json.loads(r.stdout or "{}")
    except json.JSONDecodeError:
        raise RuntimeError("gog gmail search returned non-JSON")
    msgs = data.get("messages")
    if msgs is None:
        msgs = data if isinstance(data, list) else []
    if not isinstance(msgs, list):
        raise RuntimeError("unexpected gog output shape")
    return msgs


def scan_inbox():
    return _search("in:inbox", INBOX_MAX)


def scan_labeled_notices(inbox_ids):
    """Recent messages filed under Notices/Services by Gmail filters (skipped INBOX)."""
    return [m for m in _search(NOTICES_WATCH, NOTICES_MAX) if m.get("id") not in inbox_ids]


# -------------------------------------------------------------- classify -----
def classify_sender(frm, registry):
    """Return (entry|None, blocked). First substring match wins."""
    frm_l = (frm or "").lower()
    for entry in registry.get("senders", []):
        m = (entry.get("match") or "").lower()
        if m and m in frm_l:
            return entry, False
    for b in registry.get("blocked", []):
        m = ((b.get("match") if isinstance(b, dict) else b) or "").lower()
        if m and m in frm_l:
            return None, True
    return None, False


def joe_type(subject):
    s = (subject or "").lower()
    if "convers" in s and "ficheiros" in s:
        return "PDF merge (Conversão de Ficheiros)"
    if "fornecedores" in s:
        return "Mapa(s) de Fornecedores"
    if "recibo" in s:
        return "Recibos"
    if "logotipo" in s:
        return "Logotipo"
    return "outro"


# ---------------------------------------------------------------- digest -----
def build(msgs, registry, seen_ids):
    new, awaiting, noise, notices = [], [], [], []
    joe, unknown = [], {}
    for m in msgs:
        mid = m.get("id")
        frm = m.get("from", "")
        labels = m.get("labels") or []
        item = {
            "id": mid,
            "threadId": m.get("threadId") or mid,
            "date": m.get("date", ""),
            "from": frm,
            "subject": m.get("subject", ""),
        }
        is_new = mid not in seen_ids
        in_inbox = "INBOX" in labels
        is_unread = in_inbox and "UNREAD" in labels
        if is_new:
            new.append(item)
        if is_unread:
            awaiting.append(item)
        if JOE_MATCH in frm.lower():
            joe.append({**item, "type": joe_type(item["subject"]), "unread": is_unread})
        entry, blocked = classify_sender(frm, registry)
        if entry is None:
            if not blocked:
                key = frm or "?"
                d = unknown.setdefault(key, {"from": key, "count": 0,
                                             "sample": item["subject"]})
                d["count"] += 1
            continue
        cat = entry.get("category", "")
        if cat == "noise":
            noise.append(item)
        elif cat in ("notice", "invoice"):
            notices.append(item)

    unknown_list = sorted(unknown.values(), key=lambda x: -x["count"])
    return {
        "new": new,
        "awaiting": awaiting,
        "noise": noise,
        "notices": notices,
        "new_senders": unknown_list,
        "joe": joe,
    }


def format_digest(groups, total, first_run, now_local, labeled_extra=0):
    c = {k: len(v) for k, v in groups.items()}
    extra = f" · +{labeled_extra} labeled notices" if labeled_extra else ""
    lines = [f"📥 INBOX DIGEST · {now_local} · inbox {total}{extra}"]
    if first_run:
        lines.append("(first run — baseline established; NEW starts next run)")
        lines.append(
            f"📌 Awaiting you: {c['awaiting']} · "
            f"🏷️ Noise: {c['noise']} · 🔔 Notices: {c['notices']} · "
            f"❓ New senders: {c['new_senders']}"
        )
    else:
        lines.append(
            f"🆕 New: {c['new']} · 📌 Awaiting you: {c['awaiting']} · "
            f"🏷️ Noise: {c['noise']} · 🔔 Notices: {c['notices']} · "
            f"❓ New senders: {c['new_senders']}"
        )

    numbering = []   # [{n, id, threadId, date, from, subject, group}]
    used_ids = set()

    def emit(title, items, cap, group, extra=None):
        candidates = [it for it in items if it.get("id") not in used_ids]
        if not candidates:
            return
        lines.append("")
        lines.append(title)
        for it in candidates[:cap]:
            mid = it.get("id")
            used_ids.add(mid)
            numbering.append({"n": len(numbering) + 1, "id": mid,
                              "threadId": it.get("threadId") or mid,
                              "date": it.get("date", ""), "from": it.get("from", ""),
                              "subject": it.get("subject", ""), "group": group})
            n = len(numbering)
            frm = (it.get("from") or "").replace("\n", " ")[:60]
            subj = (it.get("subject") or "").replace("\n", " ")[:110]
            tag = f" [{extra(it)}]" if extra else ""
            lines.append(f"{n}. {it.get('date', '')} — {frm} — {subj}{tag}")
        extra_n = max(0, len(candidates) - cap)
        if extra_n:
            lines.append(f"   +{extra_n} more in INBOX (see /inbox-new)")

    if not first_run:
        emit("🆕 NEW", groups["new"], MAX_NEW, "new")
    emit("📌 AWAITING YOU (unread)", groups["awaiting"], MAX_AWAITING, "awaiting")
    emit("🧾 COUSIN JOE", groups["joe"], MAX_JOE, "joe", extra=lambda it: it.get("type", ""))
    emit("🏷️ NOISE", groups["noise"], MAX_NOISE, "noise")
    emit("🔔 NOTICES", groups["notices"], MAX_NOTICES, "notices")

    if groups["new_senders"]:
        lines.append("")
        lines.append("❓ NEW SENDERS (unknown — tell me to add or block)")
        for s in groups["new_senders"][:MAX_SENDERS]:
            frm = (s["from"] or "").replace("\n", " ")[:70]
            subj = (s["sample"] or "").replace("\n", " ")[:70]
            lines.append(f"· {frm} (×{s['count']}) — «{subj}»")
        if len(groups["new_senders"]) > MAX_SENDERS:
            lines.append(f"   +{len(groups['new_senders']) - MAX_SENDERS} more senders")

    if numbering:
        lines.append("")
        lines.append("Reply by number: 2 archive · 3 label <Label> · 4 read")
    text = "\n".join(lines)
    if len(text) > TELEGRAM_LIMIT:
        text = text[:TELEGRAM_LIMIT - 40].rstrip() + "\n… (truncated — use /inbox-new)"
    return text, numbering


# -------------------------------------------------------------- telegram -----
def send_telegram(text):
    token = os.environ.get("TELEGRAM_BOT_TOKEN")
    chat = os.environ.get("TELEGRAM_CHAT_ID")
    if not chat:
        try:
            with open(f"{AGENT_HOME}/telegram.json") as f:
                prof = (json.load(f).get("profiles") or {}).get("default") or {}
            chat = str(prof.get("allowedUserId") or "")
        except Exception:
            chat = ""
    chat = chat or "6363173838"
    if not token:
        raise RuntimeError("TELEGRAM_BOT_TOKEN missing")
    data = urllib.parse.urlencode({
        "chat_id": chat,
        "text": text,
        "disable_web_page_preview": "true",
    }).encode()
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendMessage", data=data
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        body = json.loads(r.read().decode())
    if not body.get("ok"):
        raise RuntimeError(f"Telegram error: {str(body)[:200]}")


# ------------------------------------------------------------------ main -----
def main():
    ap = argparse.ArgumentParser(description="Read-only Gmail inbox digest (Telegram)")
    ap.add_argument("--dry-run", action="store_true", help="print only; change and send nothing")
    ap.add_argument("--no-send", action="store_true", help="print only; no send, no state change")
    args = ap.parse_args()
    t0 = time.time()

    log("gog-inbox-digest: start" + (" (dry-run)" if args.dry_run else ""))
    load_env()
    try:
        registry = load_json(SENDERS_FILE, {"senders": [], "blocked": []})
        seen = load_json(SEEN_FILE, None)
        first_run = seen is None
        seen_ids = set(seen.get("seen_ids", [])) if isinstance(seen, dict) else set()

        inbox_msgs = scan_inbox()
        inbox_ids = {m.get("id") for m in inbox_msgs}
        labeled = scan_labeled_notices(inbox_ids)
        msgs = inbox_msgs + labeled
        groups = build(msgs, registry, seen_ids)
        now_local = datetime.now().strftime("%Y-%m-%d %H:%M")
        text, numbering = format_digest(groups, len(inbox_msgs), first_run, now_local, len(labeled))

        if args.dry_run or args.no_send:
            print(text)
            log(f"gog-inbox-digest: dry output — inbox={len(inbox_msgs)} labeled={len(labeled)} "
                f"new={len(groups['new'])} awaiting={len(groups['awaiting'])}")
            return 0

        send_telegram(text)

        # Delivery succeeded -> advance state.
        all_ids = [m.get("id") for m in msgs if m.get("id")]
        merged = list(dict.fromkeys(all_ids + list(seen_ids)))[:SEEN_CAP]
        save_json(SEEN_FILE, {"seen_ids": merged,
                              "updated": datetime.now(timezone.utc).isoformat()})
        save_json(LAST_DIGEST_FILE, {
            "at": datetime.now(timezone.utc).isoformat(),
            "counts": {k: len(v) for k, v in groups.items()},
            "items": numbering,
        })
        elapsed = round(time.time() - t0, 2)
        log(f"gog-inbox-digest: sent — inbox={len(inbox_msgs)} labeled={len(labeled)} "
            f"new={len(groups['new'])} awaiting={len(groups['awaiting'])} "
            f"numbered={len(numbering)} ({elapsed}s)")
        return 0
    except Exception as e:
        log(f"gog-inbox-digest: FATAL: {e}", "ERROR")
        return 1


if __name__ == "__main__":
    sys.exit(main())
