# Photographed receipt intake

*Enhancement plan · opened 2026-10-15 · project: `~/.pi/financials/`*

## Summary

An image in — a photograph or a scan of a purchase document — becomes rows in the `Financials` Sheet
through the same reading, the same self-check and the same `fin` write path the email pipeline already
uses. It is the fallback for the case the email pipeline structurally cannot reach: **a dealer who has
no way to send the invoice by email**, where the expense still has to get in.

## Current behavior

Baseline read from source on 2026-10-15, not from memory.

- **The only automatic intake is email.** `~/.pi/financials/bin/invoices scan` searches
  `(subject:invoice OR subject:fatura OR subject:factura OR subject:recibo) has:attachment filename:pdf
  -label:Financials/Invoices after:<date>` with the window bounded to 30 days, gates the sender through
  `parameters` rows `sender_allow` / `sender_block` / `sender_pending` (unknown → held and asked about,
  never dropped), downloads the PDF with `gog gmail attachment`, rasterises it with `pypdfium2`, reads it
  with `deepseek-flash` vision against the ported 20-rule prompt, **reconciles** the lines against the
  document's own printed total (±€0.02), escalates to `gpt-4o` on a mismatch, and records through `fin`
  with `--source-ref <message id>#<sha1(bytes)[:16]>`, `--source-file <filename>`, `--source receipt`.
  On success the message is labelled `Financials/Invoices` and archived, and the operator is notified.
  `financials-invoices.timer` runs it every 15 minutes (`OnCalendar=*:0/15`, `Persistent=true`).
- **`invoices extract <path>`** reads a local **PDF** end to end and prints what would be recorded.
  Never writes. **No image input.**
- **`fin record` is the only write path** and it already carries what this change needs:
  `--source-ref`, `--source-file`, `--source`, `--force`, `--extra-items`. It refuses a live record with
  the same `source_ref` outright, and it has a second guard — type + amount + currency within
  `NEAR_DUP_WINDOW` (**15 minutes**, measured from `created_at`) — for a double-tapped spoken entry.
  `SOURCE_VALUES = ("manual", "receipt", "expense", "invoice")`, default `manual`.
- **There is no image input anywhere in Pi.** Today's Worten receipt (€24.99, printed 2026-10-06) was
  recorded **manually by `financials-agent` reading the Telegram photo conversationally** — `fr-095` /
  `fn-546`, `source_ref` = the receipt's own document number `FS AUT008/077395`, `source_file` left
  **blank** because the photo is a temp Telegram attachment. It worked. Nothing about it is repeatable:
  no self-check, no second opinion, no dedup key of ours, no durable copy of the image, and the reading
  depended on the agent's own vision rather than the pipeline's prompt.
- **Prior art outside Pi, deliberately not wired in** (read-only reconnaissance, 2026-10-15):
  `~/.openclaw/workspace/skills/invoice-photo-to-pdf/` (+ 16 KB `scripts/build_invoice_pdf.py`) does
  vision OCR, **overlap-merges two shots of one tall invoice** (find the shared band, merge to one
  continuous line list, count a row once, never invent rows), re-verifies every number with a second
  model, and emits a re-typed A4 PDF which it emails to the operator.
  `~/.openclaw/scripts/` contains **nothing** receipt-related (token dashboards only).
  `~/.openclaw/skills/process-emails/` is a read-only Gmail digest — it owns a sender registry where
  `invoice` is a category, but it is not a parser.
- **Neither existing overlap guard can see the case that matters**: the same purchase recorded from a
  photo on Tuesday and again from the dealer's emailed invoice on Friday. Different documents, different
  `source_ref`s, and days apart — so neither the exact-match refusal nor a 15-minute window fires.
- **No tests exist in this project.** Verification is by real runs against the real Sheet, and `fin`
  reads every write back cell by cell.

## Desired behavior

