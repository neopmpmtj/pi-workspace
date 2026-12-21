# Node: `reminder`

> 2026-11-05, writer split 2026-11-07; **jsonl store retired 2026-12-21**.
> "Remind me to...", "lembra-me de..." become one Google Task on the Reminders list, a
> 15-minute Google Calendar event, and one diary entry in the plan-manager journal.
> "I bought the milk", "já paguei a luz" close the matching open task (and add a diary
> note). Separate from `docs/INBOX.md`: reminders are not plans.

```
your input
   │
   ├─[1] clean       strip the harness markup pi adds
   ├─[2] classify    ONE JEV request (or --classifier-json from the harness)
   │                 arbiter winner: reminder_done > reminder > calendar, band act/hint/none
   ├─[3] route       config.router(row)
   ├─[4] execute     writer tasks:  reminder       -> do:reminder:tasks, do:reminder:calendar,
   │                                                  do:reminder:journal
   │                               reminder_done  -> do:reminder:tasks-done, do:reminder:journal
   │                 writer off:    nothing runs; the turn reaches the model
   └─[5] log         one JSON line in verdicts.jsonl: metadata, never the text
```

## Destinations (writer `tasks`, the one writer)

| Winner, band | Destinations |
|---|---|
| `reminder`, act | `do:reminder:tasks` (`gog tasks add` on Reminders) → `do:reminder:calendar` (15-min `Reminder: <title>` event) → `do:reminder:journal` (kind `reminder`, refs `gog-task:<id> gcal:<id>`) |
| `reminder_done`, act | `do:reminder:tasks-done` (`gog tasks done`) → `do:reminder:journal` (kind `note`, ref `gog-task:<id>`) |
| either, hint | `hint:reminder` / `hint:reminder_done`; nothing written |
| anything else, or writer `off` | ordinary turn |

Defaults: no time is 06:00, or the next full hour when 06:00 today has passed; no date is
**the next occurrence of a stated time** — today while that time is still ahead, tomorrow
once it has passed ("remind me at 9" at 08:21 is today 09:00, at 10:00 it is tomorrow
09:00). With no time stated either, a bare "remind me to buy milk" is tomorrow 06:00.
The event lasts 15 minutes; no freebusy check. A "done" needs a match of at least
0.7, otherwise `no-match` with the pending list. The extractor's `kind` is a second opinion:
`calendar_request` or `other` downgrades the write to a hint.

## The switches

`~/.pi/config.json` holds `reminderNode`:

| Field | Default | Effect |
|---|---|---|
| `enabled` | — | the hook runs at all |
| `mode` | `"route"` | `"dry"` classifies and routes, runs nothing |
| `print` | true | screen trace |
| `writer` | `"tasks"` | `tasks` = Google Task + 15-min event + diary; `off` = route nothing |

`writer: off` gates the deterministic path whole: the node routes nothing. JEV still
classifies and the verdict still lands in `verdicts.jsonl`; the harness then finishes no turn,
and the message reaches the model as an ordinary turn with no hidden block. A leftover
`writes: false` is `off`; a retired `store` value maps to `tasks`. Same switch from a shell:
`REMINDER_WRITER=off`, or `route.py --writer off` / `--no-writes`.

The old `reminders.jsonl` table, its `store` writer and the `/reminders`, `/reminder-done`,
`/reminder-undo` commands were retired on 2026-12-21. Google Tasks (list `Reminders`) is the
one table; `reminder_store.py` stays only because the legacy store code and its offline
tests still call it — the CLI cannot select it.

## Run it by hand

```bash
./route.py --text "Remind me to buy milk" --dry-run    # classify + route, write nothing
./route.py --text "Lembrar-me de pagar a luz" --writer tasks
./route.py --text "I bought the milk" --writer tasks
./route.py --json --text "..."                         # for the extension
```

`GOG_DRY_RUN` at the top of `config.py` sends `--dry-run` to every gog write.

## Tests

```bash
python3 -m unittest discover -s tests
```

Store fold, defaults, validator, second opinion, router, done matching, tasks writer, the
15-min event, the journal mirror. No network. Harness side: `test/reminder-node.test.ts` in
the CoS home.

## Files

| File | Purpose |
|---|---|
| `config.py` | **Variable part.** router, destinations, extractor, validator, matcher, journal mirror call |
| `route.py` | **Invariant part.** clean → classify → verdict → route → execute → log, plus the CLI |
| `reminder_store.py` | Legacy append-only table + fold (kept for the offline store tests; not reachable from the CLI) |
| `verdicts.jsonl` | The log (gitignored) |
| `.../extensions/reminder-node/index.ts` | The hook |
| `.../src/reminder-node.ts` | Spawns the node, parses the JSON, builds the trace and the hidden block |
