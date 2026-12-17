import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError, DEFAULT_KEEP_VERSIONS, MAX_KEEP_VERSIONS } from '../server/store.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-retention-'));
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
`;

function storeFor(docs = { 'quarter-notes.md': DOC }) {
  const { docsDir, dataDir } = fixture(docs);
  const store = createStore({ docsDir, dataDir });
  store.init();
  return { store, docsDir, dataDir, slug: 'quarter-notes' };
}

const rejected = (status, code) => (e) => e instanceof HttpError && e.status === status && e.code === code;
const versionFiles = (dataDir, slug) => fs.readdirSync(path.join(dataDir, slug, 'versions')).sort();

test('a document keeps its newest 10 versions by default; old snapshots go and ids are not reused', () => {
  const { store, dataDir, slug } = storeFor();
  assert.equal(DEFAULT_KEEP_VERSIONS, 10);
  assert.equal(store.getDoc(slug).keepVersions, 10);
  assert.equal(store.listDocs()[0].keepVersions, 10);
  assert.equal(store.getContent(slug).keepVersions, 10);

  let base = 'v1';
  for (let n = 2; n <= 13; n++) {
    const res = store.registerVersion(slug, { baseId: base, markdown: `# Quarter notes\n\nBody number ${n}.\n` });
    assert.equal(res.version.id, `v${n}`);
    base = res.version.id;
  }

  const doc = store.getDoc(slug);
  assert.deepEqual(doc.versions.map((v) => v.id), ['v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13']);
  assert.equal(doc.headVersionId, 'v13');
  assert.equal(store.listDocs()[0].versionCount, 10);
  assert.deepEqual(
    versionFiles(dataDir, slug),
    ['v4.md', 'v5.md', 'v6.md', 'v7.md', 'v8.md', 'v9.md', 'v10.md', 'v11.md', 'v12.md', 'v13.md'].sort(),
  );
  assert.equal(fs.existsSync(path.join(dataDir, slug, 'versions', 'v1.md')), false);
  assert.throws(() => store.getContent(slug, 'v3'), rejected(404, 'version_not_found'));

  // The agent path prunes the same way and reports what went.
  const res = store.registerAgentVersion(slug, { baseId: 'v13', markdown: '# Quarter notes\n\nAgent body.\n', note: 'Agent revision' });
  assert.equal(res.version.id, 'v14');
  assert.deepEqual(res.pruned, ['v4']);
  assert.deepEqual(res.doc.versions.map((v) => v.id), ['v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13', 'v14']);
});

test('pruning removes the notes written on the pruned versions and leaves the rest', () => {
  const { store, slug } = storeFor();
  store.setKeepVersions(slug, { keepVersions: 3 });
  store.createAnnotation(slug, { versionId: 'v1', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'On v1.' });
  store.registerVersion(slug, { baseId: 'v1', markdown: '# Quarter notes\n\nBody 2.\n' });
  store.createAnnotation(slug, { versionId: 'v2', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'On v2.' });
  store.registerVersion(slug, { baseId: 'v2', markdown: '# Quarter notes\n\nBody 3.\n' });
  store.createAnnotation(slug, { versionId: 'v3', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'On v3.' });
  assert.deepEqual(store.getAnnotations(slug).annotations.map((a) => a.versionId), ['v1', 'v2', 'v3']);

  // v4 pushes the count to 4: the oldest (v1) goes, with its note.
  const r4 = store.registerVersion(slug, { baseId: 'v3', markdown: '# Quarter notes\n\nBody 4.\n' });
  assert.deepEqual(r4.pruned, ['v1']);
  assert.equal(r4.notesRemoved, 1);
  assert.deepEqual(store.getAnnotations(slug).annotations.map((a) => a.versionId), ['v2', 'v3']);

  store.createAnnotation(slug, { versionId: 'v4', kind: 'range', start: 0, end: 5, quote: 'Quart', comment: 'On v4.' });
  const r5 = store.registerVersion(slug, { baseId: 'v4', markdown: '# Quarter notes\n\nBody 5.\n' });
  assert.deepEqual(r5.pruned, ['v2']);
  assert.equal(r5.notesRemoved, 1);
  assert.deepEqual(store.getDoc(slug).versions.map((v) => v.id), ['v3', 'v4', 'v5']);
  assert.deepEqual(store.getAnnotations(slug).annotations.map((a) => a.versionId), ['v3', 'v4']);
});

