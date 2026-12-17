import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError } from '../server/store.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-handoff-'));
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

const V2 = DOC.replace('Drop this paragraph entirely.', 'Rewritten by the agent.');

function storeFor(docs = { 'quarter-notes.md': DOC }) {
  const { docsDir, dataDir } = fixture(docs);
  const store = createStore({ docsDir, dataDir });
  store.init();
  return { store, docsDir, dataDir, slug: 'quarter-notes' };
}

const rejected = (status, code) => (e) => e instanceof HttpError && e.status === status && e.code === code;

test('markReady flags the head, is idempotent, and a new version clears it', () => {
  const { store, slug, dataDir } = storeFor();
  assert.equal(store.getReady(slug).ready, false);
  assert.equal(store.getDoc(slug).ready, false);
  assert.equal(store.getContent(slug).ready, false);

  const ready = store.markReady(slug, { versionId: 'v1' });
  assert.equal(ready.ready, true);
  assert.ok(ready.readyAt);
  assert.equal(ready.headVersionId, 'v1');
  assert.equal(ready.annotationCount, 0);
  assert.equal(store.getDoc(slug).ready, true);
  assert.equal(store.getDoc(slug).readyAt, ready.readyAt);
  assert.equal(store.listDocs().find((d) => d.slug === slug).ready, true);
  assert.equal(store.getContent(slug).ready, true);
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, slug, 'meta.json'), 'utf8'));
  assert.equal(meta.readyAt, ready.readyAt);

  // Marking the same head again keeps the original timestamp.
  const again = store.markReady(slug, { versionId: 'v1' });
  assert.equal(again.readyAt, ready.readyAt);

  // Registering a version clears the flag.
  store.registerVersion(slug, { baseId: 'v1', markdown: V2, note: 'Agent rewrite' });
  assert.equal(store.getReady(slug).ready, false);
  assert.equal(store.getReady(slug).readyAt, null);
  assert.equal(store.getDoc(slug).ready, false);
  assert.equal(store.getContent(slug).ready, false);
});

test('markReady refuses a stale version and an unknown document', () => {
  const { store, slug } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: V2 });
  assert.throws(() => store.markReady(slug, { versionId: 'v1' }), rejected(409, 'version_conflict'));
  assert.throws(() => store.markReady('nope', {}), rejected(404, 'doc_not_found'));
  assert.equal(store.getReady(slug).ready, false);
  // No versionId means the head.
  assert.equal(store.markReady(slug, {}).headVersionId, 'v2');
});

test('registerAgentVersion registers the next snapshot with the agent note and clears ready', () => {
  const { store, slug, docsDir } = storeFor();
  store.markReady(slug, { versionId: 'v1' });
  const res = store.registerAgentVersion(slug, { baseId: 'v1', markdown: V2, note: '  Agent rewrite  ' });
  assert.equal(res.version.id, 'v2');
  assert.equal(res.version.baseId, 'v1');
  assert.equal(res.version.note, 'Agent rewrite');
  assert.equal(res.doc.headVersionId, 'v2');
  assert.equal(res.doc.ready, false);
  assert.equal(res.doc.readyAt, null);

  assert.equal(fs.readFileSync(path.join(docsDir, 'quarter-notes.md'), 'utf8'), V2);
  const head = store.getContent(slug);
  assert.equal(head.markdown, V2);
  assert.equal(head.note, 'Agent rewrite');
  const v1 = store.getContent(slug, 'v1');
  assert.equal(v1.markdown, DOC);
  assert.equal(v1.isHead, false);

  // Numbering continues and the base is always the head of the moment.
  const v3md = V2.replace('Keep this paragraph.', 'Keep this paragraph, edited.');
  const third = store.registerAgentVersion(slug, { baseId: 'v2', markdown: v3md, note: null });
  assert.equal(third.version.id, 'v3');
  assert.equal(third.version.baseId, 'v2');
  assert.equal(third.version.note, null);
});

