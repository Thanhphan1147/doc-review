import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { textLayout } from '../server/deletion.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-edits-api-'));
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
      resolve({ base: `http://127.0.0.1:${server.address().port}`, store, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const DOC = `# Quarter notes

Intro line one.

## Plan

Keep this paragraph.

Drop this paragraph entirely.
`;

function spanOf(md, needle, occurrence = 0) {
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
  let k = -1;
  let from = 0;
  for (let n = 0; n <= occurrence; n++) {
    k = compact.indexOf(flat, from);
    if (k === -1) throw new Error(`"${needle}" not in rendered text`);
    from = k + 1;
  }
  return { start: base + pos[k], end: base + pos[k + flat.length - 1] + 1 };
}

async function send(s, method, url, body) {
  const res = await fetch(`${s.base}${url}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* no body */
  }
  return { res, json };
}

test('POST /edit-preview returns a stacked draft without storing a version', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const md0 = DOC;
    const up = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', {
      markdown: md0,
      kind: 'update',
      ...spanOf(md0, 'Intro line one.'),
      text: 'Opening line, rewritten.',
    });
    assert.equal(up.res.status, 200);
    assert.equal(up.json.kind, 'update');
    assert.equal(up.json.markdown, md0.replace('Intro line one.', 'Opening line, rewritten.'));
    assert.match(up.json.html, /Opening line, rewritten\./);
    assert.ok(Array.isArray(up.json.sections));
    assert.equal(up.json.note, 'Updated: “Intro line one.” → “Opening line, rewritten.”');

    const del = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', {
      markdown: up.json.markdown,
      kind: 'delete',
      ...spanOf(up.json.markdown, 'Drop this paragraph entirely.'),
    });
    assert.equal(del.res.status, 200);
    assert.doesNotMatch(del.json.html, /Drop this paragraph entirely\./);
    assert.equal(del.json.note, 'Deleted: “Drop this paragraph entirely.”');

    // The store never moved.
    const doc = await send(s, 'GET', '/api/docs/quarter-notes');
    assert.deepEqual(doc.json.versions.map((v) => v.id), ['v1']);
    assert.equal(doc.json.headVersionId, 'v1');
    const content = await send(s, 'GET', '/api/docs/quarter-notes/content');
    assert.equal(content.json.markdown, DOC);
  } finally {
    await s.close();
  }
});

test('POST /edit-preview validates the draft, the kind, the offsets and the replacement', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const bad = async (body, status, code) => {
      const r = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', body);
      assert.equal(r.res.status, status, JSON.stringify(body).slice(0, 80));
      assert.equal(r.json.error.code, code);
    };
    await bad({}, 400, 'invalid_edit');
    await bad({ markdown: DOC, kind: 'replace', start: 0, end: 5 }, 400, 'invalid_edit');
    await bad({ markdown: DOC, kind: 'delete', start: 9, end: 4 }, 400, 'invalid_edit');
    await bad({ markdown: DOC, kind: 'update', ...spanOf(DOC, 'Intro') }, 400, 'invalid_update');
    await bad({ markdown: DOC, kind: 'update', ...spanOf(DOC, 'Intro line one.'), text: '   ' }, 422, 'cannot_update');
    await bad({ markdown: DOC, kind: 'update', start: 0, end: 9, text: 'Other' }, 422, 'cannot_update');
    await bad({ markdown: DOC, kind: 'delete', start: 0, end: 9 }, 422, 'cannot_delete');
    const missing = await send(s, 'POST', '/api/docs/nope/edit-preview', { markdown: DOC, kind: 'delete', ...spanOf(DOC, 'Intro') });
    assert.equal(missing.res.status, 404);
    assert.equal(missing.json.error.code, 'doc_not_found');
  } finally {
    await s.close();
  }
});

test('POST /commits squashes a staged session into one version and answers 201 with its location', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const r1 = await send(s, 'POST', '/api/docs/quarter-notes/ready', { versionId: 'v1' });
    assert.equal(r1.json.ready, true);

    const up = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', {
      markdown: DOC,
      kind: 'update',
      ...spanOf(DOC, 'Intro line one.'),
      text: 'Opening line, rewritten.',
    });
    const del = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', {
      markdown: up.json.markdown,
      kind: 'delete',
      ...spanOf(up.json.markdown, 'Drop this paragraph entirely.'),
    });
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes')).json.versions.length, 1);

    const note = `Edited (2): ${up.json.note}; ${del.json.note}`;
    const res = await send(s, 'POST', '/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: del.json.markdown, note });
    assert.equal(res.res.status, 201);
    assert.equal(res.res.headers.get('location'), '/api/docs/quarter-notes/content?version=v2');
    assert.equal(res.json.version.id, 'v2');
    assert.equal(res.json.version.baseId, 'v1');
    assert.equal(res.json.version.note, note);
    assert.deepEqual(res.json.pruned, []);
    assert.equal(res.json.notesRemoved, 0);
    assert.deepEqual(res.json.doc.versions.map((v) => v.id), ['v1', 'v2']);
    assert.equal(res.json.doc.headVersionId, 'v2');

    const content = await send(s, 'GET', '/api/docs/quarter-notes/content');
    assert.equal(content.json.versionId, 'v2');
    assert.equal(content.json.markdown, del.json.markdown);
    assert.match(content.json.html, /Opening line, rewritten\./);
    assert.doesNotMatch(content.json.html, /Drop this paragraph entirely\./);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes/ready')).json.ready, false);

    // A stale base is refused with 409 and nothing changes.
    const stale = await send(s, 'POST', '/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: del.json.markdown, note: 'again' });
    assert.equal(stale.res.status, 409);
    assert.equal(stale.json.error.code, 'version_conflict');
    assert.deepEqual((await send(s, 'GET', '/api/docs/quarter-notes')).json.versions.map((v) => v.id), ['v1', 'v2']);
  } finally {
    await s.close();
  }
});

test('POST /commits refuses an identical copy, bad bodies and unknown documents', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const bad = async (path, body, status, code) => {
      const r = await send(s, 'POST', path, body);
      assert.equal(r.res.status, status, JSON.stringify(body).slice(0, 80));
      assert.equal(r.json.error.code, code);
    };
    await bad('/api/docs/quarter-notes/commits', {}, 400, 'invalid_version');
    await bad('/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: '  \n' }, 400, 'invalid_markdown');
    await bad('/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: DOC }, 422, 'cannot_commit');
    await bad('/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: `${DOC}more`, note: 5 }, 400, 'invalid_note');
    await bad('/api/docs/nope/commits', { baseId: 'v1', markdown: `${DOC}more` }, 404, 'doc_not_found');
    assert.deepEqual((await send(s, 'GET', '/api/docs/quarter-notes')).json.versions.map((v) => v.id), ['v1']);
  } finally {
    await s.close();
  }
});

test('POST /edit-preview kind markdown renders a replacement source without storing it', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const next = `# Quarter notes, revised

New intro.

## Fresh section

| A | B |
| --- | --- |
| 1 | 2 |
`;
    const pv = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', { markdown: next, kind: 'markdown' });
    assert.equal(pv.res.status, 200);
    assert.equal(pv.json.kind, 'markdown');
    assert.equal(pv.json.markdown, next);
    assert.equal(pv.json.note, 'Edited the markdown source');
    assert.match(pv.json.html, /<table/);
    assert.ok(pv.json.sections.length >= 1);
    const doc = await send(s, 'GET', '/api/docs/quarter-notes');
    assert.deepEqual(doc.json.versions.map((v) => v.id), ['v1']);

    const empty = await send(s, 'POST', '/api/docs/quarter-notes/edit-preview', { markdown: '   ', kind: 'markdown' });
    assert.equal(empty.res.status, 422);
    assert.equal(empty.json.error.code, 'cannot_update');

    // The rendered draft commits as one version with the raw note.
    const res = await send(s, 'POST', '/api/docs/quarter-notes/commits', { baseId: 'v1', markdown: next, note: pv.json.note });
    assert.equal(res.res.status, 201);
    assert.equal(res.json.version.id, 'v2');
    assert.equal(res.json.version.note, 'Edited the markdown source');
    const content = await send(s, 'GET', '/api/docs/quarter-notes/content');
    assert.equal(content.json.title, 'Quarter notes, revised');
    assert.equal(content.json.markdown, next);
    assert.match(content.json.html, /<table/);
  } finally {
    await s.close();
  }
});
