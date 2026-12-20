#!/usr/bin/env python3
"""
gog-sender-screen.py — ask Pedro about every NEW unknown email sender.

Runs on systemd user timer gog-sender-screen.timer (every 4 hours). One cheap
Gmail read-only search: `in:inbox newer_than:1d` (max 100). Any From that matches
neither the sender registry (state/email/senders.json senders[]) nor its blocked[]
is a new sender: send ONE Telegram message per run and record it as pending so it
is asked once only.

Message shape:
  ❓ New sender: <From> — «subject» (×N)
  reply: block | keep <label> | keep inbox

Pedro answers in chat; the agent acts:
  block          -> gog gmail settings filters create --from <addr> --trash,
                    add to blocked[], clear pending
  keep <label>   -> registry entry + Gmail filter for that label (TAAFT,
                    Notices/Services, Jobs) when the label exists
  keep inbox     -> registry entry only

Gmail is read-only here; no model, no tokens.
State: ~/.pi/agent/state/email/pending-senders.json
Log:   ~/.pi/agent/logs/gog-sender-screen.log

Usage:
  gog-sender-screen.py                  # query inbox, ask about new senders
  gog-sender-screen.py --dry-run        # print only; no send, no state change
  gog-sender-screen.py --simulate FROM  # print the prompt for this From, no query
"""

import argparse
import json
import os
import re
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
PENDING_FILE = f"{STATE_DIR}/pending-senders.json"
LOG_FILE = f"{AGENT_HOME}/logs/gog-sender-screen.log"

QUERY = "in:inbox newer_than:1d"
QUERY_MAX = 100
ADDR_RE = re.compile(r"<([^>]+)>")


def log(msg, level="INFO"):
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {msg}"
    print(line, file=sys.stderr)
    try:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")
    except Exception as e:
        print(f"[gog-sender-screen] cannot write log: {e}", file=sys.stderr)


def load_env():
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


def scan_recent_inbox():
    cmd = [gog_bin(), "gmail", "messages", "search", QUERY,
           "--max", str(QUERY_MAX), "--json"]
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
    return msgs if isinstance(msgs, list) else []


def sender_address(frm):
    m = ADDR_RE.search(frm or "")
    if m:
        return m.group(1).strip().lower()
    return (frm or "?").strip().lower()


def is_known(frm, registry):
    fl = (frm or "").lower()
    for entry in registry.get("senders", []):
        mt = (entry.get("match") or "").lower()
        if mt and mt in fl:
            return True
    for b in registry.get("blocked", []):
        mt = ((b.get("match") if isinstance(b, dict) else b) or "").lower()
        if mt and mt in fl:
            return True
    return False


def build_prompt(new_items):
    lines = ["❓ NEW SENDER" + ("S" if len(new_items) > 1 else "") +
             " — reply: block | keep <label> | keep inbox"]
    for i, it in enumerate(new_items, 1):
        frm = (it["from"] or "").replace("\n", " ")[:80]
        subj = (it["subject"] or "").replace("\n", " ")[:100]
        n = it["count"]
        prefix = f"{i}. " if len(new_items) > 1 else ""
        lines.append(f"{prefix}{frm} — «{subj}»" + (f" (×{n})" if n > 1 else ""))
    return "\n".join(lines)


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


def main():
    ap = argparse.ArgumentParser(description="Ask about new unknown email senders")
    ap.add_argument("--dry-run", action="store_true", help="print only; no send, no state change")
    ap.add_argument("--simulate", metavar="FROM", help="print the prompt for this From; no Gmail query")
    args = ap.parse_args()
    t0 = time.time()
    load_env()

    if args.simulate:
        item = {"from": args.simulate, "address": sender_address(args.simulate),
                "subject": "(simulated subject)", "count": 1}
        print(build_prompt([item]))
        return 0

    log("gog-sender-screen: start" + (" (dry-run)" if args.dry_run else ""))
    try:
        registry = load_json(SENDERS_FILE, {"senders": [], "blocked": []})
        pstate = load_json(PENDING_FILE, {"pending": {}})
        pending = pstate.setdefault("pending", {})

        msgs = scan_recent_inbox()
        unknown = {}
        for m in msgs:
            frm = m.get("from", "")
            if is_known(frm, registry):
                continue
            addr = sender_address(frm)
            d = unknown.setdefault(addr, {
                "address": addr, "from": frm, "count": 0,
                "subject": m.get("subject", ""),
                "first_seen": datetime.now(timezone.utc).isoformat(),
            })
            d["count"] += 1
        # never ask twice: drop senders already pending
        new_items = [d for a, d in unknown.items() if a not in pending]
        # refresh counts on already-pending senders without pinging
        if not args.dry_run:
            for a, d in unknown.items():
                if a in pending:
                    pending[a]["count"] = d["count"]
                    pending[a]["last_seen"] = datetime.now(timezone.utc).isoformat()
                    pending[a]["from"] = d["from"]

        if not new_items:
            log(f"gog-sender-screen: nothing new (inbox scanned={len(msgs)}, "
                f"pending={len(pending)})")
            if not args.dry_run:
                save_json(PENDING_FILE, pstate)
            return 0

        text = build_prompt(new_items)
        if args.dry_run:
            print(text)
            log(f"gog-sender-screen: dry output — new senders={len(new_items)}")
            return 0

        send_telegram(text)
        for d in new_items:
            pending[d["address"]] = d
        pstate["updated"] = datetime.now(timezone.utc).isoformat()
        save_json(PENDING_FILE, pstate)
        elapsed = round(time.time() - t0, 2)
        log(f"gog-sender-screen: asked about {len(new_items)} new sender(s) "
            f"({', '.join(d['address'] for d in new_items)}) ({elapsed}s)")
        return 0
    except Exception as e:
        log(f"gog-sender-screen: FATAL: {e}", "ERROR")
        return 1


if __name__ == "__main__":
    sys.exit(main())