The operator hands over an image of a purchase document and the expense lands in the Sheet, read by the
same machinery that reads an emailed invoice, with the image kept as evidence and never counted twice —
whichever channel it arrives through, in whichever order.

Observable effects:

- The reply states what was written, to which record, and what the document said.
- The row is visible through `fin read items` / `fin read records`.
- An image that is not a purchase document records **nothing**, and says so.
- The same image handed over twice inserts nothing the second time.
- When the same purchase is already in the Sheet from the other channel, nothing new is inserted: the
  later arrival is **hidden with a reason, never deleted**, and the operator is told every time.

## Acceptance criteria

- [ ] A photograph of a paper receipt produces **one `financial_records` row plus one `financial_items`
      row per printed line**, with the merchant canonicalised through the merchant list, the document's
      printed date as `transaction_date`, and each line's quantity / unit price / discount / total in the
      matching columns.
- [ ] The extracted lines must **sum to the document's own printed total (±€0.02)**. On a mismatch a
      **second, different model reads the same document**; if that does not resolve it, **nothing is
      recorded** and the operator is asked, with both figures.
- [ ] An image that is not a purchase document — a selfie, a screenshot, a blurry shot with no figure —
      records **nothing** and says so.
- [ ] A **scan** (a PDF that is page imagery from a scanner) and a **photograph** take the same path.
- [ ] Two photographs of one tall document are read as **one** document: the shared band is merged and a
      line printed in both shots is counted **once**.
- [ ] The image bytes outlive the chat: a durable copy exists and the row points at it, so the evidence
      survives the Telegram temp file being cleaned.
- [ ] Handing over the same image twice inserts nothing the second time.
- [ ] When the same purchase is already recorded from **the other channel** — an emailed invoice for a
      purchase already entered from a photo, or a photo of a purchase already entered from an emailed
      invoice — the second arrival is **hidden with a reason** (never deleted, never a second live row)
      and the operator is told.
- [ ] Nothing in this path can delete a row, an image or a message.
- [ ] The email pipeline's discovery, gating, label, archive and record behaviour is **unchanged**.

## Blast radius

| Touchpoint | What changes | Callers / consumers affected |
| --- | --- | --- |
| `~/.pi/financials/bin/invoices` | gains an image verb; the extraction prompt, `reconcile`, `arbitrate` and the record path are **shared with `scan`, not copied** | `scan` itself; `financials-invoices.service`'s command line stays valid |
| `~/.pi/financials/bin/fin` | **no change expected** — every flag this needs already exists (`--source-ref`, `--source-file`, `--source`, `--force`, `--extra-items`) | `financials-agent` unchanged; `fin`'s verbs stay the same |
| `financial_items.source_ref` / `source_file` | new **values** only — no column, no vocabulary, no migration | nothing reads `source` as an enum except `fin`'s own write validation |
| `~/.pi/financials/files/` | **new** directory holding the image bytes | none |
| `~/.pi/agent/agents/financials-agent.md` | learns the new verb and when to reach for it | the operator's conversational route |
| the Sheet | rows appear from a new route | totals move by whatever the operator photographs |
| the email route's plan doc | a cross-reference, so the two intake routes are read as one system | — |

## Contracts and compatibility

- **`source` does not change.** The vocabulary is `manual|receipt|expense|invoice` (default `manual`); a
  photographed paper receipt is `receipt`, exactly as an emailed invoice carrying product lines is today.
  No new value, so nothing that reads it has to learn anything.
- **The channel is carried in `source_ref`**, content-addressed from the image bytes, so handing over the
  same image twice is refused by machinery that already exists rather than by new code.
- **The email route's `source_ref` shape is untouched** — no re-keying, no rewrite of live rows.
- **`source_file` gains a durable path**, which the email route already writes.
- Both routes write the same two tabs and are independent: a document never has to be re-run, and
  enabling one cannot disable the other.

## In scope

