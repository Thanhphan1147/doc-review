import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError } from '../server/store.js';
import { textLayout } from '../server/deletion.js';
import { flattenSections } from '../server/markdown.js';
import { MAX_UPDATE_TEXT } from '../server/update.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-edits-'));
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

/** Offsets of `needle` in the reader's offset space (title first, then article text nodes). */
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
    if (k === -1) throw new Error(`"${needle}" not in rendered text ${JSON.stringify(article)}`);
    from = k + 1;
  }
  return { start: base + pos[k], end: base + pos[k + flat.length - 1] + 1 };
}

test('edit previews stack without writing: no version, no snapshot, ready flag untouched', () => {
  const { store, dataDir, slug } = storeFor();
  store.markReady(slug, { versionId: 'v1' });
  const md0 = store.getContent(slug).markdown;

  const up = store.previewEdit(slug, {
    markdown: md0,
    kind: 'update',
    ...spanOf(md0, 'Intro line one.'),
    text: 'Opening line, rewritten.',
  });
  assert.equal(up.kind, 'update');
  assert.equal(up.slug, slug);
  assert.equal(up.quote, 'Intro line one.');
  assert.equal(up.text, 'Opening line, rewritten.');
  assert.equal(up.markdown, md0.replace('Intro line one.', 'Opening line, rewritten.'));
  assert.match(up.html, /Opening line, rewritten\./);
  assert.ok(flattenSections(up.sections).length >= 2);
  assert.equal(up.note, 'Updated: “Intro line one.” → “Opening line, rewritten.”');

  const del = store.previewEdit(slug, {
    markdown: up.markdown,
    kind: 'delete',
    ...spanOf(up.markdown, 'Drop this paragraph entirely.'),
  });
  assert.equal(del.kind, 'delete');
  assert.equal(del.quote, 'Drop this paragraph entirely.');
  assert.equal(del.text, null);
  assert.equal(del.markdown.includes('Drop this paragraph entirely.'), false);
  assert.match(del.html, /Opening line, rewritten\./);
  assert.doesNotMatch(del.html, /Drop this paragraph entirely\./);
  assert.equal(del.note, 'Deleted: “Drop this paragraph entirely.”');

  // Nothing was written: same head, same single snapshot, ready still set.
  assert.equal(store.getDoc(slug).headVersionId, 'v1');
  assert.equal(store.getDoc(slug).versions.length, 1);
  assert.equal(store.getReady(slug).ready, true);
  assert.equal(store.getContent(slug).markdown, md0);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, slug, 'versions')), ['v1.md']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, slug, 'meta.json'), 'utf8')).nextVersion, 2);
});

test('preview refusals mirror the real edits and leave the store alone', () => {
  const { store, slug } = storeFor();
  const md = store.getContent(slug).markdown;

  assert.throws(() => store.previewEdit('nope', { markdown: md, kind: 'delete', ...spanOf(md, 'Intro') }), rejected(404, 'doc_not_found'));
  assert.throws(() => store.previewEdit(slug, {}), rejected(400, 'invalid_edit'));
  assert.throws(() => store.previewEdit(slug, { markdown: '  ', kind: 'delete', start: 0, end: 5 }), rejected(400, 'invalid_edit'));
  assert.throws(() => store.previewEdit(slug, { markdown: md, kind: 'replace', start: 0, end: 5 }), rejected(400, 'invalid_edit'));
  assert.throws(() => store.previewEdit(slug, { markdown: md, kind: 'delete', start: 5, end: 5 }), rejected(400, 'invalid_edit'));
  assert.throws(() => store.previewEdit(slug, { markdown: md, kind: 'update', ...spanOf(md, 'Intro') }), rejected(400, 'invalid_update'));
  assert.throws(
    () => store.previewEdit(slug, { markdown: md, kind: 'update', ...spanOf(md, 'Intro line one.'), text: '   ' }),
    rejected(422, 'cannot_update'),
  );
  assert.throws(
    () => store.previewEdit(slug, { markdown: md, kind: 'update', ...spanOf(md, 'Intro line one.'), text: 'x'.repeat(MAX_UPDATE_TEXT + 1) }),
    rejected(422, 'cannot_update'),
  );
  // identical replacement and a title edit are refused the way the real update refuses them
  assert.throws(
    () => store.previewEdit(slug, { markdown: md, kind: 'update', ...spanOf(md, 'Intro line one.'), text: 'Intro line one.' }),
    rejected(422, 'cannot_update'),
  );
  assert.throws(
    () => store.previewEdit(slug, { markdown: md, kind: 'update', start: 0, end: 9, text: 'Other name' }),
    rejected(422, 'cannot_update'),
  );
  // too-long draft markdown
  assert.throws(
    () => store.previewEdit(slug, { markdown: 'x'.repeat(512_001), kind: 'delete', start: 0, end: 5 }),
    rejected(422, 'cannot_edit'),
  );

  assert.equal(store.getDoc(slug).versions.length, 1);
  assert.equal(store.getContent(slug).markdown, md);
});

