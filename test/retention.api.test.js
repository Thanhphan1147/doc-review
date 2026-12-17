import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-retention-api-'));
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
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const DOC = `# Quarter notes

Intro line one.

## Plan

Keep this paragraph.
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

test('documents keep 10 versions by default and registrations report what was pruned', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    assert.equal((await send(s, 'GET', '/api/docs')).json.docs[0].keepVersions, 10);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes')).json.keepVersions, 10);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes/content')).json.keepVersions, 10);

    let base = 'v1';
    const pruned = [];
    for (let n = 2; n <= 12; n++) {
      const r = await send(s, 'POST', '/api/docs/quarter-notes/versions', {
        baseId: base,
        markdown: `# Quarter notes\n\nBody ${n}.\n`,
        note: `edit ${n}`,
      });
      assert.equal(r.res.status, 201);
      assert.equal(r.json.version.id, `v${n}`);
      pruned.push(...r.json.pruned);
      base = r.json.version.id;
    }
    assert.deepEqual(pruned, ['v1', 'v2']);

    const doc = (await send(s, 'GET', '/api/docs/quarter-notes')).json;
    assert.deepEqual(doc.versions.map((v) => v.id), ['v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12']);
    assert.equal(doc.headVersionId, 'v12');
    assert.equal((await send(s, 'GET', '/api/docs')).json.docs[0].versionCount, 10);
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes/content')).json.keepVersions, 10);
  } finally {
    await s.close();
  }
});

test('PATCH /api/docs/:slug sets a per-document limit and prunes at once', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    let base = 'v1';
    for (let n = 2; n <= 5; n++) {
      const r = await send(s, 'POST', '/api/docs/quarter-notes/versions', {
        baseId: base,
        markdown: `# Quarter notes\n\nBody ${n}.\n`,
        note: `edit ${n}`,
      });
      base = r.json.version.id;
    }
    const note = await send(s, 'POST', '/api/docs/quarter-notes/annotations', {
      versionId: 'v5',
      kind: 'range',
      start: 0,
      end: 5,
      quote: 'Quart',
      comment: 'Tighten this.',
    });
    assert.equal(note.res.status, 201);
    const six = await send(s, 'POST', '/api/docs/quarter-notes/versions', {
      baseId: 'v5',
      markdown: '# Quarter notes\n\nBody 6.\n',
      note: 'edit 6',
    });
    assert.equal(six.res.status, 201);

    const r = await send(s, 'PATCH', '/api/docs/quarter-notes', { keepVersions: 1 });
    assert.equal(r.res.status, 200);
    assert.equal(r.json.doc.keepVersions, 1);
    assert.deepEqual(r.json.pruned, ['v1', 'v2', 'v3', 'v4', 'v5']);
    assert.equal(r.json.notesRemoved, 1);
    assert.deepEqual(r.json.doc.versions.map((v) => v.id), ['v6']);
    assert.deepEqual((await send(s, 'GET', '/api/docs/quarter-notes/annotations')).json.annotations, []);
    assert.equal((await send(s, 'GET', '/api/docs')).json.docs[0].keepVersions, 1);

    // The next registration keeps only the new head.
    const seven = await send(s, 'POST', '/api/docs/quarter-notes/versions', {
      baseId: 'v6',
      markdown: '# Quarter notes\n\nBody 7.\n',
      note: 'edit 7',
    });
    assert.deepEqual(seven.json.pruned, ['v6']);
    assert.deepEqual(seven.json.doc.versions.map((v) => v.id), ['v7']);
  } finally {
    await s.close();
  }
});

test('PATCH /api/docs/:slug refuses bad limits and unknown documents', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    for (const body of [undefined, {}, { keepVersions: 0 }, { keepVersions: -1 }, { keepVersions: 1.5 }, { keepVersions: '5' }, { keepVersions: null }, { keepVersions: 1001 }]) {
      const r = await send(s, 'PATCH', '/api/docs/quarter-notes', body);
      assert.equal(r.res.status, 400, `body ${JSON.stringify(body)}`);
      assert.equal(r.json.error.code, 'invalid_keep_versions');
    }
    const missing = await send(s, 'PATCH', '/api/docs/no-such-doc', { keepVersions: 3 });
    assert.equal(missing.res.status, 404);
    assert.equal(missing.json.error.code, 'doc_not_found');
    assert.equal((await send(s, 'GET', '/api/docs/quarter-notes')).json.keepVersions, 10);
  } finally {
    await s.close();
  }
});
