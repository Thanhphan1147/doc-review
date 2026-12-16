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

## What exists today (step 1)

- **Reader.** Document list with section and word counts and a latest-version
  column; a reading view with a contents rail on wide screens and a Contents
  sheet on narrow ones; a version strip and History sheet; earlier versions
  open read-only with a notice back to the current one.
- **Versioned store.** `DATA_DIR/<slug>/` holds `meta.json`,
  `annotations.json`, `events.json` and one markdown snapshot per version
  (`versions/v1.md`, `v2.md`, …). The head version is mirrored back to
  `DOCS_DIR/<slug>.md`, so the agent's world stays plain markdown files.
  `registerVersion()` appends a snapshot, moves the head, clears the ready flag
  and rejects a stale base with `409`; there is no HTTP write route yet.
- **Sections.** Every document is split by its heading tree. A section runs
  from its heading to the next heading of the same or higher level, so
  `## Methods` includes its `###` children. The leading H1 is the title
  section and spans the whole document. Fenced code is never scanned for
  headings, setext headings count, and YAML front matter is blanked without
  shifting line numbers. Every top-level block in the rendered HTML carries
  `data-line` and `data-section`; the title in the page header carries the same
  attributes for the title section.
- **Read API** (below), including `GET /api/docs/:slug/ready` with an `ETag` so
  a polling agent can stop on `304`.

Not in this step: annotate mode (hold-drag selection, the two mark colours,
the composer, section-heading selection), annotation writes, `POST` routes for
versions/rollback/ready, copy buttons. The read shape already carries what
they need (`data-line`, `data-section`, section source, versions, events).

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
docker compose up -d --build     # http://localhost:3080
```

`docs/` is mounted at `/docs` and `data/` at `/data`. The container runs as
`${UID:-1000}:${GID:-1000}` so the store it writes stays owned by you.

## API (read)

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/health` | `{ok, docs}` |
| GET | `/api/docs` | `{docs: [{slug, title, headVersionId, versionCount, sectionCount, words, annotationCount, ready, createdAt, updatedAt}], recent: [{slug, title, versionId, baseId, isHead, createdAt, note}]}` |
| GET | `/api/docs/:slug` | Doc metadata with `versions[]` (`id, baseId, createdAt, note, isHead, annotationCount`), `ready`, `readyAt` |
| GET | `/api/docs/:slug/content?version=` | `{versionId, headVersionId, isHead, baseId, createdAt, note, title, markdown, html, lineCount, words, sections, titleSection, versions}` — `html` is rendered and anchor-tagged; default version is head |
| GET | `/api/docs/:slug/versions` | `{slug, versions[]}` |
| GET | `/api/docs/:slug/sections?version=` | `{versionId, headVersionId, isHead, sections}` — heading tree with `{id, level, title, path, startLine, endLine, parentId, isTitle, children}` (endLine exclusive) |
| GET | `/api/docs/:slug/sections/:sectionId?version=` | `{versionId, isHead, section, source}` — `source` is the raw markdown of the section and its subtree |
| GET | `/api/docs/:slug/annotations?version=&status=` | `{annotations: []}` — collection exists, writes land in the annotate step |
| GET | `/api/docs/:slug/events` | `{events: []}` — rollback events land in the version-workflow step |
| GET | `/api/docs/:slug/ready` | `{ready, readyAt, headVersionId, annotationCount}` — `Cache-Control: no-store` + `ETag`; send `If-None-Match` for a `304` |

Errors are JSON: `{"error": {"code": "version_not_found", "message": "…"}}`
with `404` for unknown doc/version/section/route.

## Layout

```
server/        config.js · markdown.js (render + sections) · store.js (versions, mirrors) · api.js · index.js
src/           main.js · App.svelte · app.css (plain CSS, design tokens)
  lib/         api.js · router.js · format.js · icons.js · state.svelte.js
               DocList.svelte · Reader.svelte · Sidebar.svelte · Topbar.svelte · HistoryList.svelte
               TocList.svelte · StateBlock.svelte · SkeletonList.svelte · SkeletonReader.svelte · BrandMark.svelte
public/fonts/  IBM Plex Sans + IBM Plex Mono (self-hosted, copied to dist/ by Vite)
index.html · vite.config.js
docs/          three sample markdown files
test/          markdown.test.js · store.test.js · api.test.js (node --test)
Dockerfile (multi-stage: Vite build → runtime image) · docker-compose.yml · .github/workflows/ci.yml
```

## Tests

```bash
npm test           # API tests use a temp stand-in for dist/, so no build is needed
npm run build      # the client build; CI runs this before the tests
```

36 tests on the Node test runner: section extraction (nesting, setext, fences,
front matter, duplicates, sources), the version store (import, register,
conflicts, mirrors, re-init warnings, recent versions) and the HTTP API
(shapes, 404 codes, ETag/304, SPA fallback).

## Demo data

`docs/*.md` are written for this repo (a release draft, an annotation spec and
reading-flow notes) and are what `npm start` shows. The live demo above mounts
a copy of those files plus a seeded store: `annotation-model` has `v2`,
`release-0-4-draft` has `v2` and `v3`, all created with `registerVersion()`
(the same function the API will call), so the History sheet and read-only
version view have something real to show.

## Design notes

App style dealt by the `taste` skill: **framed-sheet** (light) — tinted frame
with a white sheet, IBM Plex Sans, IBM Plex Mono for IDs and code only, accent
`#1b6c80` reserved for the current version and links. Lint: 0 FAIL, 9 WARN
(8 × mono, the dealt face for ids/code; 1 × shadow, on the dialog). Inspector:
reader 0 FAIL / 0 WARN; document list 0 FAIL / 1 WARN (`hero-void` — the white
sheet is the library's page surface and three sample documents cannot fill a
900 px viewport; content spans both columns from the top).
