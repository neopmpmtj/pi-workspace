#!/usr/bin/env python3
"""
cousin-joe-auto.py — automatically process Cousin Joe's "Mapa de Fornecedores" requests.

Scans Gmail (INBOX only) for unprocessed "Mapa de Fornecedores" emails from João Rafael and runs
process_fornecedores.py on each. The pipeline itself:
  * verifies the workbook contains the 'Docto Detecção Auto' sheet (refuses anything else),
  * adds =SUM() of the last two values in column G,
  * replies to Joe (CC Pedro) with the finished xlsx,
  * archives the original (removes INBOX) -> so it is never picked up again.

This wrapper adds: locking, idempotency (state file), retries, logging, and Telegram reporting.

Exit codes: 0 = ran clean (nothing to do OR everything processed) | 1 = at least one failure.

Usage:
  cousin-joe-auto.py [--dry-run] [--verbose] [--no-alert]
"""
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime

HOME = os.path.expanduser("~")
AGENT_HOME = os.environ.get("PI_CODING_AGENT_DIR", f"{HOME}/.pi/agent")
PIPELINE = f"{AGENT_HOME}/scripts/gog-cousin-joe/process_fornecedores.py"
STATE_FILE = f"{AGENT_HOME}/state/cousin-joe-auto.json"
LOCK_FILE = f"{AGENT_HOME}/state/cousin-joe-auto.lock"
LOG_FILE = f"{AGENT_HOME}/logs/cousin-joe-auto.log"
JOE = "jrafaeljulio@gmail.com"
MAX_RETRIES = 3
PIPELINE_TIMEOUT = 600

DRY_RUN = "--dry-run" in sys.argv
NO_ALERT = "--no-alert" in sys.argv
VERBOSE = "--verbose" in sys.argv or DRY_RUN


# ---------------------------------------------------------------- logging ----
def log(msg, level="INFO"):
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {msg}"
    print(line, flush=True)
    try:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")
    except Exception:
        pass


def section(name):
    log("=" * 60)
    log(f"=== {name} ===")


# ------------------------------------------------------------------- env -----
def load_env():
    """systemd user units carry no EnvironmentFile -> self-load the keys we need."""
    for path in (f"{AGENT_HOME}/.env",):
        try:
            with open(path) as f:
                for raw in f:
                    raw = raw.strip()
                    if not raw or raw.startswith("#") or "=" not in raw:
                        continue
                    k, v = raw.split("=", 1)
                    k, v = k.strip(), v.strip().strip('"').strip("'")
                    os.environ.setdefault(k, v)
        except FileNotFoundError:
            continue
        except Exception as e:
            log(f"env load warning for {path}: {e}", "WARN")


def telegram(text):
    """Best-effort Telegram delivery via the Pi bot. Never raises."""
    if NO_ALERT or DRY_RUN:
        log("(dry-run/no-alert) would send Telegram:\n" + text)
        return False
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
        log("Telegram not sent: TELEGRAM_BOT_TOKEN missing", "WARN")
        return False
    try:
        data = urllib.parse.urlencode(
            {"chat_id": chat, "text": text, "disable_web_page_preview": "true"}
        ).encode()
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/sendMessage", data=data
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            ok = json.loads(r.read().decode()).get("ok", False)
        log(f"Telegram alert sent: {ok}")
        return ok
    except Exception as e:
        log(f"Telegram send failed: {e}", "WARN")
        return False


# ----------------------------------------------------------------- state -----
def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except FileNotFoundError:
        return {"processed": {}, "refused": {}, "failures": {}}
    except Exception as e:
        log(f"state unreadable ({e}) — starting fresh", "WARN")
        return {"processed": {}, "refused": {}, "failures": {}}


def save_state(state):
    try:
        os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w") as f:
            json.dump(state, f, indent=2, ensure_ascii=False)
        os.replace(tmp, STATE_FILE)
    except Exception as e:
        log(f"state save failed: {e}", "ERROR")


# ------------------------------------------------------------------ gog ------
def gog(args, timeout=180):
    return subprocess.run(["gog"] + args, capture_output=True, text=True, timeout=timeout)


def find_pending():
    """Return [{id, subject, date}] of INBOX threads that look like Mapas de Fornecedores."""
    query = f'from:{JOE} subject:Fornecedores in:inbox'
    r = gog(["gmail", "search", query, "--max", "40", "--json"])
    if r.returncode != 0:
        raise RuntimeError(f"gog gmail search failed: {(r.stderr or r.stdout)[:300]}")
    try:
        threads = json.loads(r.stdout or "{}").get("threads", [])
    except json.JSONDecodeError:
        raise RuntimeError("gog gmail search returned non-JSON output")

    pat = re.compile(r"mapas?\s+de\s+fornecedores", re.I)
    out = []
    for t in threads:
        subj = t.get("subject", "") or ""
        if not pat.search(subj):
            log(f"skip (not a Mapa): {subj[:90]}", "DEBUG")
            continue
        out.append({"id": t.get("id"), "subject": subj, "date": t.get("date", "")})
    return out