test('setKeepVersions prunes at once, keeps the head even at 1, and rejects bad limits', () => {
  const { store, slug } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: 'Body 2\n' });
  store.registerVersion(slug, { baseId: 'v2', markdown: 'Body 3\n' });
  store.registerVersion(slug, { baseId: 'v3', markdown: 'Body 4\n' });
  assert.deepEqual(store.getDoc(slug).versions.map((v) => v.id), ['v1', 'v2', 'v3', 'v4']);

  const two = store.setKeepVersions(slug, { keepVersions: 2 });
  assert.equal(two.doc.keepVersions, 2);
  assert.deepEqual(two.pruned, ['v1', 'v2']);
  assert.deepEqual(two.doc.versions.map((v) => v.id), ['v3', 'v4']);
  assert.equal(store.getContent(slug).versionId, 'v4');

  const one = store.setKeepVersions(slug, { keepVersions: 1 });
  assert.deepEqual(one.pruned, ['v3']);
  assert.deepEqual(one.doc.versions.map((v) => v.id), ['v4']);
  assert.equal(one.doc.headVersionId, 'v4');
  assert.equal(store.getContent(slug).markdown, 'Body 4\n');

  // With a limit of 1 the next version replaces the previous head, never itself.
  const next = store.registerVersion(slug, { baseId: 'v4', markdown: 'Body 5\n' });
  assert.equal(next.version.id, 'v5');
  assert.deepEqual(next.pruned, ['v4']);
  assert.deepEqual(next.doc.versions.map((v) => v.id), ['v5']);

  for (const bad of [{}, { keepVersions: 0 }, { keepVersions: -1 }, { keepVersions: 1.5 }, { keepVersions: '5' }, { keepVersions: null }, { keepVersions: MAX_KEEP_VERSIONS + 1 }]) {
    assert.throws(() => store.setKeepVersions(slug, bad), rejected(400, 'invalid_keep_versions'));
  }
  assert.throws(() => store.setKeepVersions('no-such-doc', { keepVersions: 3 }), rejected(404, 'doc_not_found'));
  assert.equal(store.getDoc(slug).keepVersions, 1);
});

test('the limit is per document, survives a restart, and setting one does not touch the others', () => {
  const { store, docsDir, dataDir, slug } = storeFor({ 'quarter-notes.md': DOC, 'other.md': '# Other\n\nBody.\n' });
  store.setKeepVersions(slug, { keepVersions: 3 });

  let base = 'v1';
  for (let n = 2; n <= 5; n++) {
    const r = store.registerVersion(slug, { baseId: base, markdown: `# Quarter notes\n\nBody ${n}.\n` });
    base = r.version.id;
  }
  assert.deepEqual(store.getDoc(slug).versions.map((v) => v.id), ['v3', 'v4', 'v5']);

  // The other document keeps the default and does not prune until it is over 10.
  let otherBase = 'v1';
  for (let n = 2; n <= 11; n++) {
    const r = store.registerVersion('other', { baseId: otherBase, markdown: `# Other\n\nBody ${n}.\n` });
    otherBase = r.version.id;
  }
  assert.deepEqual(store.getDoc('other').versions.map((v) => v.id), ['v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11']);
  assert.equal(store.getDoc('other').keepVersions, 10);

  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, slug, 'meta.json'), 'utf8'));
  assert.equal(meta.keepVersions, 3);

  const fresh = createStore({ docsDir, dataDir });
  fresh.init();
  assert.equal(fresh.getDoc(slug).keepVersions, 3);
  assert.deepEqual(fresh.getDoc(slug).versions.map((v) => v.id), ['v3', 'v4', 'v5']);
  assert.equal(fresh.getDoc('other').keepVersions, 10);
  assert.equal(fresh.getDoc('other').versions.length, 10);
});

test('init fills the default limit for an older store and prunes what is over it', () => {
  const { store, docsDir, dataDir, slug } = storeFor();
  store.setKeepVersions(slug, { keepVersions: 100 });
  let base = 'v1';
  for (let n = 2; n <= 12; n++) {
    const r = store.registerVersion(slug, { baseId: base, markdown: `# Quarter notes\n\nBody ${n}.\n` });
    base = r.version.id;
  }
  assert.equal(store.getDoc(slug).versions.length, 12);

  // A store from before the setting has no keepVersions in its meta.json.
  const file = path.join(dataDir, slug, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete meta.keepVersions;
  fs.writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);

  const fresh = createStore({ docsDir, dataDir });
  const warnings = fresh.init();
  assert.equal(fresh.getDoc(slug).keepVersions, 10);
  assert.deepEqual(fresh.getDoc(slug).versions.map((v) => v.id), ['v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12']);
  assert.equal(fresh.getDoc(slug).headVersionId, 'v12');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).keepVersions, 10);
  assert.ok(warnings.some((w) => w.includes('Pruned 2 old versions of "quarter-notes"')));
});

test('a rollback never prunes the restored head; the next version does the pruning', () => {
  const { store, slug } = storeFor();
  store.setKeepVersions(slug, { keepVersions: 3 });
  store.registerVersion(slug, { baseId: 'v1', markdown: '# Quarter notes\n\nBody 2.\n' });
  store.registerVersion(slug, { baseId: 'v2', markdown: '# Quarter notes\n\nBody 3.\n' });
  store.rollback(slug, { versionId: 'v3', toVersionId: 'v1', reason: 'Keep the opening.' });
  assert.deepEqual(store.getDoc(slug).versions.map((v) => v.id), ['v1', 'v2', 'v3']);
  assert.equal(store.getDoc(slug).headVersionId, 'v1');

  // v4 is built on the restored head v1; the oldest version in the list (v1) goes.
  const r4 = store.registerVersion(slug, { baseId: 'v1', markdown: '# Quarter notes\n\nBody 4.\n' });
  assert.equal(r4.version.id, 'v4');
  assert.deepEqual(r4.pruned, ['v1']);
  assert.deepEqual(r4.doc.versions.map((v) => v.id), ['v2', 'v3', 'v4']);
  assert.equal(r4.doc.headVersionId, 'v4');
});
