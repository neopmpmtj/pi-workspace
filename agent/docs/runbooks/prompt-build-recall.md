# promptBuild recall — the previous session's last exchanges, already in context

Answers "what did we work on last session?" on the first turn of a new session, with no
file lookups: `sections.prompt_build_recall` is written into the system prompt before the
run starts.

## Where it lives

| Piece | File |
| --- | --- |
| Setting | `~/.pi/prompt-build-config.json` → `promptBuild.recall` |
| Parser | `agent/src/prompt-build.ts` (`promptRecallFromSection`) |
| Renderer | `agent/extensions/prompt-build/index.ts` |
| Text producer | `agent/scripts/get-last-session-id/get-last-session-id.py` |
| Script config | `agent/scripts/get-last-session-id/config.json` — presentation only (timestamps, header style) |
| Sample | `prompt-build-config.sample.json` (`recall.enabled: false`) |

**One knob.** `last-n-interactions` lives only in `prompt-build-config.json`. The extension passes it
as `-n`, and the script falls back to the same value when run by hand — `-n` overrides both.
The script's own `config.json` deliberately has no `last-n-interactions` key, so the two cannot drift.

## The setting

```json
"promptBuild": {
  "enabled": true,
  "recall": { "enabled": true, "last-n-interactions": 3, "maxChars": 6000 },
  "2-Development": { "enabled": true, ... }
}
```

- `enabled` — only boolean `true` counts. Missing/`false` = no recall section at all.
- `last-n-interactions` — how many me→you exchanges of the previous session (default 3). `0` is off.
- `maxChars` — soft cap on the block: oldest exchanges are dropped first, then the head is
  truncated with `…[truncated]`. `0` or missing = no cap.

It is **not a sixth promptBuild option**. Only one option may be enabled at a time, so a
sixth "Recall" mode would switch Development mode off. This is a sibling key, so it stacks
with any mode. Read fresh on every run — no restart.

## Which session is "the previous one"

The newest `.jsonl` in this session's own directory (`ctx.sessionManager.getSessionDir()`)
that is not the file the current run is writing. That is "the last session with this same
cwd + agent home", which is the useful definition: a sibling agent's sessions and other
projects stay out of it.

## Cost and caching

The script runs once per (previous file, mtime, last-n-interactions, maxChars) and the block is
memoised in the extension process: first turn ≈ 100 ms for the python call, later turns
≈ 2 ms. The text is identical for the whole session, so it stays in the provider's prompt
cache instead of being re-billed at full input price.

## Checks

```bash
# the text on its own (same renderer, no pi turn)
~/.pi/agent/scripts/get-last-session-id/get-last-session-id.py -n 3 --max-chars 6000

# parser + extension behaviour, no LLM
cd ~/.pi/agent && node --test test/prompt-build.test.ts && npm run typecheck

# after a real new session: the block must be in the transcript
grep -o 'prompt_build_recall' ~/.pi/agent/sessions/--home-pmpmt-.pi-agent--/<newest>.jsonl | head -1
```

## Failure modes

| Symptom | Cause |
| --- | --- |
| No recall block on a fresh install | `promptBuild.recall.enabled` is not `true` in the live file (the sample ships it off) |
| No recall block, everything else fine | no earlier session in that directory yet — nothing to recap |
| `promptBuild recall: …` notice | the python script failed (missing file, unparseable session); the run continues without the block |
| Block missing after editing the config | the mode line is broken too — check `pi-config get promptBuild` for a conflict |
