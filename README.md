# doc-review

A mobile-first review surface for markdown documents. You read a document, annotate passages,
update them in place, or delete them outright; an agent outside this app reads those notes through a small HTTP
API and registers a new version; you keep or roll back that version with a
reason the next run can read.

**Live demo:** http://192.168.1.14:3080 — sample documents, plus two seeded
extra versions so the version strip, History sheet and read-only view can be
seen (see [Demo data](#demo-data)).

The UI is a **Svelte 5** single-page app (runes, no SvelteKit) built with
**Vite**, styled with plain CSS (no Tailwind) from the tokens in
`src/app.css`; the server is Express 5 + markdown-it, no other runtime
dependencies.

## What exists today (steps 1–9)

- **Reader.** Document list with section and word counts and a latest-version
  column; a reading view with a contents rail on wide screens and a Contents
  sheet on narrow ones; a version strip and History sheet; earlier versions
  open read-only with a notice back to the current one.
- **Modes** (below): explicit **Annotate**, **Update** and **Delete** toggles in the reader (the version
  strip / mode buttons / History row sticks to the top of the sheet while you scroll), swipe-to-select
  while scrolling is off, whole-section selections from a heading in annotate/delete, a bottom-sheet
  composer for notes, an editor sheet for replacements or a confirmation sheet for deletions, saved
  highlights in two colours, tap a highlight to edit or delete, a copy button on every section.
- **Edit mode** (below): Update, Delete and **Markdown** stage edits on a local draft
  (`POST /api/docs/:slug/edit-preview`, nothing stored) — as many as you like. The edit bar stays
  pinned under the header row while you scroll; **Apply** is the only thing that saves the session
  as one new version (`POST /api/docs/:slug/commits`), and leaving edit mode with a draft asks
  first before dropping it.
- **Markdown mode** (below): a fourth mode edits the plain markdown source in a monospace
  textarea (prefilled with the current draft) — the same draft and the same **Apply**, so a raw
  rewrite and swipe edits can be squashed into one version; the commit limit matches uploads
  (512 000 characters).
- **Build version.** The app's version and short commit (`v0.10.0 · <short commit>`) sit at the bottom of
  the screen — pinned to the bottom of the sidebar on wide screens, at the end of the page on
  phones and tablets — so a deployed demo can be told apart at a glance. Vite bakes it in from
  `package.json` and `git rev-parse --short HEAD` (or the `VITE_COMMIT_SHA` / `COMMIT_SHA` build
  arg, which is how the Docker image gets it).
- **Versioned store.** `DATA_DIR/<slug>/` holds `meta.json`,
  `annotations.json`, `events.json` and one markdown snapshot per version
  (`versions/v1.md`, `v2.md`, …). The head version is mirrored back to
  `DOCS_DIR/<slug>.md`, so the agent's world stays plain markdown files.
  `registerVersion()` appends a snapshot, moves the head, clears the ready flag
  and rejects a stale base with `409`; the HTTP routes that register a version
  are `POST /api/docs/:slug/updates` and `POST /api/docs/:slug/deletions`
  (one-shot API edits, below), `POST /api/docs/:slug/commits` (an edit-mode
  session, below) and `POST /api/docs/:slug/versions` (an agent's own
  version, below). `registerAgentVersion()` wraps it with the agent-facing
  checks, and `rollback()` moves the head pointer back to an earlier snapshot
  and records a `rollback` event in `events.json`.
- **Sections.** Every document is split by its heading tree. A section runs
  from its heading to the next heading of the same or higher level, so
  `## Methods` includes its `###` children. The leading H1 is the title
  section and spans the whole document. Fenced code is never scanned for
  headings, setext headings count, and YAML front matter is blanked without
  shifting line numbers. Every top-level block in the rendered HTML carries
  `data-line` and `data-section`; the title in the page header carries the same
  attributes for the title section.
- **API** (below): read routes plus writing annotations, updating and deleting text (which
  registers a new version); `GET /api/docs/:slug/ready` with an `ETag` so a polling agent can stop on `304`.
- **Hand-off** (below): the **Ready for review** button and `POST /api/docs/:slug/ready`, agent
  versions via `POST /api/docs/:slug/versions`, rollback with a required reason from the History
  sheet (`POST /api/docs/:slug/rollbacks`), the rollback events (`GET .../events`, shown as
  History's **Activity** list) and `GET .../rejections` for the next run.
- **Documents** (below): **Add document** on the list page uploads a `.md` as a new
  document's first version (`POST /api/docs`); History's **Delete document** removes a
  document with its versions and notes, and **Delete** on a History row removes an old
  revision with the notes written on it (`DELETE /api/docs/:slug`,
  `DELETE /api/docs/:slug/versions/:versionId`). Reading never scrolls sideways: phones
  stack table rows as labelled cards and wrap long code lines.
- **Speed** (below): nginx in front (`docker compose` runs `web` + `nginx`) gzips every
  text response and micro-caches `GET /api/docs` and `GET /api/docs/:slug/content` for
  5 s; each version's title, word count and section count are stored in `meta.json` when
  the snapshot is written (no markdown parsing on list reads) and rendered content is
  cached per version in memory.
- **Retention** (below): each document keeps its newest 10 versions by default
  (`keepVersions` in `meta.json`, changeable per document from History → **Change** or
  `PATCH /api/docs/:slug`); older versions and the notes on them are pruned when a new
  version is registered or the limit is lowered, while the head is never pruned and
  version numbers are never reused.

Not built yet: the version diff view.

## Hand-off: ready, agent versions, rollback

The reviewer and the agent meet at three places in the API; the product never calls a model.

1. **Ready.** In read mode the reader shows **Ready for review** above the article on the head
   version, and the document list shows a **Ready** pill. Tapping it calls
   `POST /api/docs/:slug/ready` with the head's `versionId`; the reader then shows a **Ready for
   review** pill with the time it was marked. `GET /api/docs/:slug/ready` stays tiny on purpose
   (`{ready, readyAt, headVersionId, annotationCount}`, `Cache-Control: no-store`, `ETag` →
   `304` when nothing changed) so a polling agent can stop on `304`. Any new version — a
   reviewer edit, an agent version or a rollback — clears the flag; marking an already-ready head
   again is idempotent (it keeps the first timestamp).
2. **The agent writes a version.** `POST /api/docs/:slug/versions` with `{baseId, markdown,
   note?}` registers the next snapshot (`201 {version, doc}` + `Location`). `baseId` must be the
   current head: a run that worked from an older version gets `409 version_conflict` instead of
   overwriting newer work. The mirror markdown file is rewritten, numbering continues (`vN+1`),
   and the note shows in the version strip and History. Limits: markdown at least 1 non-blank
   character and at most 256 000 characters (`400 invalid_markdown`, `422 cannot_register`),
   identical-to-head is refused (`422 cannot_register`), the note is trimmed and capped at 300
   characters (`400 invalid_note` if it is not text).
3. **Keep or reject.** Keeping an agent version needs no action — it is the head. To reject it,
   open History → **Roll back** on an earlier version: a sheet shows the rejected version and the
   one that becomes current and asks for a **reason** (required, at most 500 characters; the
   placeholder reads `Why is v4 being rejected?`). Confirming calls
   `POST /api/docs/:slug/rollbacks` with `{versionId, toVersionId, reason}`. The head pointer
   moves back to the earlier version, the mirror follows it, the ready flag clears, and an event
   is appended to `events.json`. **Nothing is deleted**: the rejected snapshot, its notes (still
   locked) and the event stay in the store, and the next version continues the numbering on top
   of the restored head. Refusals: a stale `versionId` is `409 version_conflict`, rolling back to
   the head itself is `422 cannot_rollback`, an unknown target is `404 version_not_found`, and a
   missing or blank reason is `400 invalid_reason`.

The next run reads the record: `GET /api/docs/:slug/events` returns every event oldest first
(`{id, type: "rollback", at, from, fromNote, to, reason, by}`), and
`GET /api/docs/:slug/rejections` returns the last five rollbacks newest first —
`{id, at, rejectedVersionId, rejectedNote, restoredVersionId, reason}` — so it knows what not to
try again. History's **Activity** list shows the same events in the UI.

```bash
# The reviewer marks v3 ready (the reader's button does this)
curl -s -X POST localhost:3080/api/docs/release-0-4-draft/ready \
  -H 'content-type: application/json' -d '{"versionId":"v3"}'

# The agent polls until it can read, then registers a version on top of the head
curl -s localhost:3080/api/docs/release-0-4-draft/ready
curl -s -X POST localhost:3080/api/docs/release-0-4-draft/versions \
  -H 'content-type: application/json' \
  -d "$(node -e 'const fs=require("fs");process.stdout.write(JSON.stringify({baseId:"v3",markdown:fs.readFileSync("new.md","utf8"),note:"Agent revision"}))')"

# The reviewer rejects it with a reason; the next run reads this
curl -s -X POST localhost:3080/api/docs/release-0-4-draft/rollbacks \
  -H 'content-type: application/json' -d '{"versionId":"v4","toVersionId":"v3","reason":"Lost the upgrade steps"}'
curl -s localhost:3080/api/docs/release-0-4-draft/rejections
```

## Documents: upload, delete, old revisions

- **Add document.** The Documents page has an **Add document** button (a file picker for
  `.md` files). The browser reads the file text and posts `{filename, markdown}` to
  `POST /api/docs`. The server derives the slug from the file name (`Roadmap notes.md` →
  `roadmap-notes`), takes the title from the leading H1 (or the humanised slug), writes
  the mirror `DOCS_DIR/<slug>.md` and `DATA_DIR/<slug>/versions/v1.md`, and answers
  `201 {doc}` with a `Location`. A second upload whose slug already exists is
  `409 document_exists`; a name that is not `.md` or has no usable characters is
  `400 invalid_document`; blank markdown is `400 invalid_markdown` and more than
  512 000 characters `422 cannot_create`. On success the reader opens the new document.
- **Delete a document.** History's footer has **Delete document**. A confirmation sheet
  names the document, counts its versions and notes, and says the markdown file and its
  store are deleted (focus starts on Cancel). Confirming calls `DELETE /api/docs/:slug`,
  which removes the mirror and `DATA_DIR/<slug>/` (snapshots, notes, events) and returns
  `{slug, deleted: true}`; the reader returns to the list with a toast.
- **Delete an old revision.** Every non-head row in History (while viewing the head) has
  a **Delete** action next to Roll back and Open. The confirmation sheet names the
  revision, says how many notes are written on it and that they are removed with it, and
  notes that later versions stay, the number is not reused, and rollback events that
  mention it are kept as the record. Confirming calls
  `DELETE /api/docs/:slug/versions/:versionId` → `{versionId, notesRemoved, doc}`; the
  head itself is `422 cannot_delete_head` (roll back first) and an unknown id is
  `404 version_not_found`. Deleting never renumbers: `meta.json` keeps a `nextVersion`
  high-water mark, so after removing v1 and v2 from a three-version document the next
  version is still `v4`.
- **Reading never scrolls sideways.** Wide content stays inside the column: in `.prose`
  long tokens break (`overflow-wrap: anywhere`), code blocks wrap instead of scrolling
  (`white-space: pre-wrap`), and below 700 px every table row becomes a stacked card
  whose cells are labelled from their column headers (`data-label` stamped by the
  markdown renderer, shown through `td::before`) so a five-column table reads at 320 px
  without a horizontal scroll. The `.table-wrap` frame stays as the scroll fallback on
  wider screens.

## Retention: how many versions a document keeps

- **Default 10, per document.** Every document carries `keepVersions` in its `meta.json`
  (10 when it is created or uploaded; filled in at startup for stores that predate the
  setting). `GET /api/docs` rows, `GET /api/docs/:slug` and the content payload all report
  the effective limit.
- **Pruning.** When a new version is registered (a reviewer deletion or update, an agent
  `POST /api/docs/:slug/versions`, or a store registration) the oldest versions beyond
  the limit are removed: the snapshot file, its cached render, its entry in
  `meta.versions`, and the notes written on that version. `pruneVersions` runs after
  every registration and reports `{pruned: [ids], notesRemoved}` in the response.
- **The head is never pruned.** Even with a limit of 1 or after a rollback to an old
  version, the current head stays. Version numbers are not reused: `meta.nextVersion` is
  untouched, so pruning v1–v8 still leaves the next version as `v14`, and `baseId` keeps
  the historical lineage even when the version it names has been pruned.
- **Lowering the limit prunes at once**, raising it deletes nothing. Rollback itself
  never prunes (it adds no version); it stays a pointer move with its event.
- **In the UI.** Opening History on the head shows `Keeps the last 10 versions — Change`.
  **Change** opens a bottom sheet (number field 1–1000, the current limit prefilled) whose
  hint names how many older versions saving removes right now when the new limit is
  below the number kept; the sheet validates the range and disables Save otherwise.
  Saving calls `PATCH /api/docs/:slug`, shows a toast with the pruned count, and refreshes
  the reader and the library list. Earlier versions are read-only views and show no
  Change control.
- **Migration.** A store from before the setting gets `keepVersions: 10` at the next
  `init`, and any document already over the limit is trimmed once then with a warning in
  the startup warnings list.

## Edit mode: stage edits, apply once

- **One session, many edits.** **Update** and **Delete** both open the same edit session
  (the mode bar reads **Edit mode**), and **Markdown** mode joins that same draft (see
  *Markdown mode* below). Entering either and switching between them keeps what is
  staged, so a reviewer can delete and replace as many passages as they like without a
  version being created per edit. The reader shows the staged draft — its
  rendered HTML, sections and table of contents all follow the draft — and the head on
  the server does not move until the session is applied.
- **The edit bar stays on screen.** The mode bar (the mode's hint, the pending count and
  the buttons) is sticky: it pins directly under the version/mode row (whose height it
  reads) and spans the sheet edge to edge, so the notice and **Apply** are visible at
  every scroll position.
- **Previews only.** Each applied update or deletion posts the draft markdown, the
  operation and the selection's offsets to `POST /api/docs/:slug/edit-preview`. The
  server applies the same `applyUpdate` / `applyDeletion` mapping as the one-shot
  endpoints (so clamping, formatting edge rules and refusals are identical), renders the
  result with markdown-it and answers `{markdown, html, title, titleSection, sections,
  words, lineCount, quote, text?, note}`. Nothing is written: no snapshot, no
  `meta.json` change, no ready-flag change, no version. Refusals (`422 cannot_update`,
  `cannot_delete`) show in the sheet and leave the draft as it was.
- **The bar's controls.** In edit mode the button is **Apply** (always present; it reads
  `Applying…` while the request is in flight). With a staged draft the bar shows the
  count — *N change(s) pending — Apply saves them as one new version* — and offers
  **Discard** (drops the draft, stays in edit mode, toast) and **Apply**. With nothing
  staged, **Apply** just leaves edit mode. Annotate mode keeps its own **Done** button.
  Markdown mode shows the same controls (its hint reads **Markdown mode — edit the source
  directly**, and a typed change counts as pending).
- **Apply is the only writer.** `POST /api/docs/:slug/commits` receives
  `{baseId, markdown, note}`; the server checks `baseId` is still the head
  (`409 version_conflict`), refuses markdown identical to the head (`422 cannot_commit`),
  and registers the draft as one new version through `registerVersion` (so retention,
  mirror rewrite, ready-flag clearing and numbering behave like any other version).
  The note is the single edit's own note when one change was staged
  (`Updated: “old” → “new”` / `Deleted: “…”`), or `Edited (N): <note>; <note>; …` for
  several (cut to 300 characters with an ellipsis). The reader swaps the new head in
  place, lands in read mode and toasts `Applied N changes as vN` (naming pruned versions
  if the retention limit trimmed any). Nothing else creates a version from edit mode:
  leaving edit mode never saves.
- **Leaving edit mode asks first.** Clicking **Annotate**, toggling the active
  Update/Delete/Markdown tool off, or any other exit from edit mode while a draft is
  staged opens a **Leave edit mode?** confirmation sheet: *“Your draft will be dropped: N staged
  change(s) has/have not been saved.”* Focus starts on **Cancel** (stay in edit mode
  with the draft untouched); **Drop draft** closes the sheet, discards the draft (toast
  `Draft dropped — N change(s) discarded`) and switches to the mode that was asked for —
  no version is written. Switching between Update and Delete is not leaving edit mode
  and never asks; Markdown → Update/Delete keeps the typed source by staging it into the
  draft (`kind: 'markdown'` preview), so nothing typed is lost.
- **Notes and marks while drafting.** Saved notes stay on the stored head version; while
  a draft differs from it their highlight boxes and tap-to-reopen are hidden, because
  their offsets no longer match the text. The draft lives only in the tab — a
  `beforeunload` warning guards against closing the page mid-session — and a new head
  arriving from outside (rollback, another tab, agent) clears it.
- **The one-shot endpoints stay.** `POST /api/docs/:slug/deletions` and
  `POST /api/docs/:slug/updates` still apply an edit and register the next version
  immediately for API clients; the reader no longer calls them.

## Markdown mode: edit the source

- **A fourth mode.** The version/mode row has **Annotate · Update · Delete · Markdown**
  (the row tightens its controls under 440 px so all four and History fit at 360 px with
  no sideways scroll; its measured height still positions the sticky mode bar).
- **The editor.** Markdown mode replaces the rendered prose and contents rail with a
  full-width monospace textarea (`.md-textarea`) pre-filled with the current draft's
  markdown — the head when nothing is staged, or the staged draft when there is one — and
  a small `N lines · N characters` counter. Spelling, autocorrect and autocapitalisation
  are off; the textarea grows with its content (window resize re-measures), so the page
  scrolls normally and the sticky bar stays on screen. Gestures, note marks and tap-to-open
  are off while the editor is open.
- **Typing is a staged change.** As soon as the textarea differs from the source it
  opened with, the bar reads *1 change pending — Apply saves them as one new version* with
  **Discard** and **Apply**. **Discard** resets the textarea to the head markdown and
  stays in Markdown mode. **Apply** sends the textarea source through
  `POST /api/docs/:slug/commits` with `{baseId: head (or the draft's base), markdown, note}`:
  the note is `Edited the markdown source` alone, or `Edited (N): …; Edited the markdown
  source` when swipe edits were staged too — one version for everything. The reader swaps
  the new head in place, returns to read mode and toasts `Applied N changes as vN`; the
  title, sections, contents rail, summary and list row all follow the new source (editing
  the H1 renames the document).
- **Refusals.** Empty markdown is refused by the commit endpoint (`400 invalid_markdown`,
  toast *A commit needs markdown content*) and the text stays in the editor; markdown
  identical to the head is refused with `422 cannot_commit`; anything over 512 000
  characters (`MAX_DOC_MARKDOWN`, the upload limit — commits no longer use the agent's
  256 000 cap) is `422 cannot_commit`. Apply with nothing pending just leaves Markdown
  mode.
- **Switching tools keeps the source.** Markdown → Update or Delete with unsaved text
  stages it into the draft first (`POST /api/docs/:slug/edit-preview` with
  `kind: 'markdown'` renders the source and returns the preview plus the same
  `Edited the markdown source` note) and lands in the chosen tool with one pending
  change; switching back to Markdown shows the staged text again. Previewing `kind:
  'markdown'` writes nothing — no snapshot, no version — just like the other previews.
- **Leaving.** Any exit from Markdown mode with a draft (a typed change or earlier swipe
  edits) goes through the same **Leave edit mode?** sheet — Cancel returns to the editor
  with the text kept, Drop draft discards it without writing a version.

## Annotate, update and delete modes

- **The mode buttons.** The head version's reader carries **Annotate**, **Update** and **Delete**
  toggles next to History. Each is a toggle: tapping it turns that mode on (ink fill,
  `aria-pressed`), tapping it again — or the **Done** button in the bar under the header — returns
  to reading; tapping another button switches modes directly. Off, the page is a plain reading
  view: swipes scroll, and tapping a highlighted passage or a section heading still reopens its
  note. A mode turns the reader into a selector: swipes select text at once and the page stops
  scrolling (`.reader.annotating { touch-action: none }` plus `preventDefault` on every touch
  move). A reload always starts in read mode; earlier versions never offer the buttons. History
  keeps its word on wide screens and folds to a clock icon on phones so the row still fits.
- **The row anchors while you read.** The version strip / mode buttons / History row (`.doc-meta`) is
  `position: sticky` at the top of the sheet: once the title scrolls away it pins there, edge to
  edge, and takes a hairline (`is-stuck`) while content passes beneath it. So the modes, History
  and the version links are one tap away at any scroll position on every viewport.
- **Swipe to select.** In any mode, press and drag selects text. While the finger is down the
  highlight is a live preview of exactly what it covers — it follows every move, including into
  margins and line gaps — and on lift the selection snaps to word boundaries at both ends;
  holding still without dragging picks the word under the finger; dragging near the top or bottom
  of the sheet auto-scrolls, so a selection can run past the screen. (With a mouse, press-drag
  selects at once; a plain click does nothing.)
- **A swipe is never dropped silently.** If the finger starts off text (the header, the mode bar,
  a margin, the gap between blocks), the anchor lands on the first text it reaches; probes 8–24 px
  up/down cover line gaps; a one-move flick still commits; and if the browser's caret-from-point
  API is missing or will not resolve into `user-select: none` text, a geometry fallback (the block
  under the point → its line boxes → a binary search for the nearest character) finds the caret
  instead. Anything that still throws inside a gesture is reported as a "Selection failed: …" toast
  rather than doing nothing.
- **A heading is a section.** In Annotate and Delete modes a heading always means its whole
  section — the heading and everything under it: touching, swiping or holding on a heading selects
  the section (live preview included), and in Annotate mode it becomes a section note (amber). In
  Delete mode any selection that touches a heading pulls in its whole section, and the server does
  the same for any API selection that overlaps a heading block — so deleting a section heading
  always deletes the heading plus everything under it, sub-headings included. In Update mode a
  heading is not expanded: touching it selects the heading's own text so it can be renamed. The
  delete confirm sheet says so: its title is **Delete this section?**, the reference reads
  `Section · path`, and the note line says the heading and everything under it (sub-sections
  included) will be deleted.
- **Update mode touches one section at a time.** A swipe in Update mode is clamped to the section
  it started in. On a heading it stops at the end of the heading line (the heading's own text, no
  expansion to the section content — that would swallow nested sub-sections when a parent heading
  is selected). In a section's content it stops at the edge of that section's own content: before
  the next heading, sub-headings included, so it never flows into another section or a child
  section. A selection therefore covers either the heading or one section's own text — never
  both, and never two headings. The live preview is clamped as the finger crosses the edge, and
  the sheet's quote / prefill reflect exactly the clamped span.
- **Lifting the finger** opens the note sheet: the quoted passage (or
  `Section · path` for a section note) and a textarea, focused so the keyboard
  opens; the sheet lifts above the keyboard on iOS via `visualViewport` and
  Chrome resizes the layout viewport (`interactive-widget=resizes-content`).
  Cancel or Escape leaves nothing behind; Save writes the note through the API.
  The mode stays on after saving so several passages can be marked in a row.
  Clicks in the sheet's first 350 ms are ignored, so the closing click of the
  gesturing touch cannot dismiss the sheet or press a button by accident.
- **Delete mode.** The same gestures select, but the live preview is tinted red and lifting the
  finger opens a confirmation sheet instead of the composer: the quoted passage (or
  `Section · path`) with a red swatch, a line saying what will go from the edit draft and which
  version keeps its notes, focus on **Cancel**, and a red **Delete**. Delete-mode selections keep
  the punctuation the finger covered (a sentence-ending `.` is part of the selection, not trimmed
  off), and a partial edit that leaves only punctuation behind drops the block instead of leaving
  a stray `.` in the document. Confirming calls `POST /api/docs/:slug/edit-preview` with the draft
  markdown, `kind: 'delete'` and the selection's offsets; the server applies the deletion in memory
  and returns the new markdown, its rendered HTML and sections, and the `Deleted: “…”` note; the
  reader swaps the draft in place and shows it as pending in the edit bar. Nothing is stored until
  **Apply** registers the whole session as one version (see *Edit mode* above).
  Refusals from the server — a selection on the title, a selection that starts or ends inside
  formatted text — appear in the sheet and leave the draft untouched.
- **Update mode.** The same swipe gestures select the text to replace (live preview in the accent
  tint), clamped to one heading line or one section's own content (see *Update mode touches one
  section at a time* above), and lifting opens the update sheet instead of the
  composer: title **Update this text?**, the quoted selection with an accent swatch, a
  **Replacement** textarea pre-filled with the selected content (the visible text — inline
  formatting does not show up as synthetic line breaks), focus in the textarea, **Cancel** and
  **Apply update** (disabled when empty — use Delete mode to remove a passage). Applying calls
  `POST /api/docs/:slug/edit-preview` with the draft markdown, `kind: 'update'`, the selection's
  offsets and the edited text; the server replaces the selected source span with the text (inside
  one block it keeps the block's own syntax — `## `, list/quote markers, fences, surrounding
  `**`/backticks — and refuses edits that start or end inside formatted text and reach beyond it;
  across blocks it replaces the whole span) and returns the new markdown, its rendered HTML and
  sections, and the `Updated: “old” → “new”` note without storing anything. The reader swaps the
  draft in place and counts it in the edit bar; the version is written when **Apply** saves the
  session (see *Edit mode* above). Refusals (title, formatted edge, unchanged text) show their
  message in the sheet and leave the draft untouched.
- **Marks.** Saved notes and the live swipe preview are both painted as a layer
  of tinted boxes over the text (`.mark-layer`, rebuilt from
  `Range.getClientRects()` and placed relative to the reader, so they scroll
  with it): range notes in the accent tint (`--mark-text`), section notes in
  amber (`--mark-heading`), the live preview a shade stronger and rebuilt on
  every move — so the highlight follows the finger, in every browser — and the
  live delete preview in the negative tint (`live-del` / `live-del-sec`). The
  article DOM is never wrapped or mutated, and the layer repaints on resize,
  rotation and late font loads. (The CSS Custom Highlight API was the first
  approach, but WebKit does not paint `::highlight()` over `user-select: none`
  text, so it left WebKit readers with no marks at all.) Marks are rebuilt from
  the API after a reload; where `<dialog>.showModal` is missing, the note sheet
  falls back to a plain open dialog.
- **Tap a highlight** to reopen its note: edit the text, delete it, or (on an
  earlier version) read it. Notes belong to the version they were written on;
  only the head version accepts new ones.
- **Copy.** Every section heading carries a copy button (the title row's
  copies the whole document): it copies that section's raw markdown, subtree
  included, and shows a "Section copied" toast. On plain `http://` LAN URLs
  where `navigator.clipboard` is unavailable it falls back to
  `execCommand('copy')`.
- Text selection is parked (`user-select: none`) inside the reader: the
  browser's own selection would fight the custom highlight and the iOS callout
  menu would cover the text. The trade-off is no keyboard-only way to make a
  selection yet — noted as an open question.

## Run locally

Requires Node 20.19+ (Vite 8).

```bash
npm install
npm start          # builds the SPA, then serves http://localhost:3080
```

`npm start` runs the Vite build first (via `prestart`) and then serves
`http://localhost:3080` from Express, with `/api` on the same origin.

For a dev loop with HMR, run the API and the Vite dev server in two terminals:

```bash
npm run dev:server   # Express on :3080, restarts on server changes
npm run dev          # Vite on :5173, proxies /api to :3080
```

| Env | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3080` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `DOCS_DIR` | `./docs` | Markdown files to serve; also the live mirror target |
| `DATA_DIR` | `./data` | Version store |

On first start every top-level `*.md` in `DOCS_DIR` becomes `v1` of a document
(slug from the filename). Files added later are picked up on the next start.
Edits typed directly into a mirrored file are **not** imported: the store is
the source of truth, and the server logs a warning when a mirror differs from
its head.

## Docker

```bash
COMMIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --build     # http://localhost:3080
```

`docker compose` starts two services: **`web`** (the app image, not published on
the host) and **`nginx`** (built from `docker/nginx.Dockerfile` with
`docker/nginx.conf`), which listens on `${PORT:-3080}` and proxies to `web:3080`.
`web` waits for its healthcheck (`GET /api/health`) before nginx starts. `docs/`
is mounted at `/docs` and `data/` at `/data`; point those mounts elsewhere with
`DOCS_VOLUME=/path/to/docs DATA_VOLUME=/path/to/data`. The app container runs as
`${UID:-1000}:${GID:-1000}` so the store it writes stays owned by you. The
`COMMIT_SHA` build arg is what the footer's build id shows (it defaults to
`dev` when omitted, since `.git` is not part of the build context).

**nginx in front** (`docker/nginx.conf`):
- **gzip** for every text response the app serves (`text/*`, JavaScript, JSON,
  SVG) above 1 KB — the 116 KB bundle goes out as ~38 KB, the 110 KB rendered
  content of the spec as ~29 KB — with `Vary: Accept-Encoding`.
- **A 5 s micro-cache** (`proxy_cache`, `proxy_cache_lock`,
  `proxy_cache_use_stale updating` + `proxy_cache_background_update` for
  stale-while-revalidate) on the two heavy reads: `GET /api/docs` and
  `GET /api/docs/<slug>/content` (key includes the query string, so an explicit
  `?version=` is cached separately). The response carries `X-Cache-Status:
  MISS|HIT|BYPASS|UPDATING`. A request with the header `X-Cache-Bypass: 1`
  skips the cached copy and refreshes it; the web client sends that header for
  six seconds after any of its own mutations (upload, annotate/edit/ready,
  rollback, delete) so a refetch never reads stale state.
- Everything else passes straight through — `/api/docs/:slug/ready` (which the
  app serves `no-store`), annotations, events, POST/PATCH/DELETE, the SPA
  routes and `/assets/*` (browser-cached as below). `client_max_body_size` is
  3 MB so the app's own 2 MB JSON limit gives the error.

App-side caching is set so a redeploy is picked up on the next load:
`index.html` (root and every client-side route) is served `Cache-Control:
no-cache` because it names the hashed bundle, files under `/assets/` are
`public, max-age=31536000, immutable`, other static files (the fonts) keep one
hour, and a request for a missing `/assets/*` file returns `404` instead of the
HTML page — so a stale page fails loudly rather than rendering blank.

**Inside the app**, a version's title, word count and section count are computed
once when its snapshot is written (on import, upload, a new version, a rollback,
and backfilled at startup for older stores) and kept in `meta.json` beside the
version, so `GET /api/docs`, `GET /api/docs/:slug` and the History list read JSON
only and never parse markdown. The rendered HTML/section tree of a version is
parsed once and cached in memory (`renderCache`, keyed by slug and version id —
snapshots are immutable; entries are dropped when a version or document is
deleted).

## API

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/health` | `{ok, docs}` |
| GET | `/api/docs` | `{docs: [{slug, title, headVersionId, versionCount, sectionCount, words, annotationCount, ready, keepVersions, createdAt, updatedAt}], recent: [{slug, title, versionId, baseId, isHead, createdAt, note}]}` — `?ready=1` (`true`) narrows `docs` to the documents marked ready |
| POST | `/api/docs` | `201 {doc}` + `Location` — add a document from an uploaded `.md`: body `{filename, markdown}`; the slug comes from the file name (`409 document_exists`, `400 invalid_document` / `invalid_markdown`, `422 cannot_create`) |
| DELETE | `/api/docs/:slug` | `{slug, deleted: true}` — removes the document, its mirror file and its store (versions, notes, events); `404 doc_not_found` |
| DELETE | `/api/docs/:slug/versions/:versionId` | `{versionId, notesRemoved, doc}` — removes an old revision, its snapshot and the notes written on it; the head is `422 cannot_delete_head`, an unknown id `404 version_not_found` |
| PATCH | `/api/docs/:slug` | `{doc, pruned, notesRemoved}` — sets the document's version retention: body `{keepVersions}` (whole number 1–1000; `400 invalid_keep_versions`, `404 doc_not_found`). Lowering the limit prunes the oldest non-head versions at once and lists their ids in `pruned`; raising it deletes nothing |
| GET | `/api/docs/:slug` | Doc metadata with `versions[]` (`id, baseId, createdAt, note, isHead, annotationCount`), `ready`, `readyAt`, `keepVersions` |
| GET | `/api/docs/:slug/content?version=` | `{versionId, headVersionId, isHead, baseId, createdAt, note, ready, readyAt, keepVersions, title, markdown, html, lineCount, words, sections, titleSection, versions}` — `html` is rendered and anchor-tagged; default version is head |
| GET | `/api/docs/:slug/versions` | `{slug, versions[]}` |
| GET | `/api/docs/:slug/sections?version=` | `{versionId, headVersionId, isHead, sections}` — heading tree with `{id, level, title, path, startLine, endLine, parentId, isTitle, children}` (endLine exclusive) |
| GET | `/api/docs/:slug/sections/:sectionId?version=` | `{versionId, isHead, section, source}` — `source` is the raw markdown of the section and its subtree |
| GET | `/api/docs/:slug/annotations?version=&status=` | `{annotations: [...]}` — `version=head` (or `vN`) narrows to one version, no `version` returns every version; `status` is `open` for now |
| POST | `/api/docs/:slug/annotations` | `201 {annotation}` + `Location`. Body `{versionId?, kind, sectionId?, start?, end?, quote?, prefix?, suffix?, comment}` |
| PATCH | `/api/docs/:slug/annotations/:id` | `{annotation}`. Body `{comment}` |
| DELETE | `/api/docs/:slug/annotations/:id` | `{id}` |
| GET | `/api/docs/:slug/events` | `{events: [{id, type: "rollback", at, from, fromNote, to, reason, by}]}` — rollback events, oldest first |
| POST | `/api/docs/:slug/deletions` | `201 {version, doc, pruned, notesRemoved, deletion}` + `Location` — one-shot API edit: removes the selected text from the head version and registers the next version immediately. Body `{versionId, start, end}` |
| POST | `/api/docs/:slug/updates` | `201 {version, doc, pruned, notesRemoved, update}` + `Location` — one-shot API edit: replaces the selected text in the head version with `text` and registers the next version immediately. Body `{versionId, start, end, text}` |
| POST | `/api/docs/:slug/edit-preview` | `{slug, kind, markdown, html, title, titleSection, sections, words, lineCount, quote, text, note}` — edit mode: applies one delete or update to the posted draft `markdown` in memory (body `{markdown, kind: "delete"|"update", start, end, text?}`) and returns the new markdown, its render and the history note; `kind: "markdown"` (body `{markdown}`) renders a whole replacement source and returns it with the note `Edited the markdown source`. Nothing is stored and no version is made. `400 invalid_edit` / `invalid_update`, `422 cannot_delete` / `cannot_update` / `cannot_edit`, `404 doc_not_found` |
| POST | `/api/docs/:slug/commits` | `201 {version, doc, pruned, notesRemoved}` + `Location` — edit mode: registers the staged draft (or a raw Markdown-mode source) as one version on top of the head. Body `{baseId, markdown, note?}`; markdown up to 512 000 characters (the upload limit); `400 invalid_version` / `invalid_markdown` / `invalid_note`, `409 version_conflict`, `422 cannot_commit`, `404 doc_not_found` |
| GET | `/api/docs/:slug/ready` | `{ready, readyAt, headVersionId, annotationCount}` — `Cache-Control: no-store` + `ETag`; send `If-None-Match` for a `304` |
| POST | `/api/docs/:slug/ready` | `{ready, readyAt, headVersionId, annotationCount}` — marks the head ready for review. Body `{versionId?}` (default head); stale version `409 version_conflict`; idempotent |
| POST | `/api/docs/:slug/versions` | `201 {version, doc, pruned, notesRemoved}` + `Location` — an agent-registered version. Body `{baseId, markdown, note?}`; `400 invalid_version` / `invalid_markdown` / `invalid_note`, `409 version_conflict`, `422 cannot_register` |
| POST | `/api/docs/:slug/rollbacks` | `201 {event, doc}` + `Location` — moves the head back to `toVersionId` and records why; the rejected version stays. Body `{versionId?, toVersionId, reason}`; `400 invalid_rollback` / `invalid_reason`, `404 version_not_found`, `409 version_conflict`, `422 cannot_rollback` |
| GET | `/api/docs/:slug/rejections` | `{rejections: [{id, at, rejectedVersionId, rejectedNote, restoredVersionId, reason}]}` — the last five rollbacks, newest first |

An annotation is
`{id, versionId, kind: "range"|"section", sectionId, start, end, quote, prefix, suffix, comment, status, createdAt, updatedAt}`.
`start`/`end` are character offsets into the document's rendered text for the
version it was written on: the title heading's text, then the article body,
with a newline between every pair of text nodes so a heading and the paragraph
under it can never read as one word. Range notes also carry `quote` and 32
characters of `prefix`/`suffix` context, section notes carry the `sectionId`
and quote the heading title.

Write rules: a note can only be added to the head version (`409
version_not_head`), and edited or deleted only while its version is still head
(`409 annotation_locked`); `comment` is required and at most 4000 characters
(`400 invalid_comment`); a range needs integer `start`/`end` with `0 <= start <
end` and a section note needs a `sectionId` that exists in that version (`400
invalid_annotation`); unknown ids are `404 annotation_not_found`.

**Deletions.** `POST /api/docs/:slug/deletions` takes the same offsets as an
annotation — `start`/`end` in the head version's rendered-text space — plus the
`versionId` the reader was showing (a stale id is `409 version_conflict`; bad
offsets are `400 invalid_deletion`). `server/deletion.js` re-renders the
markdown with the same pipeline the page uses, rebuilds the same offset space
from the rendered text nodes (title first, `"\n"` between text nodes), cuts the
selection back into markdown source through a character alignment between each
touched block's source and its rendered text, and returns the new markdown.
Blocks the selection covers entirely lose their source lines; a selection that
touches a heading block is expanded to that heading's whole section (heading,
body and sub-sections) before editing; partial selections edit inside the
block: whole formatting wrappers (`**…**`, `` `…` ``, `[text](url)`) around a
fully selected run come along, list/quote markers left empty lose their line,
a partial edit that leaves only punctuation/markers drops the block, and one
space goes with a word deleted between two spaces. Refusals are `422
cannot_delete` with a message: a selection on the
title, a selection that starts or ends inside formatted text while reaching
beyond it, a selection that cannot be located, or one that would empty the
document. On success the new version's note is `Deleted: “<quote>”` (80 chars
max), the response is `{version, doc, deletion: {fromVersionId, toVersionId,
start, end, quote}}`, and notes written on the previous version stay with it
(and lock, as with any older version).

**Updates.** `POST /api/docs/:slug/updates` takes the same offsets as a deletion plus `text`, the
replacement markdown typed in the sheet. The same head check (`409 version_conflict`) and offset
validation (`400 invalid_update`) apply; `text` must be a string (`400 invalid_update`), non-empty
and at most 20 000 characters, and the edit must actually change the document (`422
cannot_update`). `server/update.js` maps the selected rendered-text span back to the block's source
through the same character alignment and formatting-wrapper rules as deletion, replaces that source
span with the new markdown (outside the selection the block's prefix/suffix — heading marker, list
marker, fence lines — stays), applies the same seam tidy-up, and refuses a selection on the title, a
selection that starts or ends inside formatted text while reaching beyond it, an empty replacement,
and one that leaves the document unchanged. On success the new version's note is `Updated: “<old>”
→ “<new>”` (48 chars each), the response is `{version, doc, update: {fromVersionId, toVersionId,
start, end, quote, text}}`, and notes on the old version stay with it and lock.

Errors are JSON: `{"error": {"code": "version_not_found", "message": "…"}}`.

Behind the compose stack's nginx, `GET /api/docs` and `GET /api/docs/:slug/content`
may be answered from a 5 s micro-cache (`X-Cache-Status: MISS|HIT|BYPASS|UPDATING`
in the response). Send `X-Cache-Bypass: 1` to skip the cached copy and refresh it
— the web client does that automatically for a few seconds after its own writes.
Nothing else is cached by nginx (`/ready`, `/events`, annotations, writes and
`/assets/*` behave exactly as before).

## Layout

```
server/        config.js · markdown.js (render + sections) · deletion.js (offset → markdown edit) · update.js (offset → replacement) · store.js (versions, mirrors, annotations) · api.js · index.js
src/           main.js · App.svelte · app.css (plain CSS, design tokens)
  lib/         api.js · router.js · format.js · icons.js · state.svelte.js · toast.svelte.js · version.js
               annotate.js (gesture engine) · textmap.js (text offsets ↔ DOM ranges) · snap.js
               DocList.svelte · Reader.svelte · Composer.svelte · UpdateSheet.svelte · DeleteConfirm.svelte · RollbackSheet.svelte · ConfirmSheet.svelte · Sidebar.svelte · Topbar.svelte · HistoryList.svelte
               TocList.svelte · StateBlock.svelte · SkeletonList.svelte · SkeletonReader.svelte · BrandMark.svelte
public/fonts/  IBM Plex Sans + IBM Plex Mono (self-hosted, copied to dist/ by Vite)
index.html · vite.config.js
docs/          three sample markdown files
test/          markdown.test.js · store.test.js · api.test.js · snap.test.js · delete.test.js · deletion.api.test.js · update.test.js · update.api.test.js · content-range.test.js · static.test.js · handoff.test.js · handoff.api.test.js · lifecycle.test.js · lifecycle.api.test.js · summary.test.js · retention.test.js · retention.api.test.js · edits.test.js · edits.api.test.js (node --test)
Dockerfile (multi-stage: Vite build → runtime image) · docker-compose.yml (web + nginx) · docker/nginx.conf · docker/nginx.Dockerfile · .github/workflows/ci.yml
```

## Tests

```bash
npm test           # API tests use a temp stand-in for dist/, so no build is needed
npm run build      # the client build; CI runs this before the tests
```

166 tests on the Node test runner: section extraction (nesting, setext, fences,
front matter, duplicates, sources), the version store (import, register,
conflicts, mirrors, re-init warnings, recent versions, annotations and their
head-version lock), the HTTP API (shapes, 404/409/400 codes, ETag/304, SPA
fallback, annotation CRUD), the word-snapping helpers (`snap.js`: collapsed
caret, gap, backwards drags, heading bounds, context windows), and deletions
(`delete.test.js`: offset space parity, plain/whole-paragraph edits, bold, code,
links, list items, sections, multi-block seams, fences, blockquotes, refusals —
plus `deletion.api.test.js`: 201/409/400/422/404 paths, mirror and version
history, notes locked after a delete), and updates (`update.test.js`: plain,
whole-paragraph, bold, code, link, list, ATX/setext heading rename, fence,
blockquote, multi-line and multi-block replacements, refusals — plus
`update.api.test.js`: 201/409/400/422/404 paths, update versions and stale ids,
mirror rewritten, old version kept, notes locked after an update), static
serving (`static.test.js`: `index.html` revalidates on every load, hashed
`/assets/*` files are immutable, missing bundles 404 instead of answering HTML),
and update clamping (`content-range.test.js`: a section's own content runs up to
its first child heading, a parent with only sub-headings has no content range,
a parent's own intro is clamped before its children, no range covers a heading),
and the hand-off (`handoff.test.js`: markReady idempotence and clearing, agent
versions with note caps and stale bases, rollback moving the head, recording the
event and keeping the rejected version and its locked notes, rollback
validation, stacked rollbacks and the last-five rejections — plus
`handoff.api.test.js`: 200/201/400/404/409/413/422 routes, ready ETag changes,
Location headers, mirror rewritten, numbering after a rollback), and the
document lifecycle (`lifecycle.test.js`: uploading a document with its mirror
and title fallback, name/markdown validation and duplicate slugs, deleting a
document and its store, deleting an old revision with its notes while refusing
the head, numbers never reused after deletions and rollbacks, the ready-only
listing — plus `lifecycle.api.test.js`: 201 + Location on upload, 400/409/422
refusals, document delete 200/404, version delete 200/404/422, `?ready=1`
filtering), plus the table `data-label` tests in `markdown.test.js`, and the
version summaries and render cache (`summary.test.js`: every new version gets a
summary that matches its rendered content, `init` backfills summaries for an
older store, the list and metadata answer with the snapshot file removed,
rendered content is cached per version and stays right across rollback and
delete), and version retention (`retention.test.js`: the default keeps the newest
10, old snapshots go while the files and notes of pruned versions are removed,
ids are never reused, a per-document limit survives a restart and leaves other
documents alone, `init` fills the default for an older store and trims what is
over it, lowering a limit prunes at once, the head survives a limit of 1 and a
rollback, bad limits are refused — plus `retention.api.test.js`: `PATCH
/api/docs/:slug` 200/400/404, `keepVersions` in the list, the metadata and the
content, `pruned` reported by registrations), and edit mode (`edits.test.js`:
previews stack deletes and updates without writing a snapshot, a version or
clearing the ready flag; preview refusals mirror the real edits; `commitEdits`
turns the stacked draft into one version with the combined `Edited (N): …`
note, clears ready and still honours retention; a stale base, blank/identical
markdown, bad note and unknown doc are refused; a `kind: 'markdown'` preview renders
a replacement source without writing; a raw commit can restructure the document (new
title, section, table) up to the 512 000-character upload limit — plus
`edits.api.test.js`: `POST /edit-preview` shape and validation (including
`kind: 'markdown'`), `POST /commits` 201 + Location, stale base 409 with nothing
changed, identical copy 422, unknown doc 404).

## Demo data

`docs/*.md` are written for this repo (a release draft, an annotation spec and
reading-flow notes) and are what `npm start` shows. The live demo above mounts
a copy of those files plus a seeded store: `annotation-model` has `v2`,
`release-0-4-draft` has `v2` and `v3`, all created with `registerVersion()`
(the same function the API will call), so the History sheet and read-only
version view have something real to show. The demo's `release-0-4-draft` (v3)
also carries three notes written through `POST .../annotations` — two range
notes (the passage about annotations surviving a rewrite, and the rollback
bullet) and one section note on `## Summary` — so both mark colours are visible
on first open. A fresh checkout starts with no notes. The deployed demo also carries
the ISD314 signed-URL spec (`isd314-signed-urls`, added as v1 with a title line so
the reader has a heading) and an agent version on `reading-flow-notes` from the
review-agent cron job; neither is in the repo's `docs/`.

## Design notes

App style dealt by the `taste` skill: **framed-sheet** (light) — tinted frame
with a white sheet, IBM Plex Sans, IBM Plex Mono for IDs and code only, accent
`#1b6c80` reserved for the current version, links and range marks; amber
`#a86f0c` is the section-note colour (and the highlight line in the brand
glyph); the negative `#c4242a` is used only for deletion (the delete preview
tints, the confirmation sheet's swatch and its filled Delete button); Update mode
reuses the accent tint, the composer's field styles and its primary Save button.
On phones the three mode buttons drop to their own full-width row under versions
and History so the row still fits a 360 px screen. The hand-off reuses what was
already there: the **Ready for review** pill is the positive pill (`--pill-positive-*`),
the History **Activity** rows reuse the history row geometry (version id in mono, like
`hist-v`), and the rollback sheet reuses the composer's modal, field and button styles
(the pair of versions is a `--raised` block, not a table). The document lifecycle reuses
the same shapes: **Add document** is the outlined button from the hand-off row, the
confirm sheets share the composer's modal and the delete sheet's filled negative button
(focus starts on Cancel), the History **Delete** action is the accent action in the
negative colour, and the History footer's **Delete document** is a `btn-danger` text
button under a hairline. Phones don't squeeze a table into a sideways scroll: below
700 px each row is a `--border` card whose cells carry their column header as a small
muted label (`data-label` from the renderer), the header row is hidden, and cells read
left even where markdown-it centres a column; code blocks wrap (`pre-wrap`) and long
tokens break (`overflow-wrap: anywhere`) so the document itself never scrolls sideways.
The build id in the sidebar foot / page foot is mono (its two lines
carry `taste-skill-ignore`). Lint (`--app`): 0 FAIL, 11 WARN (9 × mono, the dealt face for
ids/code, the version pair included; 1 × shadow, on the dialog; 1 × em-dash, from the
copy). Inspector on the reader (`release-0-4-draft`): 0 FAIL / 0 WARN. Inspector on the
document list: 0 FAIL / 2 WARN — `hero-void` (the white sheet is the library's page
surface and a handful of documents cannot fill a 900 px viewport; content spans both
columns from the top) and `tiny-text` (47 % under 13 px: the list's metadata columns —
version, date, latest-version notes — are 12 px labels, the app-screen meta size).
Inspecting a long uploaded spec (`isd314-signed-urls`) shows two document-content
findings and three content-shape WARNs we do not style away: `example.com` in its
sample URLs, a 54-character title wrapping to three lines at 390 px, its own multiple
H1s, and numeric cells in its tables.
