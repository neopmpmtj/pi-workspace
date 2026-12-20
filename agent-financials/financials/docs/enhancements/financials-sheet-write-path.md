# Financials sheet write path

*Enhancement plan · opened 2026-10-15 · project: `~/.pi/financials/`*

## Summary

The `Financials` Google Sheet is now the store of record for the operator's own money, but it is
static: it was populated once by a migration and **nothing writes to it**. This change adds a wrapper
as the only write route to the Sheet, and a subagent that records money out and money in through it.
Categorisation is deliberately deferred.

## Current behavior

Read from the store, the Sheet, the migration script and the source Django model on 2026-10-15.

- **Store**: Sheet `Financials`, id `1DoR-yCeDKj8xFEN5MGQlTucg8QVtx8hD8whDNwICr-M`, in Drive folder
  `1yJhtigf_mZXrR_LdoxSkATDwXuPkxM5s`. Three tabs — `financial_records` (12 cols),
  `financial_items` (18 cols), `parameters`. Headers written, row 1 frozen.
- **Data**: 87 records and 532 items, migrated 2026-10-15 from `voicediary_db` and verified
  (per-currency totals exact; 13 records + 3 items soft-deleted). Pointer and counts in
  `~/.pi/financials/store.json`, which states plainly: *"No writer exists yet: nothing updates this
  Sheet automatically."*
- **Direction exists already.** `src/financial_parser/models.py` declares
  `type = CharField(choices=[("expense", "Expense"), ("income", "Income")], default="expense")`, and
  documents `amount` as `"Amount (positive)"`. The model's own docstring calls the tables *"extracted
  financial entries (expenses and income)"*. In the data, **all 532 rows are `expense`** — no income
  row has ever existed. So the field is prepared and unused; **no schema change is needed**.
- **Dedup rules exist in the source and are NOT enforced in the Sheet**:
  `uniq_user_source_item_financial_record_notnull` (user + source item, `status='success'`) and
  `uniq_financial_record_item_index` (record + item index).
- **Test coverage for this area: none.** No project tests exist for `financial_parser` (a search of
  `~/app/voice_diary_app` outside `.venv` returns no `test*.py` for it). The Sheet has no code, so it
  has no tests either. This is the main risk carried into the section on verification.
- **Consumers today: none.** No automation reads or writes the Sheet.
- The source database is left untouched and is now redundant: the app stack
  (`utter-it-uvicorn`, `utter-it-celery`) still runs, but its Gmail token has been dead since
  ~2026-10-06 (`invalid_grant`), so nothing new has been written there since 2026-10-05.

## Desired behavior

The operator (through the subagent) can record a spend or a receipt in plain language and have it
land in the Sheet as one `financial_records` row with one or more `financial_items` rows under it,
with `type` set to `expense` or `income` accordingly — and can later have a row corrected without
anything being erased.

Money out and money in are distinguished by `type`, **never by the sign of `amount`**: amounts stay
positive.

## Acceptance criteria

- [ ] A spoken expense ("went to the gas station, €100, one euro per litre") lands as a record plus
      one item carrying `amount` 100, `quantity` 100, `unit_price` 1, `currency` EUR,
      `transaction_date`, `type = expense`.
- [ ] A spoken income ("received €50 for plumbing work at my neighbour's house") lands as an item with
      `type = income`, `amount` 50 — and does **not** alter the expense total.
- [ ] `SUMIFS` by `type` on `financial_items` returns the two totals and their difference, with no
      helper column.
- [ ] Re-recording the same source document is refused, not silently duplicated.
- [ ] The subagent cannot reach Google except through the wrapper.
- [ ] No verb anywhere in the wrapper can delete a row, a tab or a file.
- [ ] An existing row can be corrected, and the correction is traceable.

## Blast radius

| Touchpoint | What changes | Callers / consumers affected |
| --- | --- | --- |
| `~/.pi/financials/bin/` | **new** wrapper (proposed name `fin`) | none — new |
| `~/.pi/agent/agents/` | **new** agent file for the financials subagent | none — new; discovered automatically by Pi |
| `~/.pi/financials/store.json` | gains the wrapper's id/prefix conventions | the wrapper reads it; the migration script already reads it (unchanged fields) |
| `~/.pi/financials/docs/` | this file | none |
| Sheet `Financials` | new rows appended by the wrapper | nobody reads it yet |
| 532 migrated rows | **untouched** | — |
| `voicediary_db` | **untouched**; still read-only to this project | — |
| `~/app/voice_diary_app` | **untouched** | — |

Purely additive: no existing file is modified, and no existing behaviour changes.

