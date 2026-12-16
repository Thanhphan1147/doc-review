import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError } from '../server/store.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-store-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(docsDir, { recursive: true });
  for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(docsDir, name), body);
  return { root, docsDir, dataDir };
}

const DOC_A = `# Notes on caching

Opening paragraph.

## Cache keys

Keys include the version id.

### Invalidation

Rollbacks bump the key.

## Limits

Keep at most 50 entries.
`;

const DOC_B = `## No title here

Just a section.
`;

test('init imports each markdown file as v1 and creates the store layout', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A, 'plain.md': DOC_B });
  const store = createStore({ docsDir, dataDir });
  const warnings = store.init();
  assert.deepEqual(warnings, []);

  const docDir = path.join(dataDir, 'notes-on-caching');
  assert.equal(fs.existsSync(path.join(docDir, 'meta.json')), true);
  assert.equal(fs.existsSync(path.join(docDir, 'annotations.json')), true);
  assert.equal(fs.existsSync(path.join(docDir, 'events.json')), true);
  assert.equal(fs.readFileSync(path.join(docDir, 'versions', 'v1.md'), 'utf8'), DOC_A);

  const meta = JSON.parse(fs.readFileSync(path.join(docDir, 'meta.json'), 'utf8'));
  assert.equal(meta.head, 'v1');
  assert.equal(meta.title, 'Notes on caching');
  assert.equal(meta.sourceFile, 'notes-on-caching.md');
  assert.equal(meta.versions.length, 1);
  assert.equal(meta.versions[0].baseId, null);
});

test('a document without an H1 falls back to a humanized filename as its title', () => {
  const { docsDir, dataDir } = fixture({ 'plain.md': DOC_B });
  const store = createStore({ docsDir, dataDir });
  store.init();
  assert.deepEqual(
    store.listDocs().map((d) => [d.slug, d.title]),
    [['plain', 'Plain']],
  );
});

test('listDocs reports head, section, word and version counts', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  const [d] = store.listDocs();
  assert.equal(d.slug, 'notes-on-caching');
  assert.equal(d.headVersionId, 'v1');
  assert.equal(d.versionCount, 1);
  assert.equal(d.sectionCount, 3); // Cache keys, Invalidation, Limits (title excluded)
  assert.equal(d.words > 20, true);
  assert.equal(d.annotationCount, 0);
  assert.equal(d.ready, false);
});

test('getContent returns markdown, html, sections, title section and versions for head', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  const c = store.getContent('notes-on-caching');
  assert.equal(c.versionId, 'v1');
  assert.equal(c.headVersionId, 'v1');
  assert.equal(c.isHead, true);
  assert.equal(c.title, 'Notes on caching');
  assert.equal(c.titleSection.id, 'notes-on-caching');
  assert.equal(c.html.includes('<h1'), false);
  assert.match(c.html, /<h2[^>]*data-section="cache-keys"/);
  assert.equal(c.versions.length, 1);
  assert.equal(c.versions[0].isHead, true);
  assert.equal(c.markdown, DOC_A);
});

test('getSections and getSection resolve by id and return raw source', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();

  const { sections } = store.getSections('notes-on-caching');
  assert.equal(sections.length, 1);
  assert.equal(sections[0].id, 'notes-on-caching');

  const invalidation = store.getSection('notes-on-caching', 'invalidation');
  assert.equal(invalidation.section.level, 3);
  assert.deepEqual(invalidation.section.path, ['Notes on caching', 'Cache keys', 'Invalidation']);
  assert.match(invalidation.source, /^### Invalidation/);
  assert.match(invalidation.source, /Rollbacks bump the key\./);
  assert.equal(invalidation.source.includes('## Limits'), false);
});

test('unknown documents, versions and sections raise HttpError with a code', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  assert.throws(
    () => store.getDoc('nope'),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'doc_not_found',
  );
  assert.throws(
    () => store.getContent('notes-on-caching', 'v9'),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'version_not_found',
  );
  assert.throws(
    () => store.getSection('notes-on-caching', 'missing'),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'section_not_found',
  );
});

