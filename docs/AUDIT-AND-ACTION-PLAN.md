# RAT-TRACK / NestTrak — Technical & Scientific Audit and Action Plan

**Audit date:** 17 Dec 2026 · **Version audited:** v197 (`740ca81`)
**Scope:** `js/app.js` (7,035 lines), `css/styles.css`, `apps-script/Code.gs` (backend + Google Sheet), `sw.js`, `index.html`
**Method:** full read of the data model, domain calculations, sync engine (client and server), report pipeline, and UI tokens; data flow traced from tap → localStorage/IndexedDB → Apps Script → Sheet tabs → back to other devices. Findings are verified by reading the code; line numbers are cited so each can be checked.

---

## 1. Executive summary

The app has a solid offline-first base: localStorage plus an IndexedDB mirror, 10 daily snapshots, a Drive JSON backup, soft deletes, API key and HMAC replay protection, and a server lock. The UI covers the daily husbandry workflow well.

It is **not yet research-grade**, for one structural reason: **the colony's population is not stored as a ledger of events.** Adult numbers are a mutable counter on each tray. Several flows rewrite history or invent values, and the sync layer can silently drop fields and conflicting edits. As a result:

* Past population cannot be reconstructed. The December report showed **"−663 net change, 0 removed"**. That number was produced by the calculation (§3, C1–C2); it is not a real loss.
* Two devices can disagree with each other and with the Sheet, and no one is warned (C4, C5, C10).
* Several values on the Sheet are wrong or duplicated (C6, C7).

The plan (§7) fixes this in five phases. Phase 0 stops active data corruption in about a week. Phase 1 introduces an append-only event ledger, which is the change that makes the numbers trustworthy. Later phases add the scientific model, the sync redesign, UX and accessibility, and automated verification.

---

## 2. Where the data goes (traced flow)

```
User action (modal)
  └─ rec()/touch()  → state[entity] in memory, updatedAt = DEVICE clock, pending[entity][id] = true
       ├─ saveState() → localStorage 'rbm.state.v1' (whole state JSON, every edit)
       │               → IndexedDB 'rattrack-v1/state/main' (mirror)
       │               → IndexedDB 'history' (1 snapshot per day, 10 days)
       └─ scheduleUpload() (4 s debounce) → POST Apps Script {changes, summary, key, _sig}
            Apps Script doPost (script lock, up to 25 s wait)
              ├─ upsertRecords(): rows keyed by id, ONLY columns in SCHEMAS kept   ← fields dropped (C4)
              ├─ updateTrayStageStats(): recomputes adults from cohorts, writes
              │    a SECOND "♂ ADULTS/♀ ADULTS" column pair cell by cell        ← C6, P1
              ├─ updateShelfStats, _updateFrozenSummary
              ├─ Shelf <name> tabs, Birth/Intake/Death History (clear + rewrite)
              ├─ _pruneDeleted(): hard-deletes tombstones > 30 days          ← C13
              ├─ daily Drive JSON backup (14 days)
              └─ response: {accepted, conflicts, changes since `since`}
  Client: ignores accepted/conflicts, clears pending for everything sent      ← C5
Other devices: pull every 5 min / on focus → rows with syncedAt > lastSync,
               last-write-wins on DEVICE updatedAt
Reports: buildMonthlyData() → stageTotalsAt(date) → HTML → Gmail via Apps Script
```

---

## 3. Findings — data integrity (ranked)