## Contracts and compatibility

- **The Sheet's column order is the contract.** `financial_records` has 12 columns and
  `financial_items` 18; the wrapper must resolve columns by header name, not by position, and refuse
  a write naming a column that does not exist.
- **Existing ids stay.** The migration produced `fr-001…fr-087` and `fn-001…fn-532`; new ids continue
  from the maximum (`next_id` derives from the highest existing id, never from a row count, so a gap
  or a hand-added row cannot cause a collision).
- **`legacy_id` is migration-only.** Rows created by the wrapper leave it blank.
- **Writes go through `gog sheets batch-update --data-json`.** The plain `sheets update` syntax treats
  commas as row separators and pipes as cell separators, which silently corrupts any value containing
  a comma — a known trap recorded on 2026-10-14. `--data-json` is not optional.
- Nothing outside this project consumes the Sheet, so there is no consumer to notify.

## In scope

- The wrapper: `read`, `append`, `update`, `log`. No delete verb of any kind.
- `type` set to `expense` or `income`; `amount` remains positive.
- The two source dedup rules carried into the wrapper (duplicate source document refused; one item per
  index within a record).
- The subagent, created in this same change — it is the writer's only user, and without it the wrapper
  cannot be exercised end to end.
- Enforcing `gog --readonly` on reads, so a read path cannot mutate.
- Traceability of a correction (decision D7).

## Out of scope

Deliberately deferred, named so they are not quietly absorbed:

- **Classification and categories.** The `categories` vocabulary in `parameters` still holds only the
  five one-off values the old parser produced (`Material`, `Serviço Google`, `Assinatura`, `Food`,
  `Pellets`) with 525 of 532 rows blank. Explicitly deferred by the operator: *"we will get to the
  classification later."* Also deferred: validating `currency` against `parameters.currencies`.
- **Anything to do with Business Accounts.** No link, no consolidation: the accounts Sheet holds client
  work, and its revenue is not connected to the entries here.
- **Reconciliation** against bank statements, and any period/balance reporting beyond two `SUMIFS`.
- **Automation.** No scheduled pass; the subagent is invoked by conversation.
- **The voice-diary database and app.** Not read, not written, not decommissioned by this change.
- **Receipt capture, OCR, or Gmail ingestion.** Entries arrive by conversation.
- **Re-importing hypermarket line detail** — already folded into `financial_items` at migration.

## Risk and reversal

- **Regression surface**: there is no test coverage for this area at all — neither for the source
  finance tables nor for the Sheet. Everything the wrapper asserts about the Sheet's shape is
  unverified by tests today; the only guarantee is that the migration verified the current 87/532 rows.
- **Highest-risk behaviour**: appending to a range without clearing it, which is how the migration
  corrupted the accounts sheet's `parameters` tab on 2026-10-14 (a repair cleared a region it did not
  fully re-seed). The wrapper must never clear a region it is not re-seeding in full.
- **Second-highest**: a comma or pipe in free text silently splitting across cells if any write path
  bypasses `--data-json`.
- **Verification**: read the appended range back and compare against what was written, as the migration
  script already does — the same shape of check, per write, not just once. Implemented as D10.
  **A lesson from building it:** the migration's first verification compared amounts *in Python* and
  reported success while knowing nothing about how the Sheet stored them, so it would have passed even
  if every amount were text. Verification must be done by the system under test, not by the caller's
  arithmetic — hence the `ISNUMBER`/`SUMIFS` probe.
- **Rollback**: nothing is destructive. There is no delete verb; a bad row is hidden, never erased, so
  a wrong write is recovered by a correcting update. Removing the new `bin/` and the agent file returns
  the install to today's state, with the 532 migrated rows untouched.
- **Ship dark / staged / direct**: direct. The surface is new, nothing depends on it, and there is no
  earlier behaviour to break.

## Hand-off

**None.** The direction field (`type`) already exists with `expense` / `income` choices, and no other
schema work is required by this change. The remaining deferred items — classification vocabulary,
currency validation — would be schema/vocabulary work, and are out of scope here; if they are picked
up, they belong to `eliciting-project-model`, not this document.

## Decisions

- **D1 — 2026-10-15 — The plan lives in the project, not in the shared docs tree.**
  `~/.pi/financials/docs/enhancements/`, overriding this skill's `docs/enhancements/` default.
- **D2 — 2026-10-15 — One record per source, always.** Every entry creates a `financial_records` row
  with items under it, whether the source is a receipt, an invoice or a spoken note, so a spoken entry
  and a supermarket receipt have the same shape and every item has a parent.