test('commitEdits lands a whole staged session as one version with the combined note', () => {
  const { store, dataDir, slug } = storeFor();
  store.setKeepVersions(slug, { keepVersions: 2 });
  store.markReady(slug, { versionId: 'v1' });
  const md0 = store.getContent(slug).markdown;

  const up = store.previewEdit(slug, { markdown: md0, kind: 'update', ...spanOf(md0, 'Intro line one.'), text: 'Opening line, rewritten.' });
  const del = store.previewEdit(slug, { markdown: up.markdown, kind: 'delete', ...spanOf(up.markdown, 'Drop this paragraph entirely.') });
  const note = `Edited (2): ${up.note}; ${del.note}`;
  const res = store.commitEdits(slug, { baseId: 'v1', markdown: del.markdown, note });

  // One version for two staged edits, numbered v2 on top of v1.
  assert.equal(res.version.id, 'v2');
  assert.equal(res.version.baseId, 'v1');
  assert.equal(res.version.note, note);
  assert.deepEqual(res.pruned, []);
  assert.equal(res.doc.headVersionId, 'v2');
  assert.deepEqual(res.doc.versions.map((v) => v.id), ['v1', 'v2']);
  assert.equal(fs.readFileSync(path.join(dataDir, slug, 'versions', 'v2.md'), 'utf8'), del.markdown);
  const head = store.getContent(slug);
  assert.equal(head.versionId, 'v2');
  assert.match(head.html, /Opening line, rewritten\./);
  assert.doesNotMatch(head.html, /Drop this paragraph entirely\./);
  // Committing clears the ready flag like any new version.
  assert.equal(store.getReady(slug).ready, false);
  // The base snapshot is untouched.
  assert.equal(store.getContent(slug, 'v1').markdown, md0);

  // Retention still applies: with keepVersions 2 the third commit prunes v2.
  const up2 = store.previewEdit(slug, { markdown: del.markdown, kind: 'update', ...spanOf(del.markdown, 'Keep this paragraph.'), text: 'Keep this sentence.' });
  const res2 = store.commitEdits(slug, { baseId: 'v2', markdown: up2.markdown, note: up2.note });
  assert.equal(res2.version.id, 'v3');
  assert.deepEqual(res2.doc.versions.map((v) => v.id), ['v2', 'v3']);
  const up3 = store.previewEdit(slug, { markdown: up2.markdown, kind: 'update', ...spanOf(up2.markdown, 'Keep this sentence.'), text: 'Keep this line.' });
  const res3 = store.commitEdits(slug, { baseId: 'v3', markdown: up3.markdown, note: up3.note });
  assert.equal(res3.version.id, 'v4');
  assert.deepEqual(res3.pruned, ['v2']);
  assert.deepEqual(res3.doc.versions.map((v) => v.id), ['v3', 'v4']);
});

test('commitEdits refuses a stale base, blank or identical markdown, bad notes and unknown docs', () => {
  const { store, slug } = storeFor();
  const md = store.getContent(slug).markdown;

  assert.throws(() => store.commitEdits(slug, {}), rejected(400, 'invalid_version'));
  assert.throws(() => store.commitEdits(slug, { baseId: 'v9', markdown: `${md}x` }), rejected(409, 'version_conflict'));
  assert.throws(() => store.commitEdits(slug, { baseId: 'v1', markdown: '   \n' }), rejected(400, 'invalid_markdown'));
  assert.throws(() => store.commitEdits(slug, { baseId: 'v1', markdown: md }), rejected(422, 'cannot_commit'));
  assert.throws(() => store.commitEdits(slug, { baseId: 'v1', markdown: `${md}x`, note: 5 }), rejected(400, 'invalid_note'));
  assert.throws(() => store.commitEdits(slug, { baseId: 'v1', markdown: 'x'.repeat(256_001) }), rejected(422, 'cannot_commit'));
  assert.throws(() => store.commitEdits('nope', { baseId: 'v1', markdown: `${md}x` }), rejected(404, 'doc_not_found'));
  assert.equal(store.getDoc(slug).versions.length, 1);
  assert.equal(store.getContent(slug).markdown, md);

  // A long note is cut to the history note limit with an ellipsis.
  const res = store.commitEdits(slug, { baseId: 'v1', markdown: `${md}\nExtra.\n`, note: 'n'.repeat(310) });
  assert.equal(res.version.id, 'v2');
  assert.equal(res.version.note.length, 300);
  assert.ok(res.version.note.endsWith('…'));
  // Without a note the version has none.
  const draft = `${md}\nExtra.\n`;
  const up = store.previewEdit(slug, { markdown: draft, kind: 'update', ...spanOf(draft, 'Extra.'), text: 'Extra line.' });
  const res2 = store.commitEdits(slug, { baseId: 'v2', markdown: up.markdown });
  assert.equal(res2.version.id, 'v3');
  assert.equal(res2.version.note, null);
});