- Image input (photograph or scan) for a purchase document: classification, reading, reconciliation,
  insertion, and durable storage of the bytes.
- The **cross-channel duplicate rule**, in both directions, with a visible reason.
- **Two-photo overlap merge** for one document split across two shots.
- Notification of what was written, with the record id.

## Out of scope

- **Jev (TypeSafe AI) and image generation generally.** Explicitly dropped by the operator on 2026-10-15
  (*"skip jev for now"*). The research is worth keeping: Jev 1.14.0 shipped image input on 2026-10-14 as
  an experimental danger-zone feature, but Jev is a **typed-decision** model — it ranks and chooses, it
  does not read a document — and its own vendor documents tell you to turn non-text inputs into text or
  structured fields first. No benchmark exists for invoice-versus-ordinary-photo on raw pixels, and
  nothing measurable exists for pt-PT or the Portuguese specifics (IVA 23/13/6, NIF, ATCUD, the AT QR
  code), which are parsing and decoding problems, not decision problems. Parked, not rejected.
- **The clean re-typed PDF.** The old skill's real deliverable was a tidy A4 PDF emailed to the operator.
  This change **inserts**, it does not publish. The retyping behaviour stays where it is and remains
  available when a document is actually wanted. Deferred.
- **Classification and the category vocabulary.** Still deferred, as in the email route.
- **Backfill of previously photographed receipts.** Starts from the moment the change is enabled.
- **Non-purchase images** (any photo that is not a purchase document) — out by construction.
- **Any change to the email route's discovery, gating, labelling or archiving.**

## Risk and reversal

- **Regression surface.** No tests exist. The shared code is the reading and recording path, so a mistake
  here can affect the email route too — which is the strongest argument for *sharing* the path rather
  than copying it, and for verifying the email route with a dry run after the change lands.
- **A wrong insertion is the real risk, not a crash.** A phone photograph is a weaker document than a
  PDF, and the self-check catches an *inconsistent* misread, not a *consistent* one: a model that
  misreads two digits and keeps the arithmetic self-consistent still reconciles. This is accepted
  deliberately (the operator keeps the same cheap path as email) and is mitigated by: the second opinion
  on any mismatch, the reading being stated back in the notification, and `fin`'s hide-with-a-reason as
  the undo.
- **A false cross-channel match** would hide a real expense — two genuinely separate identical purchases
  at one merchant inside the match window. Accepted as a known edge; it is why the window is seven days
  and not a fortnight, and why the rule announces itself every time it fires rather than acting quietly.
- **The image store grows.** Photos of receipts are small and the count is low, but the directory has no
  retention policy and none is proposed here; nothing gets deleted.
- **Verification (done 2026-10-15, dry runs only).** Four dry runs on the real Worten receipt
  (`photo:cf9c628ebf69d3f0`): classified as a purchase document (*Worten simplified invoice/receipt
  for coffee maker*), read at €24.99 / 2026-10-06 / one line, self-consistent; the duplicate rule
  matched the row entered by hand earlier the same day (`fr-095`) and inserted nothing; two images of
  the same document in one call produced **one** line, not two; and a synthetic non-document image was
  refused with *nothing recorded: this does not look like a purchase document (abstract colorful
  pattern)*. No folder was created and no row was written. **Not yet exercised at that point:** a real
  insert, the second opinion on a photograph, a photographed purchase that is *not* already in the
  Sheet, a genuine two-shot pair, and a scanned PDF.
- **First real insert (2026-10-15 10:25).** The same Iberdrola photograph, after the one prompt change in
  D15, produced `fr-096` plus two items — `fn-547` *Eletricidade* 43.45 (discount 0.52) and `fn-548`
  *Taxas e impostos* 8.47, summing to the printed €51.92 — with `source_file` pointing at the kept image,
  `Iberdrola` added to the merchant list, `verified: true` on the read-back, and the operator notified.
  The photographed route is live.
