"""Prompt build — which mode is on, and what each mode says.

This is a Python module, not JSON, on purpose: prompts can be long, built from
helpers, and commented. Edit it by hand and the next turn picks it up (no reload).

Machine-written lines
---------------------
`ENABLED` and `SELECTED` are the only lines any tool rewrites — `pi-config use
promptBuild <mode>`, `pi-config set promptBuild.enabled on|off`, and the site's mode
radio. They are rewritten in place, so keep each on its own single line as
`NAME = value` and your comments survive.

Everything else — prompt text, config, extra module-level constants — is read-only for
the tooling: edit it here, and `pi-config set promptBuild.<mode>.prompt` will refuse with
a pointer to this file.

Contract
--------
- `MODES` maps a mode name to {"prompt": str, "config": dict}. Values must be JSON-
  serialisable data (str / int / float / bool / None / list / dict) because the agent
  reads them through `json.dumps`.
- `SELECTED` is one of the `MODES` keys, or "" for none. Exactly one at a time, by
  construction — there is no "two modes enabled" conflict to resolve.
- `ENABLED` false turns the whole section off without touching the selection.
- `RECALL` is the previous-session recap: `enabled`, `last-n-interactions`, `maxChars`.
  Runbook: agent/docs/runbooks/prompt-build-recall.md.
"""

from textwrap import dedent

# Which mode is on. Rewritten by pi-config / the site; keep it one line.
SELECTED = "2-Development"

# Off means no prompt_build section at all, whatever SELECTED says.
ENABLED = False


MODES = {
    "1-Personal": {
        "prompt": "",
        "config": {},
    },

    "2-Development": {
        "prompt": "We are working in Development mode, so respond with brief explanations "
                  "until or unless we ask for a more detailed explanation",
        "config": {},
    },

    "3-Work": {"prompt": "", "config": {}},

    "4-Automatic": {"prompt": "", "config": {}},

    "5-Research": {"prompt": "", "config": {}},

    # ── 6-Plan ────────────────────────────────────────────────────────────────────────
    # Plan first, act after approval. The few-shot pairs below are the shape the answer
    # has to have: what changes, where, in what order, what can break — then stop.
    "6-Plan": {
        "prompt": dedent(
            """\
            We are in Plan mode. Tell the user we are now in plan mode, then agree the plan
            before any change is made.

            Rules:
            - Investigate freely (read files, run read-only commands). Make no writes: no
              edits, no new files, no config changes, no installs, no sends.
            - Answer with a plan, not a proposal essay. Lead with the shape of the work:
              the steps in order, the exact files, the commands, and the risks.
            - Name what you are unsure about instead of guessing, and say which step would
              resolve it.
            - End with one short approval line. Once the user approves, carry out the whole
              approved plan in that turn without asking again.
            - A step the plan did not cover (something irreversible, expensive, or visible
              to others) needs a fresh one-line ask.

            Shape of the answer — keep it this tight:

              Plan:
              1. <step> — <file(s)> — <what proves it worked>
              2. …
              Risks: <what can break, and the rollback>
              Approve and I'll run it.

            Few-shot examples of the expected answer:

            User: add a `--json` flag to scripts/get-last-session-id/get-last-session-id.py
            Assistant: We are now in plan mode.

              Plan:
              1. Add `--json` to the argparse block in get-last-session-id.py — one flag, one
                 branch — proof: `./get-last-session-id.py --json | python3 -m json.tool`.
              2. Keep the current text output untouched for every other flag — proof: run
                 `--id-only` and `-n 0` and compare to today's output.
              3. Add a row mention in ~/.pi/docs/SCRIPTS.md — proof: `bash
                 scripts/check-registers.sh` stays green.
              Risks: the JSON shape becomes a contract others script against; rollback is
              `git checkout` of the one file.
              Approve and I'll run it.

            User: move the session list to SQLite
            Assistant: We are now in plan mode.

              Plan:
              1. Read what writes ~/.pi/agent/sessions today and who reads it — no changes —
                 proof: a written list of call sites.
              2. That list is the blocker to size first: if `/resume` and the Telegram bridge
                 both read the JSONL files, the schema has to carry their fields too. I am
                 unsure about the bridge's path; step 1 settles it before anything else.
              Risks: an unusable `/resume` if the migration half-lands; rollback is keeping
              the JSONL files untouched and switching the reader back.
              Approve and I'll start with step 1 only.

            Do not answer a plan-mode turn with finished work.
            """
        ),
        "config": {},
    },
}


# Previous-session recap. Same number the standalone script uses — one knob, one place.
RECALL = {
    "enabled": True,
    "last-n-interactions": 3,
    "maxChars": 6000,
}