| # | Severity | Finding | Evidence | Effect |
|---|---|---|---|---|
| C1 | Critical | **Adults are a mutable counter, not events.** Editing counts, transfers and removals change `tray.adultMales/adultFemales` directly. Some paths write no record at all, e.g. increasing adult counts. | `app.js:4310`, `:4330`, `:1213–1229` | No audit trail; the population on any past date is unknowable. |
| C2 | Critical | **`stageTotalsAt(date)` is wrong for any date other than today.** (a) A cohort born *after* `date` has negative age and falls into stage 0, so unborn animals are counted as Pinkies in the past (`stageIndexAt`, `app.js:639`). (b) Adults always use *today's* tally (`:680–689`). (c) Juveniles that reach adulthood by `date` move onto the tally path and disappear from the count. | `app.js:631–722`, `:6095–6096` | Monthly and annual reports, the forecast baseline and growth % are wrong. The December email's −663 is this artifact. |
| C3 | Critical | **Transfers rewrite birth history and are counted as removals.** The destination cohort's `initialCount` is increased (`app.js:1235`), which inflates "births" in the month the cohort was born. The source writes a `Transfer` removal with no matching transfer-in event, and reports include it in `totalRemoved`. | `app.js:1192–1251`, `:6115–6120` | Births, removals and turnover are all wrong. |
| C4 | Critical | **The sync drops fields that are not in the sheet schema:** `cohorts.type`, `cohorts.shelfId`, `removals.itemType`, `removals.notes`, `frozen_uses.itemType`. On another device, "Transfer from X" intake cohorts are then classed as **births**, because the fallback only recognises notes starting with `Intake`. | `Code.gs:29–36` vs `app.js:1241–1250`, `:2403`, `:2434`, `:6103–6104` | Devices disagree about births and intakes; the freezer can misclassify chicks. |
| C5 | Critical | **The client ignores server conflicts.** The server keeps its own version on conflict (`Code.gs:912–915`), but the client clears `pending` for every record it sent and keeps its local copy (`app.js:5528–5535`). | as cited | The device and the Sheet diverge permanently; the only signal is a 2.6 s toast. |
| C6 | High | **The Sheet's Trays tab has two conflicting adult columns.** The schema columns hold the app's authoritative tally. `updateTrayStageStats` creates a second `♂ ADULTS`/`♀ ADULTS` pair, recomputed from cohorts, which ignores tray tallies and transfers. | `Code.gs:32`, `:1091–1092`, `:1069–1074` | Anyone reading the Sheet sees two different adult counts. |
| C7 | High | **Dates are stored in two formats.** `toYMD()` writes `20261217` and `todayISO()` writes `2026-12-17`. Sheets turns the first into a number and the second into a date. The server then runs `new Date(c.birthDate)` (`Code.gs:1060`, `:486`, `:543`), which gives Invalid Date or 1970. | `app.js:180`, `:1197`, `:4741`, `Code.gs` | Server stage columns show every such cohort as Pinky; the History tabs show wrong or 1970 dates and the wrong order. |
| C8 | High | **Values are invented or altered without telling anyone.** A removal with unspecified sex takes `floor(n/2)` males (`app.js:2270`) or a proportional split (`:3065`) off the tally. The server rescales males and females when their sum exceeds the count, and clamps negative numbers to 0 (`Code.gs:148–171`). `cohortNet` clamps at 0 (`app.js:628`), which hides over-removal. | as cited | Sex ratios and counts drift from reality with no flag. |
| C9 | High | **IDs of deleted records get reused.** `genTrayId` and `genSpeciesId` check only *live* records. A new tray can take a soft-deleted tray's ID, and `byId()` may then return the deleted record. | `app.js:553–568`, `:610` | Records merge or get overwritten during sync. |
| C10 | High | **Migrations run on every boot without marking pending.** `migrateTrayHRenumber` renames *any* `H-16`+ tray to `H-(n−15)` every time the app starts. Renames are never uploaded, and the next full pull reverts them. | `app.js:6852–6855`, `:326–338` | Tray names flip between devices; a future H-16 collides with H-1. |
| C11 | High | **Auto-report reports the wrong period, from every device, and possibly before data arrives.** It builds the *current, unfinished* month (`app.js:6783`). `reportLastSent` is device-local, so every device sends its own copy. It runs 5 s after boot while a pull can take up to 45 s. | `app.js:6773–6792` | Emails are incomplete or out of date, and duplicated. |
| C12 | Medium | Rows without an ID get a synthetic ID built from their content. Two identical removals on the same day get the same ID, and one is lost. | `app.js:5382`, `:5519` | Silent loss of rows added by hand in the Sheet. |
| C13 | Medium | Tombstones are hard-deleted after 30 days. A device offline for longer keeps those records live and can bring them back. | `Code.gs:289–322` | Deleted records return. |
| C14 | Medium | Edits typed directly into the Sheet don't change `syncedAt`, so devices never pull them. The raw tabs have no protection. | `Code.gs:964–976` | Silent divergence between the Sheet and devices. |
| C15 | Medium | Freezer uses with no species are deducted from whichever species is found first (client and server). | `app.js:393–397`, `Code.gs:620–625` | Frozen stock per species can be wrong. |

## 4. Findings — security & reliability

