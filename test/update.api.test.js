import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { textLayout } from '../server/deletion.js';
import { MAX_UPDATE_TEXT } from '../server/update.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-update-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  const publicDir = path.join(root, 'dist');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><html><body><div id="app"></div></body></html>');
  for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(docsDir, name), body);
  const { app, store } = createApp({ docsDir, dataDir, publicDir });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        store,
        docsDir,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/** Offsets of a visible phrase in the reader's offset space for `md`. */
function spanOf(md, needle) {
  const { article, base } = textLayout(md);
  const pos = [];
  let compact = '';
  for (let i = 0; i < article.length; i++) {
    if (article[i] !== '\n') {
      pos.push(i);
      compact += article[i];
    }
  }
  const flat = needle.replace(/\n/g, '');
  const k = compact.indexOf(flat);
  if (k === -1) throw new Error(`"${needle}" not in rendered text`);
  return { start: base + pos[k], end: base + pos[k + flat.length - 1] + 1 };
}

const DOC = `# Quarter notes

Intro line one.

The team agreed to ship the **old plan** this week.

- First item stays
- Second item goes
- Third item stays

## Plan

Keep this paragraph.

Drop this paragraph entirely.
`;

async function postUpdate(s, body, slug = 'quarter-notes') {
  const res = await fetch(`${s.base}/api/docs/${slug}/updates`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { res, json: await res.json() };
}

test('an update replaces the selected text and registers the next version as head', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const span = spanOf(DOC, 'the old plan');
    const { res, json } = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'the new plan' });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('location'), '/api/docs/quarter-notes/content?version=v2');
    assert.equal(json.version.id, 'v2');
    assert.equal(json.version.baseId, 'v1');
    assert.equal(json.version.note, 'Updated: “the old plan” → “the new plan”');
    assert.deepEqual(json.update, {
      fromVersionId: 'v1',
      toVersionId: 'v2',
      start: span.start,
      end: span.end,
      quote: 'the old plan',
      text: 'the new plan',
    });
    assert.equal(json.doc.headVersionId, 'v2');
    assert.deepEqual(json.doc.versions.map((v) => v.id), ['v1', 'v2']);

    const head = await fetch(`${s.base}/api/docs/quarter-notes/content`).then((r) => r.json());
    assert.equal(head.versionId, 'v2');
    assert.equal(head.isHead, true);
    assert.match(head.html, /The team agreed to ship the new plan this week\./);
    assert.doesNotMatch(head.html, /old plan/);

    // v1 stays intact, and the docs-dir mirror now holds the new head.
    const old = await fetch(`${s.base}/api/docs/quarter-notes/content?version=v1`).then((r) => r.json());
    assert.match(old.html, /old plan/);
    const onDisk = fs.readFileSync(path.join(s.docsDir, 'quarter-notes.md'), 'utf8');
    assert.match(onDisk, /The team agreed to ship the new plan this week\./);
    assert.doesNotMatch(onDisk, /old plan|\*\*/);
  } finally {
    await s.close();
  }
});

test('a heading rename and a stale version id after an update', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const span = spanOf(DOC, 'Plan');
    let r = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'Approach' });
    assert.equal(r.res.status, 201);
    assert.equal(r.json.version.id, 'v2');
    let md = (await fetch(`${s.base}/api/docs/quarter-notes/content`).then((x) => x.json())).markdown;
    assert.match(md, /## Approach\n\nKeep this paragraph\./);
    assert.doesNotMatch(md, /## Plan/);

    r = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'Again' });
    assert.equal(r.res.status, 409);
    assert.equal(r.json.error.code, 'version_conflict');

    const next = spanOf(md, 'Third item stays');
    r = await postUpdate(s, { versionId: 'v2', start: next.start, end: next.end, text: 'Third item stays, edited' });
    assert.equal(r.res.status, 201);
    assert.equal(r.json.version.id, 'v3');
  } finally {
    await s.close();
  }
});

test('update errors carry codes: invalid input, stale version, title, formatted edge, empty, unchanged, unknown doc', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC, 'plain.md': 'Only text.\n' });
  try {
    let r = await postUpdate(s, { versionId: 'v1', start: 10, end: 10, text: 'x' });
    assert.equal(r.res.status, 400);
    assert.equal(r.json.error.code, 'invalid_update');
    r = await postUpdate(s, { versionId: 'v1', start: 'a', end: 12, text: 'x' });
    assert.equal(r.res.status, 400);
    r = await postUpdate(s, { versionId: 'v1', start: 10, end: 12 });
    assert.equal(r.res.status, 400);
    assert.equal(r.json.error.code, 'invalid_update');
    r = await postUpdate(s, { versionId: 'v1', start: 10, end: 12, text: 42 });
    assert.equal(r.res.status, 400);

    r = await postUpdate(s, { versionId: 'v9', start: 10, end: 12, text: 'x' });
    assert.equal(r.res.status, 409);
    assert.equal(r.json.error.code, 'version_conflict');

    r = await postUpdate(s, { versionId: 'v1', start: 0, end: 7, text: 'X' });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_update');
    assert.match(r.json.error.message, /title/);

    const edge = spanOf(DOC, 'ld plan this');
    r = await postUpdate(s, { versionId: 'v1', start: edge.start, end: edge.end, text: 'new' });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_update');
    assert.match(r.json.error.message, /formatted text/);

    const span = spanOf(DOC, 'Intro line one.');
    r = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: '   ' });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_update');
    assert.match(r.json.error.message, /empty/);

    r = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'x'.repeat(MAX_UPDATE_TEXT + 1) });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_update');
    assert.match(r.json.error.message, /too long/);

    r = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'Intro line one.' });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_update');
    assert.match(r.json.error.message, /did not change/);

    r = await postUpdate(s, { versionId: 'v1', start: 0, end: 5, text: 'Changed.' }, 'plain');
    assert.equal(r.res.status, 201);
    r = await postUpdate(s, { versionId: 'v1', start: 0, end: 5, text: 'Again.' }, 'plain');
    assert.equal(r.res.status, 409);

    r = await postUpdate(s, { versionId: 'v1', start: 0, end: 20, text: 'x' }, 'nope');
    assert.equal(r.res.status, 404);
    assert.equal(r.json.error.code, 'doc_not_found');
  } finally {
    await s.close();
  }
});

test('notes on the previous version stay with it and lock after an update', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const span = spanOf(DOC, 'Intro line one.');
    const note = await fetch(`${s.base}/api/docs/quarter-notes/annotations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: 'v1', kind: 'range', start: span.start, end: span.end, quote: 'Intro line one.', comment: 'Tighten this' }),
    }).then((r) => r.json());
    assert.ok(note.annotation.id);

    const { res } = await postUpdate(s, { versionId: 'v1', start: span.start, end: span.end, text: 'Intro line, tightened.' });
    assert.equal(res.status, 201);

    const v1 = await fetch(`${s.base}/api/docs/quarter-notes/annotations?version=v1`).then((r) => r.json());
    assert.equal(v1.annotations.length, 1);
    assert.equal(v1.annotations[0].versionId, 'v1');
    const head = await fetch(`${s.base}/api/docs/quarter-notes/annotations?version=head`).then((r) => r.json());
    assert.deepEqual(head.annotations, []);

    const patch = await fetch(`${s.base}/api/docs/quarter-notes/annotations/${note.annotation.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: 'changed' }),
    });
    assert.equal(patch.status, 409);
    assert.equal((await patch.json()).error.code, 'annotation_locked');
  } finally {
    await s.close();
  }
});
