import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError } from '../server/store.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-lifecycle-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(docsDir, { recursive: true });
  for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(docsDir, name), body);
  return { docsDir, dataDir };
}

const DOC = `# Quarter notes

Intro line one.

## Plan

Keep this paragraph.

Drop this paragraph entirely.
`;

function storeFor(docs = { 'quarter-notes.md': DOC }) {
  const { docsDir, dataDir } = fixture(docs);
  const store = createStore({ docsDir, dataDir });
  store.init();
  return { store, docsDir, dataDir, slug: 'quarter-notes' };
}

const rejected = (status, code) => (e) => e instanceof HttpError && e.status === status && e.code === code;

test('createDocument adds a v1 document with its mirror and a title from the H1', () => {
  const { store, docsDir } = storeFor({});
  const { doc } = store.createDocument({
    filename: 'Roadmap notes.md',
    markdown: '# Roadmap — Q1\n\nFirst paragraph.\n',
  });
  assert.equal(doc.slug, 'roadmap-notes');
  assert.equal(doc.title, 'Roadmap — Q1');
  assert.equal(doc.headVersionId, 'v1');
  assert.equal(doc.versions.length, 1);
  assert.equal(doc.versions[0].id, 'v1');
  assert.equal(doc.versions[0].baseId, null);
  assert.equal(doc.versions[0].isHead, true);
  assert.ok(fs.existsSync(path.join(docsDir, 'roadmap-notes.md')));
  assert.equal(store.getContent('roadmap-notes').markdown, '# Roadmap — Q1\n\nFirst paragraph.\n');
  assert.deepEqual(store.listDocs().map((d) => d.slug), ['roadmap-notes']);

  // The slug comes from the file name, so another file name that slugifies the
  // same is refused rather than overwriting the first document.
  assert.throws(
    () => store.createDocument({ filename: 'Roadmap_notes.md', markdown: '# X\n\nbody\n' }),
    rejected(409, 'document_exists'),
  );

  // Without a heading the title falls back to the humanised slug.
  const plain = store.createDocument({ filename: 'loose-notes.md', markdown: 'Just text, no heading.\n' }).doc;
  assert.equal(plain.title, 'Loose notes');
});

test('createDocument validates the file name and the markdown', () => {
  const { store } = storeFor({});
  assert.throws(() => store.createDocument({ markdown: '# X\n' }), rejected(400, 'invalid_document'));
  assert.throws(() => store.createDocument({ filename: 'notes.txt', markdown: '# X\n' }), rejected(400, 'invalid_document'));
  assert.throws(() => store.createDocument({ filename: '???.md', markdown: '# X\n' }), rejected(400, 'invalid_document'));
  assert.throws(() => store.createDocument({ filename: 'ok.md', markdown: '   \n' }), rejected(400, 'invalid_markdown'));
  assert.throws(
    () => store.createDocument({ filename: 'ok.md', markdown: 'x'.repeat(512_001) }),
    rejected(422, 'cannot_create'),
  );
  assert.deepEqual(store.listDocs(), []);
});

test('deleteDocument removes the mirror and the store directory, leaving other documents alone', () => {
  const { store, docsDir, dataDir } = storeFor({ 'quarter-notes.md': DOC, 'other.md': '# Other\n\nbody\n' });
  assert.ok(fs.existsSync(path.join(docsDir, 'quarter-notes.md')));
  assert.ok(fs.existsSync(path.join(dataDir, 'quarter-notes')));
  assert.deepEqual(store.deleteDocument('quarter-notes'), { slug: 'quarter-notes', deleted: true });
  assert.equal(fs.existsSync(path.join(docsDir, 'quarter-notes.md')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'quarter-notes')), false);
  assert.deepEqual(store.listDocs().map((d) => d.slug), ['other']);
  assert.throws(() => store.getDoc('quarter-notes'), rejected(404, 'doc_not_found'));
  assert.throws(() => store.deleteDocument('quarter-notes'), rejected(404, 'doc_not_found'));
});

test('deleteVersion removes an old revision with its notes; the head cannot be deleted', () => {
  const { store, dataDir, slug } = storeFor();
  store.createAnnotation(slug, { versionId: 'v1', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'Tighten this.' });
  store.registerVersion(slug, { baseId: 'v1', markdown: DOC.replace('Drop this paragraph entirely.', 'One.') });
  store.createAnnotation(slug, { versionId: 'v2', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'Still too long.' });

  const res = store.deleteVersion(slug, 'v1');
  assert.equal(res.versionId, 'v1');
  assert.equal(res.notesRemoved, 1);
  assert.deepEqual(res.doc.versions.map((v) => v.id), ['v2']);
  assert.equal(fs.existsSync(path.join(dataDir, slug, 'versions', 'v1.md')), false);
  assert.ok(fs.existsSync(path.join(dataDir, slug, 'versions', 'v2.md')));
  assert.deepEqual(
    store.getAnnotations(slug).annotations.map((a) => [a.id, a.versionId]),
    [['a2', 'v2']],
  );

  assert.throws(() => store.deleteVersion(slug, 'v2'), rejected(422, 'cannot_delete_head'));
  assert.throws(() => store.deleteVersion(slug, 'v9'), rejected(404, 'version_not_found'));
  assert.throws(() => store.deleteVersion(slug, ''), rejected(400, 'invalid_version'));
  assert.equal(store.getContent(slug).versionId, 'v2');
});

test('version numbers are never reused after old revisions are deleted', () => {
  const { store, slug } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: 'Second body\n' });
  store.registerVersion(slug, { baseId: 'v2', markdown: 'Third body\n' });
  store.deleteVersion(slug, 'v1');
  store.deleteVersion(slug, 'v2');
  const res = store.registerVersion(slug, { baseId: 'v3', markdown: 'Fourth body\n' });
  assert.equal(res.version.id, 'v4');
  assert.deepEqual(store.getDoc(slug).versions.map((v) => v.id), ['v3', 'v4']);
});

test('deleting the rejected revision after a rollback still numbers the next version forward', () => {
  const { store, slug } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: 'Second body\n' });
  store.registerVersion(slug, { baseId: 'v2', markdown: 'Third body\n' });
  store.rollback(slug, { versionId: 'v3', toVersionId: 'v1', reason: 'Both edits lost the plan.' });
  // The head is v1 again; v3 is the rejected revision and can be removed.
  assert.equal(store.deleteVersion(slug, 'v3').versionId, 'v3');
  const res = store.registerVersion(slug, { baseId: 'v1', markdown: 'Fourth body\n' });
  assert.equal(res.version.id, 'v4');
  // The rollback event stays as the record even though v3's snapshot is gone.
  assert.equal(store.getEvents(slug).events.length, 1);
  assert.equal(store.getRejections(slug).rejections[0].rejectedVersionId, 'v3');
});

test('listDocs({ready: true}) returns only the documents waiting for review', () => {
  const { store } = storeFor({ 'quarter-notes.md': DOC, 'other.md': '# Other\n\nbody\n' });
  store.markReady('quarter-notes', { versionId: 'v1' });
  assert.deepEqual(store.listDocs({ ready: true }).map((d) => d.slug), ['quarter-notes']);
  assert.equal(store.listDocs().length, 2);
  assert.equal(store.listDocs({}).length, 2);
  assert.equal(store.listDocs({ ready: false }).length, 2);
});
