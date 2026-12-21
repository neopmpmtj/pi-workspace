# Reminder routing: one table (Google Tasks), one event, one diary line

> Written 2026-11-05; rewritten 2026-12-21 when the jsonl store was retired. Reminders
> ("remind me to...", "lembra-me de...") become one Google Task on the list **Reminders**, a
> 15-minute Google Calendar event (so a timed reminder actually alerts), and a diary entry
> in the plan-manager journal. They are separate from `docs/INBOX.md`.

## How one message flows

1. `src/jev-classify.ts` asks the multi classifier **once per message** (13 questions) and
   shares the answer with every hook. Slash commands, code blocks, and a bare path or URL
   are skipped before any call.
2. `arbiter.py` picks one winner: `reminder_done` > `reminder` > `calendar`, then bands it:
   `act` (>= 0.85) writes, `hint` (>= 0.6) asks the user, otherwise an ordinary turn. Vetoes
   (`is_past_report`, `is_question`, `about_someone_else`, `is_change_or_cancel`) block at
   >= 0.7 and cap at `hint` from 0.5.
3. The extension of the winning class runs its node with `--classifier-json`, so the node
   does not classify again. The node's extractor is a second opinion: if it reads the message
   as another kind, the write becomes a hint.

`reminderNode.writer` is `tasks` or `off`. `tasks` is the one reminder path:
`do:reminder:tasks` (`gog tasks add` on the Reminders list) → `do:reminder:calendar`
(a 15-minute `Reminder: <title>` event, no freebusy check) → `do:reminder:journal`
(kind `reminder`, refs `gog-task:<id> gcal:<id>`). `reminder_done` runs
`do:reminder:tasks-done` (`gog tasks done`) then mirrors the words as a diary note with
ref `gog-task:<id>`. `off` routes nothing and the turn reaches the model.

The old `reminders.jsonl` store writer and its `/reminders`, `/reminder-done`,
`/reminder-undo` commands were retired on 2026-12-21; the table file is gone and
`decision-nodes/reminder/reminder_store.py` is no longer reachable from the CLI. Do not
bring the second table back.

Defaults: no time means 06:00 (or the next full hour when 06:00 today has passed); no date
means the next occurrence of a stated time — today while it is still ahead, tomorrow once
it has passed — and tomorrow 06:00 when no time was stated either. Google Tasks `due` is
the date; the local time lives in the task notes and now also in the calendar event's start.
`tasks done` matches an open task with >= 0.7, otherwise no-match with the pending list.

## Commands (CoS home)

| Command | Effect |
|---|---|
| `/calendar-undo` | delete the last event the calendar node created |
| `/jev-wrong <label>` | file the last message into `eval/jev-golden.jsonl` with the right label |

The node from a shell:

```bash
cd ~/.pi/decision-nodes/reminder
./route.py --text "Remind me to buy milk" --dry-run          # routes printed, nothing written
./route.py --text "Remind me to buy milk" --writer tasks     # task + 15-min event + diary
./route.py --text "I bought the milk" --writer tasks         # closes the matching task
```

There is no table subcommand anymore: the list lives in Google Tasks (tasks-agent / `gog
tasks list <listId>`, list title `Reminders`).

## Measure the classifier

```bash
cd ~/.pi/jev-classifier
python3 eval/jev-eval.py                  # cached; --no-cache to re-ask every phrase
python3 eval/jev-eval.py --lang pt
python3 eval/jev-eval.py --save eval/results-$(date +%F).json
```

Gate for any change to a class or the arbiter: **false acts stays 0**. Add every live miss to
`eval/jev-golden.jsonl` (`/jev-wrong` does it for you) before tuning.

## Failure modes

| Symptom | Cause |
|---|---|
| every reminder becomes a model turn | no `winner` in the classifier JSON (old jev-classifier) or `reminderNode.enabled` is off |
| `downgraded`, "second opinion" | the extractor read it as calendar or other; nothing written |
| `no-match` on "I did X" | no open task matched with >= 0.7; the pending list is shown |
| task created, event/journal failed | `gog` missing/unauthenticated or the journal CLI failed; the task still exists, re-run the message or fix and repeat |

## Notes for the live host

- `gog` must be on the service PATH: `~/.pi/agent/bin/gog` exists and `~/.local/bin/gog` is
  symlinked to it (`ln -sfn ~/.pi/agent/bin/gog ~/.local/bin/gog`). Check with the service
  PATH, not a tool shell:

  ```bash
  env -i HOME=$HOME PATH=$HOME/.nvm/versions/node/v24.21.0/bin:$HOME/.local/bin:$HOME/bin:/usr/local/bin:/usr/bin:/bin \
    bash -c 'command -v gog && gog --version'
  ```
- The journal mirror in `calendar/config.py` looks for `node` on PATH with the nvm path as
  fallback; `PI_PLAN_ACTOR=reminder-node` is set by the node so the entry's actor says who
  wrote it.
- One polling owner per bot token and one reminder writer remain the rule: never enable the
  hooks in a sibling home (it would double-write the task, event and diary entry).