test('registerAgentVersion trims and caps the note', () => {
  const { store, slug } = storeFor();
  const long = `x`.repeat(400);
  const res = store.registerAgentVersion(slug, { baseId: 'v1', markdown: V2, note: long });
  assert.equal(res.version.note.length, 300);
  assert.ok(res.version.note.endsWith('…'));
  assert.equal(res.version.note.slice(0, 299), 'x'.repeat(299));
});

test('registerAgentVersion refuses bad input and stale bases without writing anything', () => {
  const { store, slug, dataDir } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: V2 });
  const versionsDir = path.join(dataDir, slug, 'versions');

  assert.throws(() => store.registerAgentVersion(slug, { markdown: V2 }), rejected(400, 'invalid_version'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: '  ', markdown: V2 }), rejected(400, 'invalid_version'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v1', markdown: '# Stale\n' }), rejected(409, 'version_conflict'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v2' }), rejected(400, 'invalid_markdown'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v2', markdown: '   \n' }), rejected(400, 'invalid_markdown'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v2', markdown: `# A\n${'x'.repeat(256_000)}\n` }), rejected(422, 'cannot_register'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v2', markdown: V2 }), rejected(422, 'cannot_register'));
  assert.throws(() => store.registerAgentVersion(slug, { baseId: 'v2', markdown: `${V2}\nMore.\n`, note: 42 }), rejected(400, 'invalid_note'));
  assert.throws(() => store.registerAgentVersion('nope', { baseId: 'v1', markdown: V2 }), rejected(404, 'doc_not_found'));

  assert.equal(store.getDoc(slug).headVersionId, 'v2');
  assert.deepEqual(fs.readdirSync(versionsDir).sort(), ['v1.md', 'v2.md']);
});

test('rollback moves the head back, records the reason and keeps the rejected version and its notes', () => {
  const { store, slug, docsDir, dataDir } = storeFor();
  store.registerAgentVersion(slug, { baseId: 'v1', markdown: V2, note: 'Agent rewrite' });
  const noteOnV2 = store.createAnnotation(slug, { kind: 'range', start: 2, end: 9, quote: 'Quarter', comment: 'still wrong here' });
  assert.equal(noteOnV2.versionId, 'v2');
  store.markReady(slug, { versionId: 'v2' });

  const { event, doc } = store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: '  The agent dropped the plan paragraph.  ' });
  assert.equal(event.id, 'e1');
  assert.equal(event.type, 'rollback');
  assert.equal(event.from, 'v2');
  assert.equal(event.fromNote, 'Agent rewrite');
  assert.equal(event.to, 'v1');
  assert.equal(event.reason, 'The agent dropped the plan paragraph.');
  assert.equal(event.by, 'reviewer');
  assert.ok(event.at);

  // Head points at the restored version; the flag is cleared; the mirror follows the head.
  assert.equal(doc.headVersionId, 'v1');
  assert.equal(doc.ready, false);
  assert.equal(store.getContent(slug).markdown, DOC);
  assert.equal(store.getContent(slug, 'v1').isHead, true);
  assert.equal(store.getContent(slug, 'v2').isHead, false);
  assert.equal(fs.readFileSync(path.join(docsDir, 'quarter-notes.md'), 'utf8'), DOC);

  // The rejected snapshot and its note are still there; nothing was renumbered.
  assert.equal(store.getContent(slug, 'v2').markdown, V2);
  assert.deepEqual(store.getDoc(slug).versions.map((v) => [v.id, v.isHead, v.annotationCount]), [
    ['v1', true, 0],
    ['v2', false, 1],
  ]);
  assert.equal(store.getAnnotations(slug, { versionId: 'v2' }).annotations.length, 1);
  assert.equal(fs.existsSync(path.join(dataDir, slug, 'versions', 'v2.md')), true);

  // The event is on disk and served by getEvents.
  assert.deepEqual(store.getEvents(slug).events, [event]);
  // Notes on the rejected version stay locked.
  assert.throws(() => store.updateAnnotation(slug, noteOnV2.id, { comment: 'nope' }), rejected(409, 'annotation_locked'));

  // The next version continues the numbering on top of the restored head.
  const next = store.registerAgentVersion(slug, { baseId: 'v1', markdown: DOC.replace('Intro line one.', 'Intro line one, retried.'), note: 'Second attempt' });
  assert.equal(next.version.id, 'v3');
  assert.equal(next.version.baseId, 'v1');
  assert.equal(next.doc.headVersionId, 'v3');
});