- **D3 — 2026-10-15 — Direction lives in `type`, not in the sign.** The field already carries
  `expense` / `income` choices; `amount` stays positive, matching the model's own contract. Rejected:
  a new `direction` column (redundant), and signed amounts (a minus sign is easy to lose by hand and
  ambiguous between a spend and a refund).
- **D4 — 2026-10-15 — The wrapper is the only route to the Sheet.** The subagent never calls `gog`
  directly, mirroring the accounts agent's rule.
- **D5 — 2026-10-15 — No delete verb, of any kind, for rows, tabs or files.**
- **D6 — 2026-10-15 — Dedup comes from the source database's own rules**, not from a new invention:
  one successful record per source document, and one item per index within a record.
- **D7 — 2026-10-15 — Corrections must be traceable.** A row may be corrected; the previous value is
  preserved somewhere queryable (shape decided during implementation — a log tab is acceptable;
  a full audit-tab design is not part of this change).
- **D8 — 2026-10-15 — The subagent ships in this change**, because a writer with no caller cannot be
  verified end to end.
- **D9 — 2026-10-15 — Agent-only.** No scheduled automation in this change.
- **D10 — 2026-10-15 — Every write is read back and compared, unconditionally.** After appending or
  updating, the wrapper reads the same cells and compares them one by one against what was sent; any
  mismatch is a hard failure and the write is reported as *not confirmed*. Confirmed by the operator
  as the preferred rule over a cheaper conditional version (read back only when a value looks risky),
  because a condition about which values are dangerous is itself a thing that can be wrong.
  **A read-back cannot prove what a cell's storage type is** — `gog sheets get -j` stringifies every
  value, so `1.29` and `"1.29"` are indistinguishable. Type is proven only by making the Sheet
  compute on it (`ISNUMBER`, `SUMIFS`), which is what the migration script's `probe_types` now does.
- **D11 — 2026-10-15 — The wrapper never removes the two smoke-test rows it created.** They are
  hidden (`is_deleted=TRUE`) with a reason, and left in place, because D5 says rows are hidden and
  never erased — including the wrapper's own mistakes.
- **D12 — 2026-10-15 — A merchant list, owned and enforced by the wrapper.** The operator's reason:
  *"majority of the time I will be speaking and sometimes the transcription may get it wrong, so the
  agent must have a list to compare to."* Stored in `parameters` as **one row per canonical name**
  (`key = merchant`) plus **one row per known variant** (`key = merchant_alias`, canonical in `notes`)
  — not one comma-separated cell, because two existing names contain commas.
- **D13 — 2026-10-15 — The wrapper canonicalises; the agent does not have to remember to.** `fin
  record --merchant` resolves the name through the list (normalising case, accents and punctuation),
  reports how it resolved, and adds a genuinely new name itself. Enforcement beats memory: a
  transcription slip is corrected even if the caller never reads the list.
- **D14 — 2026-10-15 — New merchants are added automatically, not asked about.** Confirmed by the
  operator. The correction path is a later `fin update` on the row.
- **D15 — 2026-10-15 — `rename` is the deliberate, rare operation**, and is the only merchant action
  requiring `--reason`, because it rewrites every row carrying the old name. `alias` is the cheap one.
  Operator asked for it directly: *"You added two verbs ... what about alter/update?"*

## Open questions

- **The wrapper's name.** Implemented as `fin`, mirroring `ba` for the accounts project. Confirm or rename.
- **What `source` says for a new entry.** Implemented as `manual` (the migrated rows carry `receipt`
  or `expense`). Still unconfirmed by the operator.
- **What `record_name` should hold** for a spoken entry. Implemented as `--name`, else `--merchant`,
  else the description. Unconfirmed.
- **How much the subagent should ask before writing.** Implemented as "copy what was said; ask only
  when the direction of the money is genuinely ambiguous". Unconfirmed.
- **The change trail lives in a log file, not a tab** — `~/.pi/logs/financials/changes.jsonl`.
  Queryable by grep, but not visible in the Sheet. A `change_logs` tab was explicitly allowed by D7
  and deliberately not built, since adding a tab is schema work. Revisit when the operator wants to
  *see* the trail rather than query it.
- **`fin summary` and the Sheet's `SUMIFS` disagree on hidden rows** — summary excludes them, a bare
  `SUMIFS` includes them. Documented in the agent file; a sheet-side convention (always adding
  `is_deleted="FALSE"`) would settle it.
- **`discount`** is a column that exists but was near-empty in the source (non-zero on 76 of 532 rows).
  Not part of this change; noted so it is not mistaken for a required field.