| # | Finding | Evidence |
|---|---|---|
| S1 | **Stored XSS.** Modal titles go into `innerHTML` without escaping: `openModal(tray.name …)` at `app.js:7009` and `$('#modal-title').innerHTML = title` at `:4074`. IDs are put into `data-id="${trayId}"` attributes unescaped. Tray and species names come from the shared Sheet, so anyone who can edit the Sheet can run script on every device. | as cited |
| S2 | **The API key is sent in plain text in every request body.** The HMAC signs only `ts:nonce:key`, not the body, so it prevents replays but not tampering. `doGet` accepts the key in the URL, which is logged. `sendReport` lets anyone with the key send any HTML from the owner's Gmail. | `app.js:5369`, `Code.gs:96–131`, `:176`, `:209` |
| P1 | **Sync is slow because the server does too much on every request**, not because of cold starts. Each sync reads every tab several times, writes tray stats **one cell at a time** (trays × stages calls, `Code.gs:1114–1128`), clears and rewrites three History tabs, and deletes rows one by one. The script lock is held throughout, so a second device times out. | `Code.gs:256–276` |
| P2 | **Client cost grows faster than the data.** `live()` copies arrays on every call, `stageIndexAt` re-sorts stages on every call, `cohortNet` scans all removals, and the whole state is serialised to localStorage on each edit (≈5 MB limit). | `app.js:609`, `:635`, `:621`, `:516` |
| R1 | Pull-to-refresh probably fires on any downward drag: `#app` is not the scroll container, so `appEl.scrollTop` is always 0. Swipe-to-change-tab competes with horizontal chart and table scrolling. | `app.js:6966`, `:6931–6955` |

## 5. Findings — UI, UX, colour, contrast, focus

Contrast values below were computed from the CSS tokens.