test('registerVersion appends a snapshot, moves head, mirrors the file and clears ready', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();

  // Pretend the review flow flagged the doc as ready.
  const metaFile = path.join(dataDir, 'notes-on-caching', 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  meta.readyAt = new Date().toISOString();
  fs.writeFileSync(metaFile, JSON.stringify(meta));

  const next = DOC_A.replace('Keep at most 50 entries.', 'Keep at most 100 entries.');
  const { version, doc } = store.registerVersion('notes-on-caching', {
    baseId: 'v1',
    markdown: next,
    note: 'Raise the limit',
  });

  assert.equal(version.id, 'v2');
  assert.equal(version.baseId, 'v1');
  assert.equal(version.note, 'Raise the limit');
  assert.equal(doc.headVersionId, 'v2');
  assert.deepEqual(doc.versions.map((v) => [v.id, v.baseId, v.isHead]), [
    ['v1', null, false],
    ['v2', 'v1', true],
  ]);
  assert.equal(doc.ready, false);
  assert.equal(doc.readyAt, null);

  assert.equal(fs.readFileSync(path.join(dataDir, 'notes-on-caching', 'versions', 'v2.md'), 'utf8'), next);
  assert.equal(fs.readFileSync(path.join(docsDir, 'notes-on-caching.md'), 'utf8'), next);

  // v1 is still readable and is no longer the head.
  const old = store.getContent('notes-on-caching', 'v1');
  assert.equal(old.isHead, false);
  assert.equal(old.markdown, DOC_A);
  assert.equal(store.getContent('notes-on-caching').markdown, next);

  // Numbering keeps increasing and never reuses an id.
  const third = store.registerVersion('notes-on-caching', { baseId: 'v2', markdown: `${next}\n## Afterword\n\nDone.\n` });
  assert.equal(third.version.id, 'v3');
});

test('registerVersion rejects a stale base with 409 and empty content with 400', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A });

  assert.throws(
    () => store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: '# Stale\n' }),
    (e) => e instanceof HttpError && e.status === 409 && e.code === 'version_conflict',
  );
  assert.throws(
    () => store.registerVersion('notes-on-caching', { baseId: 'v2', markdown: '   \n' }),
    (e) => e instanceof HttpError && e.status === 400 && e.code === 'invalid_markdown',
  );
  // Failed calls left no trace.
  assert.equal(store.getDoc('notes-on-caching').headVersionId, 'v2');
  assert.equal(fs.existsSync(path.join(dataDir, 'notes-on-caching', 'versions', 'v3.md')), false);
});

test('re-init keeps the stored head and warns when the mirror file was edited directly', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const first = createStore({ docsDir, dataDir });
  first.init();
  first.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A.replace('Opening', 'Intro') });

  fs.appendFileSync(path.join(docsDir, 'notes-on-caching.md'), '\nhand edit\n');
  const second = createStore({ docsDir, dataDir });
  const warnings = second.init();
  assert.equal(second.getDoc('notes-on-caching').headVersionId, 'v2');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /differs from the stored head \(v2\)/);
  // The store's head is untouched by the edit.
  assert.equal(second.getContent('notes-on-caching').markdown.includes('hand edit'), false);
});

test('init re-creates a mirror that went missing', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const first = createStore({ docsDir, dataDir });
  first.init();
  fs.rmSync(path.join(docsDir, 'notes-on-caching.md'));
  const second = createStore({ docsDir, dataDir });
  const warnings = second.init();
  assert.match(warnings.join('\n'), /Re-created missing mirror/);
  assert.equal(fs.readFileSync(path.join(docsDir, 'notes-on-caching.md'), 'utf8'), DOC_A);
});

test('files that map to the same slug are skipped with a warning', () => {
  const { docsDir, dataDir } = fixture({ 'My Doc.md': DOC_A, 'my-doc.md': DOC_B });
  const store = createStore({ docsDir, dataDir });
  const warnings = store.init();
  assert.equal(store.listDocs().length, 1);
  assert.match(warnings.join('\n'), /already maps to slug|already tracks/);
});

test('recentVersions lists the newest versions across documents first', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A, 'plain.md': DOC_B });
  const store = createStore({ docsDir, dataDir });
  store.init();
  store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A.replace('50', '60'), note: 'Raise the limit' });

  const recent = store.recentVersions();
  assert.equal(recent.length, 3);
  assert.deepEqual(recent[0], {
    slug: 'notes-on-caching',
    title: 'Notes on caching',
    versionId: 'v2',
    baseId: 'v1',
    isHead: true,
    createdAt: recent[0].createdAt,
    note: 'Raise the limit',
  });
  assert.equal(recent[0].slug, 'notes-on-caching');
  assert.equal(recent[0].versionId, 'v2');
  assert.equal(recent.find((r) => r.slug === 'notes-on-caching' && r.versionId === 'v1').isHead, false);
  assert.equal(recent.length, 3);
  assert.deepEqual(store.recentVersions(1).length, 1);
});

