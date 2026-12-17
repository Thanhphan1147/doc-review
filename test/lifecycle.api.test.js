import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-lifecycle-api-'));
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
        dataDir,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const DOC = `# Quarter notes

Intro line one.

## Plan

Keep this paragraph.

Drop this paragraph entirely.
`;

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

test('POST /api/docs adds a document as v1 and answers 201 with its location', async () => {
  const s = await makeServer();
  try {
    const { res, json } = await send(s, 'POST', '/api/docs', {
      filename: 'Roadmap notes.md',
      markdown: '# Roadmap — Q1\n\nFirst paragraph.\n',
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('location'), '/api/docs/roadmap-notes');
    assert.equal(json.doc.slug, 'roadmap-notes');
    assert.equal(json.doc.title, 'Roadmap — Q1');
    assert.equal(json.doc.headVersionId, 'v1');
    assert.equal(json.doc.versions.length, 1);
    assert.equal(json.doc.versions[0].annotationCount, 0);

    const list = await send(s, 'GET', '/api/docs');
    assert.deepEqual(list.json.docs.map((d) => d.slug), ['roadmap-notes']);
    assert.equal(list.json.docs[0].versionCount, 1);
    const content = await send(s, 'GET', '/api/docs/roadmap-notes/content');
    assert.equal(content.json.markdown, '# Roadmap — Q1\n\nFirst paragraph.\n');
    assert.ok(fs.existsSync(path.join(s.docsDir, 'roadmap-notes.md')));
  } finally {
    await s.close();
  }
});

test('POST /api/docs refuses a bad name, an existing slug, an empty file and an oversized one', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    let r = await send(s, 'POST', '/api/docs', { filename: 'notes.txt', markdown: '# X\n' });
    assert.equal(r.res.status, 400);
    assert.equal(r.json.error.code, 'invalid_document');

    r = await send(s, 'POST', '/api/docs', { markdown: '# X\n' });
    assert.equal(r.res.status, 400);
    assert.equal(r.json.error.code, 'invalid_document');

    r = await send(s, 'POST', '/api/docs', { filename: 'quarter notes.md', markdown: '# X\n' });
    assert.equal(r.res.status, 409);
    assert.equal(r.json.error.code, 'document_exists');

    r = await send(s, 'POST', '/api/docs', { filename: 'new.md', markdown: '   \n' });
    assert.equal(r.res.status, 400);
    assert.equal(r.json.error.code, 'invalid_markdown');

    r = await send(s, 'POST', '/api/docs', { filename: 'new.md', markdown: 'x'.repeat(512_001) });
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_create');

    assert.equal((await send(s, 'GET', '/api/docs')).json.docs.length, 1);
  } finally {
    await s.close();
  }
});

test('DELETE /api/docs/:slug removes the document and its store; unknown slugs are 404', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC, 'other.md': '# Other\n\nbody\n' });
  try {
    const { res, json } = await send(s, 'DELETE', '/api/docs/quarter-notes');
    assert.equal(res.status, 200);
    assert.deepEqual(json, { slug: 'quarter-notes', deleted: true });
    assert.equal(fs.existsSync(path.join(s.docsDir, 'quarter-notes.md')), false);
    assert.equal(fs.existsSync(path.join(s.dataDir, 'quarter-notes')), false);
    assert.deepEqual((await send(s, 'GET', '/api/docs')).json.docs.map((d) => d.slug), ['other']);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes')).res.status, 404);

    const again = await send(s, 'DELETE', '/api/docs/quarter-notes');
    assert.equal(again.res.status, 404);
    assert.equal(again.json.error.code, 'doc_not_found');
  } finally {
    await s.close();
  }
});

test('DELETE /api/docs/:slug/versions/:versionId removes an old revision with its notes and refuses the head', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    await send(s, 'POST', '/api/docs/quarter-notes/annotations', {
      versionId: 'v1',
      kind: 'range',
      start: 0,
      end: 5,
      quote: 'Quart',
      comment: 'Tighten this.',
    });
    const v2 = await send(s, 'POST', '/api/docs/quarter-notes/versions', {
      baseId: 'v1',
      markdown: DOC.replace('Drop this paragraph entirely.', 'One paragraph.'),
      note: 'Agent rewrite',
    });
    assert.equal(v2.res.status, 201);

    let r = await send(s, 'DELETE', '/api/docs/quarter-notes/versions/v2');
    assert.equal(r.res.status, 422);
    assert.equal(r.json.error.code, 'cannot_delete_head');

    r = await send(s, 'DELETE', '/api/docs/quarter-notes/versions/v9');
    assert.equal(r.res.status, 404);
    assert.equal(r.json.error.code, 'version_not_found');

    r = await send(s, 'DELETE', '/api/docs/quarter-notes/versions/v1');
    assert.equal(r.res.status, 200);
    assert.equal(r.json.versionId, 'v1');
    assert.equal(r.json.notesRemoved, 1);
    assert.deepEqual(r.json.doc.versions.map((v) => v.id), ['v2']);
    assert.equal(r.json.doc.headVersionId, 'v2');
    assert.equal(fs.existsSync(path.join(s.dataDir, 'quarter-notes', 'versions', 'v1.md')), false);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes/annotations')).json.annotations.length, 0);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes/content')).json.versionId, 'v2');
  } finally {
    await s.close();
  }
});

test('GET /api/docs?ready=1 lists only the documents waiting for review', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC, 'other.md': '# Other\n\nbody\n' });
  try {
    await send(s, 'POST', '/api/docs/quarter-notes/ready', { versionId: 'v1' });
    const ready = await send(s, 'GET', '/api/docs?ready=1');
    assert.equal(ready.res.status, 200);
    assert.deepEqual(ready.json.docs.map((d) => d.slug), ['quarter-notes']);
    assert.equal(ready.json.docs[0].ready, true);
    assert.equal((await send(s, 'GET', '/api/docs')).json.docs.length, 2);
    assert.equal((await send(s, 'GET', '/api/docs?ready=true')).json.docs.length, 1);
    assert.equal((await send(s, 'GET', '/api/docs?ready=0')).json.docs.length, 2);
  } finally {
    await s.close();
  }
});