test('rollback validates the target, the head and the reason', () => {
  const { store, slug, dataDir } = storeFor();
  store.registerVersion(slug, { baseId: 'v1', markdown: V2, note: 'Round 1' });
  const eventsFile = path.join(dataDir, slug, 'events.json');

  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v1' }), rejected(400, 'invalid_reason'));
  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: '   ' }), rejected(400, 'invalid_reason'));
  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: 'x'.repeat(501) }), rejected(422, 'invalid_reason'));
  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v2', reason: 'same' }), rejected(422, 'cannot_rollback'));
  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v99', reason: 'nope' }), rejected(404, 'version_not_found'));
  assert.throws(() => store.rollback(slug, { versionId: 'v2', reason: 'no target' }), rejected(400, 'invalid_rollback'));
  // A stale versionId (someone else already moved the head) is a conflict.
  store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: 'first rollback' });
  assert.throws(() => store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: 'stale' }), rejected(409, 'version_conflict'));
  assert.throws(() => store.rollback('nope', { toVersionId: 'v1', reason: 'x' }), rejected(404, 'doc_not_found'));

  // Only the one valid rollback was written.
  assert.equal(JSON.parse(fs.readFileSync(eventsFile, 'utf8')).events.length, 1);
  assert.equal(store.getDoc(slug).headVersionId, 'v1');
});

test('rollbacks stack: each event is appended and the last five come back newest first', () => {
  const { store, slug } = storeFor();
  // Walk the head back and forth so there are more than five rollbacks.
  const versions = ['v1'];
  for (let i = 0; i < 8; i++) {
    const base = versions[versions.length - 1];
    const md = DOC.replace('Intro line one.', `Intro line one, revision ${i + 1}.`);
    const res = store.registerAgentVersion(slug, { baseId: base, markdown: md, note: `Agent round ${i + 1}` });
    versions.push(res.version.id);
  }
  // v1..v9; roll back v9→v8, then v8→v7 ... but a head can go forward again by rolling back to any other version.
  let head = store.getDoc(slug).headVersionId;
  assert.equal(head, 'v9');
  const rollbackTo = { v9: 'v8', v8: 'v7', v7: 'v6', v6: 'v5', v5: 'v4', v4: 'v3', v3: 'v2' };
  const ids = [];
  for (let i = 0; i < 7; i++) {
    head = store.getDoc(slug).headVersionId;
    const { event } = store.rollback(slug, { versionId: head, toVersionId: rollbackTo[head], reason: `reason ${i + 1}` });
    ids.push(event.id);
  }
  assert.deepEqual(ids, ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7']);
  const events = store.getEvents(slug).events;
  assert.equal(events.length, 7);
  assert.deepEqual(events.map((e) => [e.from, e.to]), [
    ['v9', 'v8'],
    ['v8', 'v7'],
    ['v7', 'v6'],
    ['v6', 'v5'],
    ['v5', 'v4'],
    ['v4', 'v3'],
    ['v3', 'v2'],
  ]);
  const { rejections } = store.getRejections(slug);
  assert.equal(rejections.length, 5);
  assert.deepEqual(rejections.map((r) => [r.rejectedVersionId, r.restoredVersionId, r.reason]), [
    ['v3', 'v2', 'reason 7'],
    ['v4', 'v3', 'reason 6'],
    ['v5', 'v4', 'reason 5'],
    ['v6', 'v5', 'reason 4'],
    ['v7', 'v6', 'reason 3'],
  ]);
  assert.equal(rejections[0].rejectedNote, 'Agent round 2');
  assert.ok(rejections.every((r) => typeof r.at === 'string'));
  assert.equal(store.getDoc(slug).headVersionId, 'v2');
  assert.throws(() => store.getRejections('nope'), rejected(404, 'doc_not_found'));
});