test('registerVersion refreshes the stored title when the new H1 changes', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  const { doc } = store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A.replace('# Notes on caching', '# Caching, second edition') });
  assert.equal(doc.title, 'Caching, second edition');
  assert.equal(store.listDocs()[0].title, 'Caching, second edition');
});

test('createAnnotation adds an open note to the head version and returns it', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();

  const a = store.createAnnotation('notes-on-caching', {
    versionId: 'v1',
    kind: 'range',
    start: 10,
    end: 25,
    quote: 'Opening paragraph',
    prefix: 'x',
    suffix: 'y',
    comment: '  Tighten this.  ',
  });
  assert.equal(a.id, 'a1');
  assert.equal(a.versionId, 'v1');
  assert.equal(a.kind, 'range');
  assert.equal(a.sectionId, null);
  assert.equal(a.start, 10);
  assert.equal(a.end, 25);
  assert.equal(a.comment, 'Tighten this.');
  assert.equal(a.status, 'open');
  assert.equal(typeof a.createdAt, 'string');

  const b = store.createAnnotation('notes-on-caching', { kind: 'section', sectionId: 'cache-keys', comment: 'Whole section is thin' });
  assert.equal(b.id, 'a2');
  assert.equal(b.kind, 'section');
  assert.equal(b.sectionId, 'cache-keys');
  assert.equal(b.quote, 'Cache keys'); // a section note defaults its quote to the heading title

  const list = store.getAnnotations('notes-on-caching', { versionId: 'head' });
  assert.deepEqual(list.annotations.map((x) => x.id), ['a1', 'a2']);
  assert.equal(store.getReady('notes-on-caching').annotationCount, 2);
  // persisted: a fresh store sees the same notes
  const again = createStore({ docsDir, dataDir });
  again.init();
  assert.equal(again.getAnnotations('notes-on-caching').annotations.length, 2);
});

test('createAnnotation validates comment, kind, range and section', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  const bad = (input, status, code) =>
    assert.throws(
      () => store.createAnnotation('notes-on-caching', input),
      (e) => e instanceof HttpError && e.status === status && e.code === code,
    );

  bad({ start: 0, end: 5, comment: '   ' }, 400, 'invalid_comment');
  bad({ start: 0, end: 5 }, 400, 'invalid_comment');
  bad({ kind: 'weird', start: 0, end: 5, comment: 'x' }, 400, 'invalid_annotation');
  bad({ start: 5, end: 5, comment: 'x' }, 400, 'invalid_annotation');
  bad({ start: 6, end: 5, comment: 'x' }, 400, 'invalid_annotation');
  bad({ start: -1, end: 5, comment: 'x' }, 400, 'invalid_annotation');
  bad({ start: 0, end: 5.5, comment: 'x' }, 400, 'invalid_annotation');
  bad({ kind: 'section', sectionId: 'nope', comment: 'x' }, 400, 'invalid_annotation');
  bad({ kind: 'section', comment: 'x' }, 400, 'invalid_annotation');

  assert.throws(
    () => store.createAnnotation('missing-doc', { start: 0, end: 5, comment: 'x' }),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'doc_not_found',
  );
  assert.equal(store.getAnnotations('notes-on-caching').annotations.length, 0);
});

test('annotations are locked to the head version', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A });

  // v1 is no longer head: new notes are refused there...
  assert.throws(
    () => store.createAnnotation('notes-on-caching', { versionId: 'v1', start: 0, end: 5, comment: 'x' }),
    (e) => e instanceof HttpError && e.status === 409 && e.code === 'version_not_head',
  );
  // ...but land on head when no version is given.
  const a = store.createAnnotation('notes-on-caching', { start: 0, end: 5, comment: 'on head' });
  assert.equal(a.versionId, 'v2');

  // Once v2 is superseded, its notes cannot be edited or deleted any more.
  store.registerVersion('notes-on-caching', { baseId: 'v2', markdown: DOC_A });
  assert.throws(
    () => store.updateAnnotation('notes-on-caching', a.id, { comment: 'edit' }),
    (e) => e instanceof HttpError && e.status === 409 && e.code === 'annotation_locked',
  );
  assert.throws(
    () => store.deleteAnnotation('notes-on-caching', a.id),
    (e) => e instanceof HttpError && e.status === 409 && e.code === 'annotation_locked',
  );
  assert.equal(store.getAnnotations('notes-on-caching').annotations.length, 1);
});