- **Rollback.** The verb is additive: stop calling it and the email route is exactly as it was. Rows
  already written are hidden with a reason, never erased. Nothing is auto-enabled on a timer by this
  change.
- **Ship dark / staged / direct.** Staged — dry run, then one real document, then routine use.

## Decisions

- **D1 — 2026-10-15 — The route is a verb in the existing pipeline, not new machinery.** The extraction
  prompt, `reconcile`, `arbitrate` and the `fin` record path already exist; a second reader would drift
  from the first. The agent calls the verb; the verb does the work.
- **D2 — 2026-10-15 — Classify first, refuse politely.** An image that is not a purchase document records
  nothing and says so. Never guess, never insert on a maybe.
- **D3 — 2026-10-15 — The invoice wins.** When the same purchase arrives twice, the *invoice* is the
  surviving row and the other arrival is hidden with a reason, never deleted and never counted twice. The
  operator is told every time. Only a genuine disagreement on the amount is escalated as a question.
- **D4 — 2026-10-15 — The bytes are kept.** A durable per-record copy plus the path in `source_file`.
  Today's photo left `source_filename` blank because it is a temp Telegram attachment; the evidence
  should outlive the chat.
- **D5 — 2026-10-15 — The same self-check as email.** Lines must sum to the printed total (±€0.02); a
  mismatch escalates to a second, different model; an unresolved disagreement records nothing and asks.
  The Worten €2.50 *talão* — a coupon **issued**, not a discount applied — is exactly the class of trap
  this exists for.
- **D6 — 2026-10-15 — Two-photo overlap merge is in scope**, taken from the old skill's approach, but as
  the **second cut**: it only matters for a document too long for one frame.
- **D7 — 2026-10-15 — Record, then notify, with an undo.** No confirmation round trip: consistent with
  the email route, and `fin`'s hide-with-a-reason is the correction path. Accepted with the trade stated
  — a plausible-but-wrong row can appear without being stopped first.
- **D8 — 2026-10-15 — The match rule.** Same canonical merchant **and** amount within **€0.02** **and**
  the two documents' dates within **±7 days**. On a match the invoice survives and the other row is hidden
  with the reason naming the surviving document.
- **D9 — 2026-10-15 — No re-typed PDF.** Deferred, not rejected.
- **D10 — 2026-10-15 — No Jev.** Parked, not rejected; see Out of scope for the evidence behind it.
- **D11 — 2026-10-15 — No new tables, no schema work.** The operator's read was right and it was checked
  against the code: `financial_items` already carries `source`, `source_ref` and `source_file`, and
  `fin record` already accepts all three.
- **D12 — 2026-10-15 — The evidence is named by content, not by record id.** Built as
  `~/.pi/financials/files/<sha1(image bytes)[:16]>/original-N.<ext>`, with a small `record.json` beside
  it (record id, source_ref, vendor, total, date, files). Naming by record id would have meant recording
  first and moving the bytes afterwards; naming by content makes the copy idempotent and the folder
  findable from the `source_ref` alone, in either direction.
- **D13 — 2026-10-15 — This route fails SAFE when the Sheet cannot be read; the email route fails OPEN.**
  If the ledger read fails, the photograph route inserts nothing and says so — the operator is present,
  and a duplicate is the one mistake this change exists to prevent. The email route still records
  regardless, because a dropped invoice is worse than a question.
- **D14 — 2026-10-15 — Merchant names are compared with `fin`'s own tolerance, and the Portuguese date
  convention is stated explicitly.** Both came from watching real dry runs. Two runs over the *same*
  photograph returned `Worten` and `Worten Vila Real`; an exact-name comparison matched on one and
  silently missed on the other, which would have inserted the purchase twice. Names now compare by
  fold-then-containment with a 4-character floor, mirroring the partial matching `fin` already applies
  on write. Rule 21 (a Portuguese document prints `DD/MM/YYYY`) was added while chasing the same
  symptom and is **precautionary** — later runs did not confirm a misread date.
