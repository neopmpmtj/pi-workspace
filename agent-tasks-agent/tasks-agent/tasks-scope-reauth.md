# Re-authorize gog with the Google Tasks scope

Blocker (2026-12-08): the stored OAuth token for `neopmpmtj@gmail.com` has scopes
`calendar, docs, drive, gmail, sheets` — **no `tasks`**. Every `gog tasks` call fails with
`403 insufficientPermissions: Request had insufficient authentication scopes`.
`gog tasks lists` therefore cannot even be read.

## Option A — run in a normal terminal (browser flow, one command)

```
gog auth add neopmpmtj@gmail.com \
  --services "calendar,docs,drive,gmail,sheets,tasks" \
  --force-consent
```

Existing services are listed again on purpose: re-adding replaces the stored scope set, so
dropping one would revoke it.

## Option B — headless two-step (URL already generated, state file on disk)

State: `~/.config/gogcli/oauth-manual-state-VdfQ86nnGWuesv8ucXSDws4jF48dvi_qC4F8bAEqIos.json`

1. Open the auth_url produced by step 1 (also in this session's log). Approve.
2. The browser lands on `http://127.0.0.1:36679/oauth2/callback?code=...` and shows an error —
   that is expected. Copy the **whole address bar URL**.
3. Exchange it:

```
gog auth add neopmpmtj@gmail.com \
  --services "calendar,docs,drive,gmail,sheets,tasks" \
  --force-consent --remote --step 2 \
  --auth-url '<pasted redirect URL>'
```

## Verify

```
gog auth list --json      # scopes must include https://www.googleapis.com/auth/tasks
gog tasks lists --plain   # id + title of the `Reminders` list
```

## Task to add once authorized

Reminders list, title `Come back to the plants question`, due `2026-12-09T06:00:00Z`
(Google Tasks keeps the date only — time is likely dropped), notes:

> Pedro asked whether a sibling agent takes care of the plants - none does (roster:
> web-master, tasks-agent, lan-agent, image-describer, audio-creator,
> sm-google-workspace). Possible he meant plans, or open while we were planning
> tui-session-mirror. Reminder created by the COS agent because reminderNode is disabled.
