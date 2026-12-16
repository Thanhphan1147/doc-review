# doc-review

A mobile-first review surface for markdown documents. You read a document and
annotate it; an agent outside this app reads those notes through a small HTTP
API and registers a new version; you keep or roll back that version with a
reason the next run can read.

**Live demo:** http://192.168.1.14:3080 — sample documents, plus two seeded
extra versions so the version strip, History sheet and read-only view can be
seen (see [Demo data](#demo-data)).

The UI is a **Svelte 5** single-page app (runes, no SvelteKit) built with
**Vite**, styled with plain CSS (no Tailwind) from the tokens in
`src/app.css`; the server is Express 5 + markdown-it, no other runtime
dependencies.

## What exists today (steps 1–2)

- **Reader.** Document list with section and word counts and a latest-version
  column; a reading view with a contents rail on wide screens and a Contents
  sheet on narrow ones; a version strip and History sheet; earlier versions
  open read-only with a notice back to the current one.
- **Annotate mode** (below): an explicit **Annotate / Done** toggle in the reader (its version strip / Annotate / History row sticks to the top of the sheet while you scroll), swipe-to-select
  while scrolling is off, whole-section notes from a heading, a bottom-sheet composer, saved
  highlights in two colours, tap a highlight to edit or delete, a copy button on every section.
- **Build version.** The app's version and short commit (`v0.2.3 · <short commit>`) sit at the bottom of
  the screen — pinned to the bottom of the sidebar on wide screens, at the end of the page on
  phones and tablets — so a deployed demo can be told apart at a glance. Vite bakes it in from
  `package.json` and `git rev-parse --short HEAD` (or the `VITE_COMMIT_SHA` / `COMMIT_SHA` build
  arg, which is how the Docker image gets it).
- **Versioned store.** `DATA_DIR/<slug>/` holds `meta.json`,
  `annotations.json`, `events.json` and one markdown snapshot per version
  (`versions/v1.md`, `v2.md`, …). The head version is mirrored back to
  `DOCS_DIR/<slug>.md`, so the agent's world stays plain markdown files.
  `registerVersion()` appends a snapshot, moves the head, clears the ready flag
  and rejects a stale base with `409`; there is still no HTTP write route for
  versions.
- **Sections.** Every document is split by its heading tree. A section runs
  from its heading to the next heading of the same or higher level, so
  `## Methods` includes its `###` children. The leading H1 is the title
  section and spans the whole document. Fenced code is never scanned for
  headings, setext headings count, and YAML front matter is blanked without
  shifting line numbers. Every top-level block in the rendered HTML carries
  `data-line` and `data-section`; the title in the page header carries the same
  attributes for the title section.
- **API** (below): read routes plus writing annotations; `GET
  /api/docs/:slug/ready` with an `ETag` so a polling agent can stop on `304`.

Not in this step: the Ready button and its write route, `POST` routes for
versions and rollback, rejection events, the diff view — that is step 3.

## Annotate mode

- **The Annotate button.** The head version's reader carries an **Annotate** toggle next to
  History. Off, the page is a plain reading view: swipes scroll, and tapping a highlighted passage
  or a section heading still reopens its note. On, the button turns to **Done** (ink fill), a bar
  under the header says what the mode does, and the reader takes the finger: swipes select text at
  once and the page stops scrolling (`.reader.annotating { touch-action: none }` plus
  `preventDefault` on every touch move). **Done** returns to reading and scrolling; a reload always
  starts in read mode; earlier versions never offer the button.
- **The row anchors while you read.** The version strip / Annotate / History row (`.doc-meta`) is
  `position: sticky` at the top of the sheet: once the title scrolls away it pins there, edge to
  edge, and takes a hairline (`is-stuck`) while content passes beneath it. So annotate mode, History
  and the version links are one tap away at any scroll position on every viewport.
- **Swipe to select.** In annotate mode, press and drag selects text. While the finger is down the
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
  instead. Anything that still throws inside a gesture is reported as an "Annotate failed: …" toast
  rather than doing nothing.
- **Press and hold on a heading** selects the whole section — the heading and everything under it
  — and paints it amber; a drag that begins in a heading selects inside that heading only and
  stops at the end of the heading line.
- **Lifting the finger** opens the note sheet: the quoted passage (or
  `Section · path` for a section note) and a textarea, focused so the keyboard
  opens; the sheet lifts above the keyboard on iOS via `visualViewport` and
  Chrome resizes the layout viewport (`interactive-widget=resizes-content`).
  Cancel or Escape leaves nothing behind; Save writes the note through the API.
  The mode stays on after saving so several passages can be marked in a row.
  Clicks in the sheet's first 350 ms are ignored, so the closing click of the
  gesturing touch cannot dismiss the sheet or press a button by accident.
- **Marks.** Saved notes and the live swipe preview are both painted as a layer
  of tinted boxes over the text (`.mark-layer`, rebuilt from
  `Range.getClientRects()` and placed relative to the reader, so they scroll
  with it): range notes in the accent tint (`--mark-text`), section notes in
  amber (`--mark-heading`), the live preview a shade stronger and rebuilt on
  every move — so the highlight follows the finger, in every browser. The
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

`docs/` is mounted at `/docs` and `data/` at `/data`. The container runs as
`${UID:-1000}:${GID:-1000}` so the store it writes stays owned by you. The
`COMMIT_SHA` build arg is what the footer's build id shows (it defaults to
`dev` when omitted, since `.git` is not part of the build context).

## API

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/health` | `{ok, docs}` |
| GET | `/api/docs` | `{docs: [{slug, title, headVersionId, versionCount, sectionCount, words, annotationCount, ready, createdAt, updatedAt}], recent: [{slug, title, versionId, baseId, isHead, createdAt, note}]}` |
| GET | `/api/docs/:slug` | Doc metadata with `versions[]` (`id, baseId, createdAt, note, isHead, annotationCount`), `ready`, `readyAt` |
| GET | `/api/docs/:slug/content?version=` | `{versionId, headVersionId, isHead, baseId, createdAt, note, title, markdown, html, lineCount, words, sections, titleSection, versions}` — `html` is rendered and anchor-tagged; default version is head |
| GET | `/api/docs/:slug/versions` | `{slug, versions[]}` |
| GET | `/api/docs/:slug/sections?version=` | `{versionId, headVersionId, isHead, sections}` — heading tree with `{id, level, title, path, startLine, endLine, parentId, isTitle, children}` (endLine exclusive) |
| GET | `/api/docs/:slug/sections/:sectionId?version=` | `{versionId, isHead, section, source}` — `source` is the raw markdown of the section and its subtree |
| GET | `/api/docs/:slug/annotations?version=&status=` | `{annotations: [...]}` — `version=head` (or `vN`) narrows to one version, no `version` returns every version; `status` is `open` for now |
| POST | `/api/docs/:slug/annotations` | `201 {annotation}` + `Location`. Body `{versionId?, kind, sectionId?, start?, end?, quote?, prefix?, suffix?, comment}` |
| PATCH | `/api/docs/:slug/annotations/:id` | `{annotation}`. Body `{comment}` |
| DELETE | `/api/docs/:slug/annotations/:id` | `{id}` |
| GET | `/api/docs/:slug/events` | `{events: []}` — rollback events land in the version-workflow step |
| GET | `/api/docs/:slug/ready` | `{ready, readyAt, headVersionId, annotationCount}` — `Cache-Control: no-store` + `ETag`; send `If-None-Match` for a `304` |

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

Errors are JSON: `{"error": {"code": "version_not_found", "message": "…"}}`.

## Layout

```
server/        config.js · markdown.js (render + sections) · store.js (versions, mirrors, annotations) · api.js · index.js
src/           main.js · App.svelte · app.css (plain CSS, design tokens)
  lib/         api.js · router.js · format.js · icons.js · state.svelte.js · toast.svelte.js · version.js
               annotate.js (gesture engine) · textmap.js (text offsets ↔ DOM ranges) · snap.js
               DocList.svelte · Reader.svelte · Composer.svelte · Sidebar.svelte · Topbar.svelte · HistoryList.svelte
               TocList.svelte · StateBlock.svelte · SkeletonList.svelte · SkeletonReader.svelte · BrandMark.svelte
public/fonts/  IBM Plex Sans + IBM Plex Mono (self-hosted, copied to dist/ by Vite)
index.html · vite.config.js
docs/          three sample markdown files
test/          markdown.test.js · store.test.js · api.test.js · snap.test.js (node --test)
Dockerfile (multi-stage: Vite build → runtime image) · docker-compose.yml · .github/workflows/ci.yml
```

## Tests

```bash
npm test           # API tests use a temp stand-in for dist/, so no build is needed
npm run build      # the client build; CI runs this before the tests
```

54 tests on the Node test runner: section extraction (nesting, setext, fences,
front matter, duplicates, sources), the version store (import, register,
conflicts, mirrors, re-init warnings, recent versions, annotations and their
head-version lock), the HTTP API (shapes, 404/409/400 codes, ETag/304, SPA
fallback, annotation CRUD) and the word-snapping helpers (`snap.js`: collapsed
caret, gap, backwards drags, heading bounds, context windows).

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
on first open. A fresh checkout starts with no notes.

## Design notes

App style dealt by the `taste` skill: **framed-sheet** (light) — tinted frame
with a white sheet, IBM Plex Sans, IBM Plex Mono for IDs and code only, accent
`#1b6c80` reserved for the current version, links and range marks; amber
`#a86f0c` is the section-note colour (and the highlight line in the brand
glyph). The build id in the sidebar foot / page foot is mono (its two lines
carry `taste-skill-ignore`). Lint: 0 FAIL, 9 WARN (8 × mono, the dealt face for
ids/code; 1 × shadow, on the dialog). Inspector: reader 0 FAIL / 0 WARN;
document list 0 FAIL / 1 WARN — `hero-void` (the white sheet is the library's
page surface and three sample documents cannot fill a 900 px viewport; content
spans both columns from the top).
