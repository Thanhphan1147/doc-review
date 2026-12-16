import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-api-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  // A stand-in for the Vite build output, so API tests don't depend on `npm run build`.
  const publicDir = path.join(root, 'dist');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><html><body><div id="app"></div></body></html>');
  fs.writeFileSync(path.join(publicDir, 'app.css'), 'body { margin: 0; }\n');
  for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(docsDir, name), body);
  const { app, store } = createApp({ docsDir, dataDir, publicDir });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base,
        store,
        docsDir,
        dataDir,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const DOC = `# Caching notes

Intro.

## Keys

Keys carry the version.

### Invalidation

Bump on rollback.

## Limits

At most 50.
`;

test('health and docs list', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const health = await fetch(`${s.base}/api/health`).then((r) => r.json());
    assert.deepEqual(health, { ok: true, docs: 1 });

    const list = await fetch(`${s.base}/api/docs`).then((r) => r.json());
    assert.equal(list.docs.length, 1);
    assert.equal(list.docs[0].slug, 'caching-notes');
    assert.equal(list.docs[0].title, 'Caching notes');
    assert.equal(list.docs[0].sectionCount, 3);
    assert.equal(list.docs[0].headVersionId, 'v1');
    assert.equal(list.recent.length, 1);
    assert.equal(list.recent[0].versionId, 'v1');
    assert.equal(list.recent[0].isHead, true);
  } finally {
    await s.close();
  }
});

test('doc metadata, content, sections and section source', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const doc = await fetch(`${s.base}/api/docs/caching-notes`).then((r) => r.json());
    assert.equal(doc.headVersionId, 'v1');
    assert.equal(doc.versions.length, 1);
    assert.equal(doc.ready, false);

    const content = await fetch(`${s.base}/api/docs/caching-notes/content`).then((r) => r.json());
    assert.equal(content.versionId, 'v1');
    assert.equal(content.isHead, true);
    assert.equal(content.title, 'Caching notes');
    assert.equal(content.titleSection.id, 'caching-notes');
    assert.match(content.html, /data-line="/);
    assert.equal(content.sections.length, 1);
    assert.equal(content.versions[0].id, 'v1');

    const sections = await fetch(`${s.base}/api/docs/caching-notes/sections`).then((r) => r.json());
    assert.equal(sections.sections[0].children.length, 2);

    const one = await fetch(`${s.base}/api/docs/caching-notes/sections/invalidation`).then((r) => r.json());
    assert.equal(one.section.level, 3);
    assert.match(one.source, /^### Invalidation\n\nBump on rollback\./);

    const versions = await fetch(`${s.base}/api/docs/caching-notes/versions`).then((r) => r.json());
    assert.deepEqual(versions.versions.map((v) => v.id), ['v1']);
  } finally {
    await s.close();
  }
});

test('empty annotation and event collections are exposed', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const annotations = await fetch(`${s.base}/api/docs/caching-notes/annotations`).then((r) => r.json());
    assert.deepEqual(annotations, { annotations: [] });
    const events = await fetch(`${s.base}/api/docs/caching-notes/events`).then((r) => r.json());
    assert.deepEqual(events, { events: [] });
  } finally {
    await s.close();
  }
});

test('ready endpoint answers with an ETag and honours If-None-Match', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const first = await fetch(`${s.base}/api/docs/caching-notes/ready`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const body = await first.json();
    assert.deepEqual(body, { ready: false, readyAt: null, headVersionId: 'v1', annotationCount: 0 });

    const second = await fetch(`${s.base}/api/docs/caching-notes/ready`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(second.status, 304);
    assert.equal((await second.text()).length, 0);

    // A change in state changes the ETag.
    s.store.registerVersion('caching-notes', { baseId: 'v1', markdown: DOC.replace('50', '60') });
    const third = await fetch(`${s.base}/api/docs/caching-notes/ready`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(third.status, 200);
    assert.equal(third.headers.get('etag') === etag, false);
    assert.equal((await third.json()).headVersionId, 'v2');
  } finally {
    await s.close();
  }
});

test('errors are JSON with a code: unknown doc, version, section and route', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const cases = [
      ['/api/docs/nope', 404, 'doc_not_found'],
      ['/api/docs/caching-notes/content?version=v9', 404, 'version_not_found'],
      ['/api/docs/caching-notes/sections/nope', 404, 'section_not_found'],
      ['/api/docs/caching-notes/unknown', 404, 'not_found'],
      ['/api/docs/nope/ready', 404, 'doc_not_found'],
    ];
    for (const [url, status, code] of cases) {
      const res = await fetch(`${s.base}${url}`);
      assert.equal(res.status, status, url);
      const body = await res.json();
      assert.equal(body.error.code, code, url);
      assert.equal(typeof body.error.message, 'string');
    }
  } finally {
    await s.close();
  }
});

test('older versions are served by ?version= and marked as not head', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    s.store.registerVersion('caching-notes', { baseId: 'v1', markdown: DOC.replace('50', '60'), note: 'Raise limit' });
    const old = await fetch(`${s.base}/api/docs/caching-notes/content?version=v1`).then((r) => r.json());
    assert.equal(old.versionId, 'v1');
    assert.equal(old.isHead, false);
    assert.equal(old.headVersionId, 'v2');
    assert.match(old.markdown, /At most 50\./);
    assert.deepEqual(old.versions.map((v) => [v.id, v.isHead, v.note]), [
      ['v1', false, null],
      ['v2', true, 'Raise limit'],
    ]);

    const head = await fetch(`${s.base}/api/docs/caching-notes/content`).then((r) => r.json());
    assert.equal(head.versionId, 'v2');
    assert.match(head.markdown, /At most 60\./);
  } finally {
    await s.close();
  }
});

test('client routes serve the single page, assets are served, unknown api paths stay JSON', async () => {
  const s = await makeServer({ 'caching-notes.md': DOC });
  try {
    const page = await fetch(`${s.base}/doc/caching-notes`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.match(html, /<div id="app"><\/div>/);

    const css = await fetch(`${s.base}/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);

    const apiMiss = await fetch(`${s.base}/api/nope`);
    assert.equal(apiMiss.status, 404);
    assert.match(apiMiss.headers.get('content-type'), /application\/json/);
  } finally {
    await s.close();
  }
});
