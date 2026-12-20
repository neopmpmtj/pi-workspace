# Invoice intake pipeline

*Enhancement plan · opened 2026-10-15 · project: `~/.pi/financials/`*

## Summary

A new scheduled component that finds invoice PDFs in Gmail, gates them by **sender**, extracts the line
items with **DeepSeek vision**, and records them into the `Financials` Sheet through `fin`. It replaces
the invoice parser inside the retired voice-diary app — a job that, by its own logs, **never once
succeeded**, and whose extraction core was worth keeping.

## Current behavior

Read from source, logs, and the live API on 2026-10-15.

- **The old parser** — `~/app/voice_diary_app/src/invoice_parser/`. Celery beat task every 10 minutes
  (`src/utter_it/celery.py:47-50`), loops over users with a Gmail token, searches **INBOX only** for
  subjects containing `invoice|fatura|factura|recibo`, excluding label `Facturas/Processadas`, max 20
  messages, requires a PDF attachment. **No sender filter** — no supermarket is named anywhere in code.
- **It never worked.** Every logged run ends `Invoice parser run complete: 0 PDFs parsed, 1 errors`;
  grep for `Parsing PDF invoice:` returns **zero matches, ever**. User 4's token is dead
  (`invalid_grant`); user 1's is fine but finds nothing. The log file stops 2026-08-26 14:45.
- **Its extraction core is clean and worth reusing**: `parse_pdf_invoice(pdf_data: bytes, filename)`
  (`services.py:53-112`) touches nothing but the LLM, and `pdf_parser/config.py:33-140` holds a
  20-rule prompt whose rule 19 demands **one line per printed article**, no merging. Output shape:
  `vendor_name, invoice_number, invoice_date, currency, line_items[{description, quantity,
  unit_price, discount, total}]`.
- **Why the migrated data had 1:1 duplicates**: that parser's single loop
  (`persistence.py:136-166`) wrote *both* `FinancialItem` and `HypermarketLineItem` per line, with the
  same index. Confirmed — the duplication was never two ingestion paths.
- **The Financials Sheet has no automatic intake.** `fin` records only what the agent is told.
- **The engine is available.** Live `GET https://api.deepseek.com/models` (2026-10-15) returns exactly
  `deepseek-flash` and `deepseek-v4-pro`. A synthetic-image probe against `deepseek-flash` returned
  `"red green blue"` correctly — **vision confirmed by execution, not documentation**.
- **Blocker found in the old path**: the app's `AI_OPENAI_API_KEY` account is out of credits
  (`credit_balance_exhausted`, voice log 2026-10-14), so the old parser could not have run even with a
  live Gmail token.

## Desired behavior

An invoice email from a known sender silently becomes rows in the Sheet. An invoice email from an
**unknown** sender is **held, surfaced to the operator, and processed after the answer** — never
dropped, and never asked about twice in the same breath. Every sender decision (allow or block) is a
permanent, visible row.

### When the two readings of a document disagree

The extraction is self-checked: the sum of the extracted line items must equal the invoice's own
printed total. A mismatch means the model included something it should not have — a Portuguese receipt
typically carries a *Poupança* (savings) block, deposit or carrier-bag lines, and a VAT breakdown,
**none of which are charges**. On a mismatch the pipeline escalates to a **second, different model for
an independent reading of the same document**, and arbitrates:

| DeepSeek's lines sum to its own total? | Second opinion says | Action |
| --- | --- | --- |
| yes | not consulted | **record** — the common case, one model call only |
| no | own lines sum to its own total **and** the same printed total | **record its lines** — self-consistent *and* the headline figure is corroborated twice |
| no | same printed total, but its own lines do not sum | **record the printed total as a single item**, flag the detail as disputed |
| no | a **different** printed total | **record nothing — ask the operator**, with both figures and the `Record as …` / `Discard` / `Show me` buttons |
| no | unavailable (no credits, API error) | **record nothing — ask the operator**, and say the second opinion could not be obtained |

Escalation is expected to be **rare**, so the extra cost is justified; it is never on the common path.
The second opinion may read the **original PDF** rather than the rasterised pages — a different model
reading a different rendering of the same document is a stronger check than the same pixels twice.

## Acceptance criteria