def run_pipeline(msg_id):
    """Run the Mapas pipeline. Returns (exit_code, tail_output)."""
    t0 = time.time()
    try:
        # ALWAYS use the interpreter running this wrapper: the systemd unit's PATH can
        # resolve a different `python3` (e.g. Homebrew 3.14) that lacks openpyxl, which
        # makes the pipeline's content guard fail closed and permanently blacklist a
        # genuine Mapa (incident 2026-11-12, BOURBON).
        r = subprocess.run(
            [sys.executable, PIPELINE, msg_id],
            capture_output=True, text=True, timeout=PIPELINE_TIMEOUT,
        )
        out = (r.stdout or "") + (r.stderr or "")
        code = r.returncode
    except subprocess.TimeoutExpired:
        return 1, f"TIMEOUT after {PIPELINE_TIMEOUT}s"
    except Exception as e:
        return 1, f"launch failed: {e}"
    log(f"pipeline exit={code} in {time.time()-t0:.1f}s")
    if VERBOSE or code != 0:
        for line in out.strip().splitlines():
            log("  " + line, "DEBUG" if VERBOSE else "WARN")
    return code, out


# ------------------------------------------------------------------ main -----
def main():
    section(f"cousin-joe-auto run {datetime.now():%Y-%m-%d %H:%M:%S}")
    load_env()
    os.makedirs(os.path.dirname(LOCK_FILE), exist_ok=True)

    lock = open(LOCK_FILE, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("another run is in progress — exiting", "WARN")
        return 0

    state = load_state()

    try:
        pending = find_pending()
    except Exception as e:
        log(f"FATAL: cannot list mail: {e}", "ERROR")
        telegram(f"🧾 Cousin Joe auto: cannot read Gmail — {e}")
        return 1

    log(f"pending Mapa threads in INBOX: {len(pending)}")
    if not pending:
        log("nothing to do")
        return 0

    processed, refused, failed = [], [], []

    for item in pending:
        mid, subj = item["id"], item["subject"]
        if mid in state["processed"]:
            log(f"skip already-processed {mid} ({subj[:60]}) — awaiting archive retry")
            # Pipeline replied but archive may have failed: retry archive only.
            if not DRY_RUN:
                gog(["gmail", "messages", "modify", mid, "--remove", "INBOX", "--json"])
            continue
        if mid in state["refused"]:
            log(f"skip previously-refused {mid} ({subj[:60]}) — not a Mapa workbook", "DEBUG")
            continue
        if state["failures"].get(mid, 0) >= MAX_RETRIES:
            log(f"skip {mid}: {MAX_RETRIES} previous failures — parked", "WARN")
            continue

        log(f"processing {mid} :: {subj}")
        if DRY_RUN:
            log("  (dry-run) would run pipeline")
            continue

        code, out = run_pipeline(mid)
        if code == 0:
            state["processed"][mid] = {
                "subject": subj, "at": datetime.now().isoformat(timespec="seconds")
            }
            state["failures"].pop(mid, None)
            processed.append(subj)
            log(f"  ✓ processed: {subj}")
        elif code == 2:
            # exit 2 = content guard says "no valid Mapa workbook". That is only a
            # PERMANENT refusal when the guard actually inspected the sheets. If it
            # could not (missing openpyxl / unreadable download), it's a transient
            # fault — retry it instead of blacklisting Joe's real request forever.
            transient = ("openpyxl unavailable" in out) or ("unreadable xlsx" in out)
            if transient:
                n = state["failures"].get(mid, 0) + 1
                state["failures"][mid] = n
                failed.append(f"{subj} (attempt {n}, guard could not verify workbook)")
                tail = "\n".join(out.strip().splitlines()[-6:])
                log(f"  ✗ GUARD COULD NOT VERIFY attempt {n}: {subj}\n{tail}", "ERROR")
            else:
                state["refused"][mid] = {
                    "subject": subj, "at": datetime.now().isoformat(timespec="seconds")
                }
                refused.append(subj)
                log(f"  ⚠ refused (not a Mapas workbook): {subj}", "WARN")
        else:
            n = state["failures"].get(mid, 0) + 1
            state["failures"][mid] = n
            failed.append(f"{subj} (attempt {n}, exit {code})")
            tail = "\n".join(out.strip().splitlines()[-6:])
            log(f"  ✗ FAILED attempt {n}: {subj}\n{tail}", "ERROR")

        save_state(state)

    save_state(state)

    # ------------------------------------------------------------ report ----
    if processed or refused or failed:
        lines = ["🧾 Cousin Joe — Mapa de Fornecedores (auto)"]
        if processed:
            lines.append(f"✅ Processed & replied: {len(processed)}")
            lines += [f"  • {s}" for s in processed]
        if refused:
            lines.append(f"⚠️ Skipped (not a Mapa workbook): {len(refused)}")
            lines += [f"  • {s}" for s in refused]
        if failed:
            lines.append(f"❌ Failed: {len(failed)}")
            lines += [f"  • {s}" for s in failed]
            lines.append("Will retry automatically (max %d attempts)." % MAX_RETRIES)
        telegram("\n".join(lines))
    else:
        log("no changes to report")

    section("done")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        log(f"UNHANDLED: {e}", "ERROR")
        telegram(f"🧾 Cousin Joe auto crashed: {e}")
        sys.exit(1)