test('updateAnnotation edits the comment and deleteAnnotation removes the note', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  const a = store.createAnnotation('notes-on-caching', { start: 0, end: 5, comment: 'First pass' });

  const updated = store.updateAnnotation('notes-on-caching', 'a1', { comment: '  Better wording.  ' });
  assert.equal(updated.comment, 'Better wording.');
  assert.equal(updated.id, 'a1');
  assert.equal(store.getAnnotations('notes-on-caching').annotations[0].comment, 'Better wording.');
  assert.throws(
    () => store.updateAnnotation('notes-on-caching', 'a1', { comment: ' ' }),
    (e) => e instanceof HttpError && e.status === 400 && e.code === 'invalid_comment',
  );

  assert.deepEqual(store.deleteAnnotation('notes-on-caching', a.id), { id: 'a1' });
  assert.equal(store.getAnnotations('notes-on-caching').annotations.length, 0);

  // ids keep increasing after a delete
  const next = store.createAnnotation('notes-on-caching', { start: 0, end: 5, comment: 'Third' });
  assert.equal(next.id, 'a2');

  assert.throws(
    () => store.updateAnnotation('notes-on-caching', 'a1', { comment: 'x' }),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'annotation_not_found',
  );
  assert.throws(
    () => store.deleteAnnotation('notes-on-caching', 'a1'),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'annotation_not_found',
  );
});

test('getAnnotations filters by version and status', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  store.createAnnotation('notes-on-caching', { start: 0, end: 5, comment: 'on v1' });
  store.registerVersion('notes-on-caching', { baseId: 'v1', markdown: DOC_A });
  store.createAnnotation('notes-on-caching', { start: 0, end: 5, comment: 'on v2' });

  const all = store.getAnnotations('notes-on-caching').annotations;
  assert.equal(all.length, 2);
  assert.deepEqual(store.getAnnotations('notes-on-caching', { versionId: 'v1' }).annotations.map((a) => a.comment), ['on v1']);
  assert.deepEqual(store.getAnnotations('notes-on-caching', { versionId: 'v2' }).annotations.map((a) => a.comment), ['on v2']);
  assert.deepEqual(store.getAnnotations('notes-on-caching', { versionId: 'head' }).annotations.map((a) => a.comment), ['on v2']);
  assert.equal(store.getAnnotations('notes-on-caching', { status: 'open' }).annotations.length, 2);
  assert.equal(store.getAnnotations('notes-on-caching', { status: 'addressed' }).annotations.length, 0);
  assert.throws(
    () => store.getAnnotations('notes-on-caching', { versionId: 'v9' }),
    (e) => e instanceof HttpError && e.status === 404 && e.code === 'version_not_found',
  );
});

test('ready endpoint payload reflects head and open annotation count', () => {
  const { docsDir, dataDir } = fixture({ 'notes-on-caching.md': DOC_A });
  const store = createStore({ docsDir, dataDir });
  store.init();
  assert.deepEqual(store.getReady('notes-on-caching'), {
    ready: false,
    readyAt: null,
    headVersionId: 'v1',
    annotationCount: 0,
  });

  // An annotation file with one open note on head (written by the annotate step).
  fs.writeFileSync(
    path.join(dataDir, 'notes-on-caching', 'annotations.json'),
    JSON.stringify({ annotations: [{ id: 'a1', versionId: 'v1', status: 'open', comment: 'x' }] }),
  );
  assert.equal(store.getReady('notes-on-caching').annotationCount, 1);
  assert.equal(store.getAnnotations('notes-on-caching', { versionId: 'v1', status: 'open' }).annotations.length, 1);
  assert.equal(store.getAnnotations('notes-on-caching', { status: 'addressed' }).annotations.length, 0);
});