- [ ] An invoice from an allowlisted sender is found, extracted and recorded as **one
      `financial_records` row plus one `financial_items` row per invoice line**, with vendor →
      `merchant` (canonicalised through the merchant list), `invoice_date` → `transaction_date`, and
      each line's `quantity` / `unit_price` / `discount` / `total` → the matching columns.
- [ ] An invoice whose sender is **unknown** creates a `sender_pending` row and a Telegram
      notification with **Allow / Block / Later** buttons, and is **not** recorded yet.
- [ ] Pressing **Allow** moves the row to `sender_allow` **and** processes the held message in the
      same turn. Pressing **Block** moves it to `sender_block` and the message is never seen again.
- [ ] Pressing **Later**, or ignoring it, **does not lose the message**: it is asked again, and the
      same held message is still recorded once the answer finally arrives.
- [ ] Running the pipeline twice over the same mailbox produces **no duplicate rows**.
- [ ] A processed message is **labelled and archived** out of the inbox.
- [ ] Nothing in the pipeline can delete a row, a message or a label.

## Blast radius

| Touchpoint | What changes | Callers / consumers affected |
| --- | --- | --- |
| `~/.pi/financials/bin/invoices` | **new** — the pipeline | none |
| `~/.pi/financials/bin/` | gains a used-PDF quarantine dir + a state dir | none |
| `parameters` tab | gains `sender_allow` / `sender_block` / `sender_pending` rows | `fin merchant list`-style readers must ignore them; the agent must not treat them as merchants |
| Gmail (operator's own account) | a label is created/applied; processed messages are archived | **the operator's real mailbox** — the only outward-facing effect |
| systemd user units | **new** timer (+ oneshot service) | none |
| `fin` | may gain a `--source-ref` guarantee that already exists; no verb changes expected | `financials-agent` uses `fin` unchanged |
| `~/app/voice_diary_app` | **untouched** — the prompt is *ported*, not imported or refactored | the app is not connected in any way |
| `voicediary_db` | **untouched** | — |

## Contracts and compatibility

- **Dedup key**: `<gmail message id>#<sha1(attachment bytes)[:16]>`, and the pipeline's own state is
  keyed on **message + filename** with the content hash stored beside it.
  **This changed during the build, because the original plan was wrong.** It said to key on
  `<message id>#<attachment id>`, on the assumption that a Gmail attachment id is stable. It is not:
  **Gmail returns a different attachment id on every fetch for the same attachment** — verified
  2026-10-15 with three consecutive fetches of one message, three different 404-character tokens,
  identical filename and size. An id-keyed dedup would have re-recorded the same invoice on every run,
  forever. The content hash is the stable identity, and it additionally catches the same PDF arriving
  in two different messages. The old parser's bug — one PDF per message because it keyed on the message
  id alone — is avoided by keeping the filename in the key.
- **The Sheet's column order is the contract** — the pipeline writes only through `fin`, which
  resolves columns by header name and refuses unknown ones.
- **`source` = `receipt`** for invoices carrying product lines, `manual` otherwise; `type` = `expense`.
- **Gmail label**: a new label (proposed `Financials/Invoices`). The old `Facturas/Processadas` is not
  reused — it belongs to a different app and a different account context.
- **The operator's mailbox is modified.** Labelling and archiving are real, visible changes to real
  mail, and that is the one irreversible-feeling action here (it is trivially reversible in Gmail).

## In scope

- Gmail discovery, sender gating, attachment download, rasterisation, extraction, `fin` recording,
  labelling and archiving.
- The `sender_pending` → allow/block decision loop, with re-asking until answered.
- Seeding `sender_allow` from the operator's answers only.

## Out of scope

- **Modifying or reviving `~/app/voice_diary_app`** and **`voicediary_jev`**. The prompt is copied.
- **The retired `voicediary_db`** — not read, not written.
- **Classification / categories.** Still deferred.
- **Photographed (non-PDF) receipts** — the pipeline is attachment-driven; a photo in an email body is
  a different change.
- **Backfill of historical invoices.** Recommendation: start from the moment the pipeline is enabled
  (see open questions).
- **Business Accounts.** Unrelated store; no link.
- **Any delete path**, in the Sheet or in Gmail.

## Risk and reversal

- **Regression surface**: the pipeline writes to the same store the agent does, so a bad parse pollutes
  real totals. Mitigations: `fin`'s read-back verification, dedup on `source_ref`, and the fact that
  every created record is traceable to its Gmail message.
- **A wrong extraction is the real risk, not a crash.** The old prompt produces one line per article;
  if it misreads a total, the Sheet is wrong and nobody notices until a balance looks odd.
  **Mitigation: the extracted lines must sum to the invoice's printed total, with a second model
  consulted when they do not.** This is the single most valuable safety property in this change.
- **The second-opinion path is unverified today.** OpenAI is the chosen second opinion and the account
  is currently out of credits (voice log 2026-10-14), so that arm **cannot be exercised until the
  operator tops it up**. It must therefore **fail safe**: an unavailable second opinion means *ask the
  operator*, never *proceed anyway*. The provider is named in config, not hardcoded, so it can be
  swapped without touching the pipeline.
- **"Two models agree" is evidence, not proof.** Both are reading a model-generated rendering of the
  same document. The check reliably catches a stray savings or VAT line; it does not make the result
  infallible, and the plan does not claim otherwise.
- **Sender gating can deadlock**: if the operator never answers, messages accumulate. Accepted — held,
  not lost, and re-asked daily.
- **The mailbox effect**: archiving a message the operator wanted in their inbox. Reversible in Gmail;
  the label records that we did it.
- **Verification**: dry-run mode that reports what it *would* record without writing; then one real
  invoice from a known sender, checked against the PDF by eye before enabling the timer.
- **Rollback**: disable the timer → no new intake. Rows already written are hidden with a reason, never
  erased. Un-archive in Gmail if wanted.
- **Ship dark / staged / direct**: staged — manual run first, timer second.

## Hand-off

The rasteriser needs a dependency the host does not have (**no poppler, no ghostscript, no ImageMagick,
no pypdfium2, no PyMuPDF**). Recommendation: `pypdfium2` via `pip --break-system-packages`, which is
self-contained (bundles pdfium) and needs no root — the same route `pyyaml` took on 2026-10-11. The
alternative, `poppler-utils`, needs a `sudo` password on this host. **This needs the operator's
approval as a package install.**

## Decisions

- **D1 — 2026-10-15 — Engine: `deepseek-flash`.** The operator proposed it and was right: it is the
  official current id (renamed 2026-09-10) and it is natively multimodal. Verified live, not from
  docs: a synthetic image probe returned the correct answer. Rejected: OpenAI (account out of
  credits), Gemini (a working key exists in the app's `.env` but would have to be relocated and the
  prompt ported anyway), and `deepseek-v4-pro` (no image input documented).
- **D2 — 2026-10-15 — PDFs are rasterised to images first.** DeepSeek's API accepts **images only** —
  the Files API lists JPEG/PNG/GIF/WebP and the Responses API states *"File inputs are not supported"*.
  A PDF is therefore converted page by page. This also handles scanned receipts, which have no text
  layer for a text-extraction route to find.
- **D3 — 2026-10-15 — Sender lists live in `parameters`**: `sender_allow`, `sender_block`,
  `sender_pending`, one row per address. Visible, hand-editable, and a permanent record — the operator
  asked for exactly that: *"so that you/I have it on record."*
- **D4 — 2026-10-15 — The operator answers with buttons.** Allow / Block / Later, from Telegram.
  *"3 buttons."*
- **D5 — 2026-10-15 — Processed mail is labelled *and* archived.** *"4 archive also."*
- **D6 — 2026-10-15 — A held message is never lost.** It is re-asked until answered, and processing
  happens after the answer, not before.
- **D7 — 2026-10-15 — Sender filter, deliberately, this time.** The old parser had none; the operator
  asked for one, plus a detection path for the case it misses.
- **D8 — 2026-10-15 — The pipeline is deterministic and separate.** It is a script, not an agent turn:
  no model decides whether to run it, and only the extraction step is a model call.
- **D10 — 2026-10-15 — A mismatch escalates to a second opinion from a different model.** The
  operator: *"this is where a second opinion, a second image model, is justified … this will probably
  happen very seldomly so the extra cost is justified … use an intelligent solution and get the second
  opinion from a different model."* Escalation sits **off** the common path and never runs when the
  first reading is self-consistent.
- **D11 — 2026-10-15 — The second opinion is OpenAI**, chosen deliberately by the operator: *"that is
  the one I will be topping up soon and always on my radar."* It also happens to be the provider the
  original 20-rule prompt was written for, so that arm can send the raw PDF via `input_file` with no
  porting. **The provider name lives in config, not in code** — nothing is structurally locked to it.
- **D12 — 2026-10-15 — Unresolvable disagreement is never auto-recorded.** If the two models disagree
  on the printed total, or the second opinion cannot be obtained, the pipeline records nothing and asks
  the operator. Guessing is worse than waiting.
- **D14 — 2026-10-15 — The dedup key is content-addressed, correcting D6.** Gmail attachment ids are
  per-fetch tokens, not identities (three fetches of one attachment produced three different ids).
  Rows carry `<message id>#<sha1(attachment bytes)[:16]>`; state is keyed on message + filename.
- **D15 — 2026-10-15 — The dedup key is persisted immediately after a successful record**, before any
  labelling. The first version saved state at the end of the run, so a failure in between (a missing
  Gmail label, exactly what happened) left rows written and no record they existed. A re-run would have
  duplicated them. Label and archive are now best-effort and can never cost the dedup key.
- **D16 — 2026-10-15 — No buttons; the operator answers in words.** *"we will reply in words no
  problem forget buttons."* The bridge's button store is populated only by agent-authored replies
  (`outbound-buttons.js`), so a scheduled shell script cannot register a pressable action; making that
  work would mean changing a package-owned component. Notifications are plain text carrying
  `allow <addr>` / `block <addr>`.
- **D17 — 2026-10-15 — Enabled for real**: the Pingo Doce sender
  `facturaelectronica@pingodoce.pt` is allowlisted, the start line is 2026-10-15, and
  `financials-invoices.timer` runs the scan every 15 minutes. A recorded invoice notifies the operator.
- **D18 — 2026-10-15 — Archiving was silently broken and is now repaired *and* enforced.** `gog`'s
  `--remove` is **not repeatable**: `--remove INBOX --remove UNREAD` sends only `UNREAD`, so the label
  was applied, the call exited 0, the log claimed `labelled_archived`, and the message stayed in the
  inbox. Fixed to one comma-separated `--remove INBOX,UNREAD`. The breakage also exposed a
  second-order gap: the scan's search excludes `-label:Financials/Invoices`, so a labelled but
  unarchived message was **invisible to every later run** — the repair pass `archive_leftovers()` now
  archives anything under the label still `in:inbox` on every scan.

## Open questions

- **Backfill or start from now?** — **Resolved: start from now** (D13). Mirrors the operator's earlier
  decision on inbound mail — *"log none inbound from past: start from now"* — and avoids a flood of
  months-old invoices arriving at once.
- **Re-ask cadence.** — **Resolved: immediately on first sight, then once a day** (D13).
- **Label name.** — **Resolved: `Financials/Invoices`** (D13).
- **Cross-check tolerance.** *Resolved by D10–D12* — escalate for a second opinion, record only what
  is corroborated, ask when it is not. The residual question is the **numeric** tolerance: proposed
  **±€0.02**, since Portuguese shelf prices are VAT-inclusive and line totals should be exact, so a
  larger drift means a real misreading rather than rounding.
- **Multi-page PDFs** — the rasteriser handles them page by page and every page is sent, but the path
  is **untested against a real multi-page invoice** (the Pingo Doce invoices are single-page; a
  Continente one may not be).
- **The OpenAI second opinion is still unexercised** — the account has no credits, so the whole
  escalation branch has only ever been read, never run. It fails safe (ask the operator), but it is
  untested code until the account is topped up.
- **Initial `sender_allow` seed.** Merchant names are in the Sheet; **email addresses are not**, and the
  old app's per-user tokens never revealed them. So the list starts empty and the first invoices queue
  for identification — which is the behaviour the operator asked for.
- **Non-supermarket invoices** (the old data included DigitalOcean, Eleven Labs). Same pipeline, no
  special-casing — but unconfirmed whether those senders are wanted.
- **What happens on a repeat of the same vendor's monthly invoice** — different message id, so a new
  row, which is correct, but worth stating so it is not mistaken for a duplicate.