- **D15 — 2026-10-15 — Rule 17: a charge summary is read from its own charge lines.** The first real
  document — an Iberdrola electricity bill — exposed the ported prompt as a *shelf-receipt* prompt:
  rules 9–13 forbid non-article lines, so a document with no articles returned an **empty**
  `line_items`, could not reconcile, escalated to a dead second opinion, and was refused. The refusal
  was correct and the operator approved the fix in the same session. Rule 17 now says to use the
  document's own charge breakdown as its lines, attaching a discount to the charge it belongs to with
  `total` as the amount actually charged, and never to return an empty list while `total_payable` is
  present. It sits in the **shared** prompt, so the email route reads service invoices the same way;
  the photograph-only rules were renumbered behind it.
- **D16 — 2026-10-15 — A legibility rule, at last (shared prompt rule 18).** If a figure needed for
  the record is not clearly legible — out of focus, motion-blurred, shadowed, creased, over-exposed,
  faint thermal print, cut off by the frame — it must be returned as null rather than completed from
  context. If the unreadable figure is the total or any line total, the reader returns the existing
  `{"error": "Unreadable: …"}` so **nothing is recorded**. It states explicitly that it **overrides
  rule 14**: an instructed "re-read and correct until the lines sum" is pressure to invent the very
  number that cannot be seen. Shared, so a bad scan in an email gets it too; the photograph-only rules
  moved to 19–23.
- **D17 — 2026-10-15 — A deterministic focus gate, and the measurement that made it mandatory.**
  `image_quality()` runs on every image *before any model call*: ffprobe for the dimensions, ffmpeg for
  a fixed 640px grayscale frame, then the variance of the 4-neighbour Laplacian in ~0.6 s, with a floor
  on the short side. Threshold 100, **calibrated against the operator's own receipts**: Worten 3199.9 and
  Iberdrola 1292.5 (both sharp, both read correctly), Worten + gblur σ2 **325.7** (soft, still readable),
  σ5 **22.7** and σ9 **5.3** (unreadable), a 1/8 downscale **10.0**. `--ignore-quality` overrides it.
  **Why it is load-bearing rather than belt-and-braces:** with the gate overridden on the σ5 file, the
  classifier still said *purchase/invoice*, and the reader returned a **confident, fully self-consistent,
  wrong** reading — invoice number `FS A/11006/177395` for `FS AUT008/077395`, date `2024-10-06` for
  `2026-10-06`, and a line description with an invented model number — whose lines summed exactly to
  €24.99. It passed the arithmetic self-check **and missed the duplicate rule**, because the misread year
  fell outside ±7 days: it would have been recorded as a second Worten purchase. Rule 18 did not fire —
  the model was not uncertain, it was wrong. So the metric catches what a prompt cannot, and rule 18
  covers what a metric cannot (a sharp photograph of a faded or creased receipt). It measures focus, not
  legibility, and a busy background inflates the score.

## Open questions

- **The false-match residual** (two separate identical purchases at one merchant within seven days) is
  accepted as a known, visible, reversible edge rather than solved.
- **Two-photo overlap merge is unverified** against a real two-shot pair; the old skill's approach is
  ported, not tested on this host.
- **pt-PT reading quality of the chosen vision model on thermal receipts and crumpled paper is
  unmeasured.** One sample — the Worten receipt — read correctly.
- **The pre-existing 15-minute near-duplicate window** (type + amount + currency, from `created_at`) is
  left exactly as it is for spoken entries. It is not the cross-channel rule and is not being widened
  here; whether it should become date-aware is a separate question.
- **No document trail.** With D9, a photographed purchase leaves a Sheet row and the image, and nothing
  is filed or forwarded anywhere. If a document turns out to be wanted for accounting, that is a new
  change.
- **Retention of the image store** is unset. Nothing is deleted, and no policy is proposed.