| # | Finding | Fix |
|---|---|---|
| U1 | `--muted` (`rgba(255,255,255,.36)`) on `--surface` is about **3.3 : 1**, below WCAG AA (4.5 : 1). It is used for **inactive tab labels**, hints and labels throughout. | Raise it to `#9a9a9a` or brighter (≥ 4.6 : 1). Keep `--text-2` (#a8a8a8, about 7 : 1) as the secondary tone. |
| U2 | White text on the orange primary button (`#f97316`) is about **2.8 : 1**. | Use near-black text on orange (≈ 6.9 : 1), or white on `#c2410c` (≈ 5.2 : 1). |
| U3 | Small type: `font-size` 9–11 px appears in about 50 inline styles and 45 CSS rules. This is hard to read on a phone in a rack room, with gloves. | Set a 12 px minimum (13 px for data) and a fixed type scale. |
| U4 | Stage colours are hard to tell apart and clash with status colours. Pinky rose looks like danger red, the "extra" amber looks like the brand orange, and Hopper slate looks disabled. Red and green are the only cue for ratio status. | Use a colour-blind-safe stage palette (Okabe–Ito based), always show the stage name or initial next to the colour, and add icons to status colours. |
| U5 | Sync status is shown by **colour only**: the text label is hidden (`app.js:5582`). | Show a short text label (“Synced 2m”, “3 unsaved”, “Error – tap”). |
| U6 | Focus handling: inputs and chart columns remove the outline, and buttons have no global `:focus-visible` style. Opening a modal (sheet) doesn't move focus into it, doesn't trap focus, and doesn't return focus on close. The dialog has no `aria-labelledby`. The toast has no `aria-live`. | Add a global focus ring, focus management and ARIA on the modal, and make the toast a live region. |
| U7 | Errors appear in a toast for 2.6 s and are then lost; sync conflicts are reported only this way. | Keep errors on screen until dismissed, and add a "Sync issues" list in Settings. |
| U8 | The delete dialog says "This cannot be undone", but deletes are soft and a Recently Deleted list exists. | Replace the dialog with an **Undo** toast for reversible actions; keep typed confirmation for import and restore only. |
| U9 | 481 inline `style="…"` blocks with hard-coded colours (e.g. the import modal's `#3a1a1a`, `#1a1a2e`) bypass the theme tokens. | Move them to CSS classes that use the tokens (this also enables a light or high-contrast theme for daylight). |
| U10 | No `prefers-reduced-motion` handling for the animations. | Add one global reduced-motion rule. |
| U11 | Data entry doesn't stop impossible input before saving: future birth dates, removing more animals than are available, sex counts that don't add up to the total, gravid + lactating greater than the number of females (that last one is checked). | Validate inline with a clear message, and **refuse** to save instead of clamping. |

---

## 6. What "research-grade" requires (target model)

Colony-management practice (as used in laboratory breeding programmes) rests on three principles the app doesn't fully meet yet:

1. **Every change in numbers is an event.** Births, intakes, transfers out and in, deaths with cause, culls with method, freezing, feeding, sales and adjustments are each recorded with date, count, sex, stage, reason, who recorded it, and which device and app version. Population on any date = opening balance + the sum of events. Corrections are new events that reference the original; nothing is overwritten.
2. **Breeding units and litters are tracked separately.** A litter is linked to its dam(s), sire and breeding unit: born alive, stillborn, weaned, and the dates of each. This allows the standard KPIs:
   * litter size at birth and at weaning (mean ± SD)
   * pre-weaning survival %
   * inter-litter interval
   * productivity index (pups weaned per female per week)
   * non-productive breeder flags (no litter in N days)
   * mortality rate per 1,000 animal-days, by stage and cause (a rate, not a raw count)
   * sex ratio at weaning
3. **Numbers are reconciled with the animals.** Regular physical stock counts are recorded as a stocktake event. Any difference from the expected number becomes an explicit adjustment with a mandatory reason, and the variance is tracked over time.

The freezer works the same way: **lots** with freeze date, stage, species and count, used first-in-first-out, with age-in-freezer and expiry warnings.

Forecasting moves from "age-step minus average removals" to a **cohort-component projection**. Stage survival rates come from observed data; expected births come from gravid females × observed litter size × survival. The projection is shown with an uncertainty band.

---

## 7. Action plan

### Phase 0 — Stop active corruption (week 1, low risk, ships as v198–v200)

**Day 1, before any other change:** install the monthly Sheet backup (§7B, tasks B1–B4) and take a manual backup. Every later change is then reversible.

| Task | Fixes | Done when |
|---|---|---|
| 0.0 Monthly and on-demand full-Sheet backup to the designated Drive folder (§7B) | Backup gaps | First verified copy is in the folder and logged |
| 0.12 Make record IDs immutable and server-validated (§7A, tasks ID1–ID4) | Duplicates | Duplicate-ID check = 0; a species code edit no longer creates a second species |
| 0.1 In `stageIndexAt` and `stageTotalsAt`, exclude cohorts not yet born on the target date, and add the lifespan cut-off consistently | C2a | A cohort born on 10 Dec is absent from the 1 Dec totals |
| 0.2 Reports: build the **previous complete month**, label partial periods clearly, and until Phase 1 lands show "Adult history not tracked before ledger start" instead of a false `popStart` | C2b/c, C11 | The December report sent on 1 Jan shows only real events |
| 0.3 Move the auto-report schedule to an Apps Script time-driven trigger (one sender), or sync `reportLastSent` through the Sheet | C11 | Exactly one email per period |
| 0.4 Add `type`, `shelfId`, `itemType`, `notes`, `transferId` to `SCHEMAS`; add the columns with a one-off server migration | C4 | A round-trip through the Sheet keeps every field |
| 0.5 Write one date format everywhere (`yyyy-mm-dd`); normalise on read on both client and server; format Sheet date columns as plain text | C7 | History tabs show correct dates; server stage columns are correct |
| 0.6 Delete the duplicate adult-column logic in `updateTrayStageStats`; the Sheet reads the schema columns | C6 | One adult column pair on the Sheet |
| 0.7 Client honours `accepted` and `conflicts`: keep conflicting records pending, pull the server version, and show a conflict list | C5 | No silent divergence (checked by a reconciliation script) |
| 0.8 Remove the boot migrations (`migrateTrayHRenumber`, `migrateTrayNamePrefixes`); any future migration is versioned in `meta.schemaVersion`, runs once, and calls `touch()` | C10 | Tray names stable across reloads and devices |
| 0.9 Make ID generators check *all* records, including deleted ones | C9 | No duplicate IDs (health check) |
| 0.10 Escape every value inserted into HTML (`openModal` title, `data-*` attributes); add a lint rule and grep check | S1 | `<img onerror>` in a tray name renders as text |
| 0.11 Stop rejecting/clamping silently: the client refuses impossible input; the server **rejects** invalid rows with a reason instead of rescaling | C8 | Invalid input produces a visible error |

### Phase 1 — Event ledger (weeks 2–4) — *the core change*

1. Add an append-only `events` entity: `{id, ts, date, type, trayId, cohortId, speciesId, stage, count, males, females, reason, cause, method, refId, transferId, deviceId, appVersion}`. Types: `birth`, `intake`, `transfer_out`, `transfer_in`, `death`, `cull`, `freeze`, `feed`, `sale`, `adjust`, `stocktake`, `sex_reassign`.
2. Write a pure function `populationAt(date, filter)` that adds up events. The dashboard, charts, reports and forecast all call it; the tray tally becomes a cached result of the ledger.
3. **Baseline migration:** on cut-over day, write one `opening_balance` event per tray, stage and sex from the current counts. Report the "ledger start date" honestly.
4. Rewrite each flow to emit events only:
   * A transfer is a pair of events with a shared `transferId` and is excluded from removal totals.
   * Editing counts becomes a stocktake or adjustment with a mandatory reason.
   * Unknown sex is stored as `sexUnknown`, never guessed.
5. Corrections are reversal events that reference the original. "Delete" is a reversal, so there is a full audit trail.
6. Make the existing `cohorts.initialCount` and `removals` read-only views, or derive them from the ledger.

### Phase 2 — Sync engine v2 & backend performance (weeks 4–6)

1. The server assigns a revision number (a counter in Script Properties, inside the lock). Clients pull by `rev > lastRev`, which removes any dependence on device clocks. Per-record versions give optimistic concurrency.
2. Events are append-only, so they never conflict. Only configuration records (species, trays, shelves) need conflict handling, with a simple "keep mine / keep theirs" screen.
3. Write in batches with `setValues` only. Move derived tabs (stats, History tabs, shelf summaries, frozen summary) to a **time-driven trigger every 10–15 minutes** so `doPost` only handles data. Target: sync under 3 s.
4. Keep tombstones for at least a year, store a `minSupportedRev`, and make a device that is older than that run a full re-sync.
5. Protect the raw data tabs; any edits on the Sheet go through a reviewed "Import corrections" tab.
6. Sign the **whole body** (HMAC of the body plus timestamp and nonce) and stop sending the key itself; remove `doGet`'s key-in-URL path; allow report emails only to addresses stored on the server.
7. Move client storage to IndexedDB as the primary store (no 5 MB limit), with incremental writes.

### Phase 3 — Scientific model & analytics (weeks 6–10)

1. Breeding units (pair, trio or harem) with dam and sire IDs and set-up date; litters linked to the unit and dam: born alive, stillborn, culled, weaned, weaning date.
2. A KPI module with the metrics in §6, per species, unit and month, with benchmarks set in Settings (e.g. mouse litter 6–8, wean at 21 d; rat litter 8–12, wean at 21 d) and alerts for outliers.
3. Mortality as rates per 1,000 animal-days by stage and cause; deaths with photos linked to the event.
4. Freezer lots: FIFO use, age-in-freezer, expiry warning, usage rate and days of supply per species and stage (extending the v193 analysis).
5. Cohort-component forecast with uncertainty band, and a backtest that compares last month's forecast with what actually happened.
6. A **data-quality panel**: records with unknown sex, missing cause of death, stocktake variance, records waiting to sync, and conflicts.
7. Optional, for publication-grade use: room environment log (temperature, humidity, light cycle), euthanasia method on culls, and CSV export in a tidy (long) format for R or Python.

### Phase 4 — UX & accessibility (runs in parallel from week 2)

1. Token fixes U1–U2, a 12 px minimum type size, and a colour-blind-safe stage palette with labels (U3–U4).
2. Text sync status, errors that stay until dismissed, and Undo instead of "cannot be undone" (U5, U7, U8).
3. Modal focus management, a global `:focus-visible`, `aria-labelledby`, `aria-live` on the toast, and reduced motion (U6, U10).
4. Fix the pull-to-refresh and swipe gesture conflicts (R1).
5. Move the 481 inline styles into token-based classes in stages, which then allows a light/daylight theme (U9).
6. Inline validation on every form (U11).
7. Usability check: time three core tasks (record a litter, a death, a transfer) with a keeper before and after the changes; target fewer than 3 taps for the most common action.

### Phase 5 — Verification: "no space for error" (continuous, gate on every release)

1. Move the pure domain functions (`populationAt`, stage logic, KPIs, report builders) into a module and test them with `node --test`, using a **golden synthetic colony** with known answers (births, deaths, transfers, a month boundary, a sex reassignment).
2. A **boot-time invariant check** (also in Settings, also run on the server nightly), which must stay at zero violations:
   * no negative stock at any date
   * every transfer pair balances
   * male + female + unknown = count
   * no future dates
   * no orphan references
   * no duplicate IDs
   * freezer balance ≥ 0 per lot
3. A nightly reconciliation job comparing the Sheet ledger with each device's last-reported hash, with any divergence reported.
4. A monthly physical stocktake workflow; target variance under 1 %, tracked as a KPI.
5. A release checklist: tests green, invariants zero, schema migration tested on a copy of the real Sheet, service worker version bumped.

---

## 7A. Record identity & de-duplication

### Will a unique ID per entry stop duplication?

Yes, but only part of it. Most records already get a strong random ID. `uid()` (`js/app.js:171`) combines a timestamp with 64 random bits, and the server updates rows by `id`, so re-sending after a timeout does **not** duplicate anything today. The duplicates come from six other places:

| # | Source of duplication | Evidence | Can a unique ID fix it? |
|---|---|---|---|
| D1 | **Species and tray IDs are human codes that can be edited.** Changing a species code sets `existing.id = newId`. The server then appends a new row and leaves the old one, so every other device ends up with **two species**. | `app.js:5019`, `Code.gs:952` | Yes, if the ID is permanent and the code is a separate field |
| D2 | **Deleted IDs are reused.** `genTrayId` / `genSpeciesId` only check live records, so a new tray can take a deleted tray's ID and inherit its history. | `app.js:553–568` | Yes, if IDs are never reused |
| D3 | **The server rewrites IDs.** `_sanitiseRecord` removes characters and truncates. A code like `RAT 1` becomes `RAT1` on the Sheet but stays `RAT 1` on the phone. The next pull brings back a "new" record. | `Code.gs:159` | Yes, if the server **rejects** bad IDs instead of rewriting them |
| D4 | **Rows typed into the Sheet get a content-hash ID** made from date, tray and count. Two genuine identical deaths on one day merge into one record (data loss). Editing the row changes its ID, which creates a duplicate. | `app.js:5382`, `app.js:5519` | Yes, if the Sheet stamps a real UUID the moment a row is created |
| D5 | **The Sheet itself is never checked for duplicate IDs.** If two rows share an ID, `readAll` silently uses the last one and the other row is invisible. | `Code.gs:838` | Partly; it also needs a server-side duplicate check |
| D6 | **The same real event entered twice** (double-tap on Save, two keepers recording the same litter, a re-entry after an apparent failure). Each entry gets a *different* valid ID. | No submit guard anywhere | **No.** It needs an operation key plus detection of likely duplicates |

So unique IDs are necessary, but they are not enough on their own. The full design has four layers.

### Design

1. **A permanent system ID on every record.** It is created once on the device, never edited, never reused, and never rewritten by the server.
   * Format: entity prefix plus a ULID (time-ordered and sortable, 26 characters). Examples: `EVT-01JFX3K8Q2…`, `TRY-…`, `SPC-…`, `LIT-…`, `LOT-…`.
   * A ULID sorts by creation time, so the Sheet stays in chronological order. The prefix tells you the record type when you see the ID out of context.
2. **A separate code that people use and can edit**, such as `RAT` or `A-3`. It must be unique among live records and can be renamed freely. Renaming changes only the label, never the identity.
3. **Provenance on every row:** `deviceId`, `deviceSeq` (a counter per device), `createdAt`, `createdBy`, and `appVersion`. Any row can then be traced to the device and moment it came from.
4. **An operation key (`opId`) against double entry.** The key is created when a form opens and saved with the record.
   * The Save button disables itself while saving.
   * If a record with the same `opId` already exists, the app returns that record instead of creating a new one.
   * The server enforces the same rule.

### Tasks

| Task | What | Done when |
|---|---|---|
| ID1 | `newId(prefix)` generates a ULID. Every `rec()` call uses it. Existing IDs are **kept as they are**, because they are already referenced; only new records get the new format | New records show prefixed ULIDs; old links are intact |
| ID2 | Split `id` and `code` for species and trays. The species editor edits `code` only. Remove the ID-rename branch at `app.js:5013–5021`. Codes are checked for uniqueness against all records, deleted ones included | Editing a species code on device A shows one species on device B |
| ID3 | Server: validate IDs with `^[A-Z]{3}-[0-9A-HJKMNP-TV-Z]{26}$` or the legacy pattern and **reject** anything else with a reason. Never rewrite an ID | A malformed ID is rejected and reported back to the app |
| ID4 | Server: `readAll` detects duplicate IDs, writes them to a `Data Quality` tab and refuses to sync that entity until they are resolved | A duplicate in the Sheet produces an alert, not silent loss |
| ID5 | Sheet: an `onEdit` trigger, plus a "NestTrak → Assign IDs" menu item, writes `Utilities.getUuid()` into any blank `id` cell. Remove content-hash IDs from the client | Manually added rows get a real ID immediately |
| ID6 | `opId` on every write form; guard the Save button; the server deduplicates by `opId` | Double-tapping Save creates one record |
| ID7 | **Likely-duplicate warning:** if the same tray, event type, date and count was saved in the last 10 minutes by any device, ask "This looks like a duplicate of … — save anyway?" A nightly job lists any likely duplicates that got through | Accidental re-entries are caught or listed for review |
| ID8 | Clean-up migration, run on a **copy** of the Sheet first: stamp IDs on content-hash rows, merge the species and trays duplicated by D1/D3 (moving references to the surviving ID), and log every merge in an `ID Migration` tab | Duplicate-ID count = 0; the merge log is reviewed and signed off |

---

## 7B. Backup, retention & recovery

### What exists today

* `_maybeWriteDriveBackup` (`Code.gs:328`) writes a JSON file of the six base tabs **once a day, but only if someone syncs that day**. It keeps 14 days.
* It finds its folder **by name** (`RAT-TRACK Backups`). If two folders have that name, it may use either one.
* It does not save the derived tabs or the formatting. It never checks that the file it wrote is complete.
* Each device keeps 10 local snapshots. They are lost if the browser storage is cleared.
* **Gap:** there is no long-term, verified, whole-Sheet backup. Google's own version history is not a backup: if the file is deleted or ruined, the history goes with it.

### Design — monthly full-Sheet backup

* **Destination:** the Drive folder you named (`1a_qJ3TnqAEB19v_LVTxEdwzz38Mg8gW9`). Store this ID in **Script Properties** (`BACKUP_FOLDER_ID`), not in `Code.gs`. The GitHub repository serves the public app, so anything in the code is visible to anyone.
* **Schedule:** an Apps Script time-driven trigger runs on the **1st of every month at 02:00** in the script's time zone. It does not depend on anyone opening the app.
* **What is saved each run:**
  1. A **full copy of the Google Sheet** (`makeCopy`), with every tab, the formatting and the derived tabs. It opens directly in Sheets. Name: `NestTrak Backup 2026-12 (data to 30 Nov 2026)`.
  2. A **JSON export** of all entities, for exact machine restore.
  3. A **manifest**: row count per tab, a SHA-256 checksum per entity, the schema version, the server revision, and the time taken.
* **Consistency:** the backup takes the same script lock as sync (`LockService`), so the copy is never made halfway through a sync.
* **Verification:** after copying, the script opens the copy and compares its row counts with the manifest. On a mismatch it retries once, then emails an alert. A backup only counts as "done" when it has been verified.
* **Log:** each run adds a row to a `Backups` tab: date, file IDs, row counts, checksum, ✓/✗. App Settings shows "Last verified backup: 1 Dec 2026 ✓". If no verified backup exists for more than 35 days, the app shows a red warning.
* **Retention:**
  * Monthly copies are kept **indefinitely**. Twelve a year is a trivial amount of storage.
  * The daily JSON is kept for 35 days instead of 14.
  * The January copy is marked as the annual archive.
  * The retention period should follow your institution's data-retention policy (see §9).
* **Protection:**
  * Backup files are set to view-only, and only admins can access the folder.
  * The account that owns the Apps Script must have **Editor** access to the folder, or the copy fails.
  * A backup is never overwritten. A name clash gets a suffix.
* **On demand:** add a "NestTrak → Back up now" Sheet menu item and a matching admin button in the app. Use it before every migration.

### Recovery targets and drills

* **Recovery point:** at most 24 h of data loss using the daily JSON, and at most one month using the full-Sheet copies.
* **Recovery time:** under 1 hour, following a written restore runbook.
* **Quarterly restore drill:** restore last month's copy into a *test* deployment, run the invariant checks from Phase 5, and record the result in the `Backups` tab. A backup that has never been restored is unproven.

### Tasks

| Task | What | Done when |
|---|---|---|
| B1 | Add `monthlyBackup()` (copy + JSON + manifest + verify + log) and `installBackupTrigger()` to `Code.gs`; read the folder from Script Properties | A manual run puts a verified copy in the folder |
| B2 | Run `installBackupTrigger()` once from the editor and confirm the Drive permission prompt (done by the account owner) | The trigger is listed under Apps Script → Triggers |
| B3 | Failure email to the admin list; `Backups` log tab; status endpoint and indicator in Settings | Making a run fail on purpose sends an email and shows ✗ |
| B4 | Find the daily backup folder by ID instead of by name; run the daily backup from a trigger instead of from sync; keep 35 days | A daily file exists even on a day with no syncs |
| B5 | "Back up now" menu item and button; a written restore runbook | Run before every migration in Phases 0–2 |
| B6 | Quarterly restore drill | The first drill passes before Phase 1 cut-over |

Core of B1, for reference:

```js
function monthlyBackup() {
  var lock = LockService.getScriptLock(); lock.waitLock(300000);   // never mid-sync
  try {
    var props  = PropertiesService.getScriptProperties();
    var folder = DriveApp.getFolderById(props.getProperty('BACKUP_FOLDER_ID'));
    var ss     = SpreadsheetApp.getActive();
    var tz     = Session.getScriptTimeZone();
    var stamp  = Utilities.formatDate(new Date(), tz, 'yyyy-MM');
    var manifest = { takenAt: new Date().toISOString(), tabs: {} };
    ss.getSheets().forEach(function (sh) { manifest.tabs[sh.getName()] = sh.getLastRow(); });

    var copy = DriveApp.getFileById(ss.getId())
                 .makeCopy('NestTrak Backup ' + stamp, folder);
    // verify: the copy must contain the same tabs with the same row counts
    var c = SpreadsheetApp.openById(copy.getId());
    var ok = Object.keys(manifest.tabs).every(function (n) {
      var s = c.getSheetByName(n); return s && s.getLastRow() === manifest.tabs[n];
    });
    folder.createFile('NestTrak Backup ' + stamp + ' manifest.json',
                      JSON.stringify(manifest, null, 2), 'application/json');
    _logBackup(stamp, copy.getId(), manifest, ok);   // Backups tab
    if (!ok) _alertAdmins('Monthly backup verification FAILED for ' + stamp);
  } finally { lock.releaseLock(); }
}

function installBackupTrigger() {
  ScriptApp.newTrigger('monthlyBackup').timeBased()
    .onMonthDay(1).atHour(2).create();
}
```

---

## 8. Suggested order of work & effort

| Week | Deliverable |
|---|---|
| 1 (day 1) | Backups B1–B5 installed and first verified copy taken |
| 1 | Phase 0 (0.1–0.12) · IDs ID1–ID6 · contrast/token fixes U1–U2 |
| 2 | ID7–ID8 de-duplication migration (rehearsed on a Sheet copy) · first restore drill (B6) |
| 2–4 | Phase 1 ledger plus baseline migration · Phase 4 items 2–4 |
| 4–6 | Phase 2 sync v2 and backend triggers · test harness (Phase 5.1–5.2) |
| 6–10 | Phase 3 scientific model and KPIs · Phase 4 items 5–7 · reconciliation (5.3–5.4) |

**Before Phase 1 starts:** export a JSON backup and make a copy of the Google Sheet. The ledger migration should be rehearsed on the copy first.

## 9. Decisions needed from the colony team

1. Do you track individual breeders (dam and sire), or only tray-level groups? This sets the scope of Phase 3.
2. Which official reason codes do you use for removal, death cause and cull method (are the current lists final)?
3. How often will you do a physical stocktake (weekly or monthly)?
4. Who may edit the Google Sheet directly, if anyone, after Phase 2?
5. Who receives reports, and on what day? (Phase 0.3 moves sending to the server.)
6. Who should receive backup-failure alerts, and how many years must backups be kept under your institution's data-retention policy?
7. Which Google account owns the Apps Script? It needs Editor access to the backup folder. Should the folder be in a shared drive, so the backups do not depend on one person's account?
