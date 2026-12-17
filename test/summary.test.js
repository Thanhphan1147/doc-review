import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, HttpError } from '../server/store.js';
import { renderMarkdown } from '../server/markdown.js';

function fixture(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-summary-'));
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

const readMeta = (dataDir, slug) => JSON.parse(fs.readFileSync(path.join(dataDir, slug, 'meta.json'), 'utf8'));

test('every version carries a summary and the list and metadata match the rendered content', () => {
  const { store, dataDir } = storeFor({});
  const markdown = '# Roadmap\n\nOne two three.\n\n## Part\n\nFour five.\n';
  store.createDocument({ filename: 'roadmap.md', markdown });
  const parsed1 = renderMarkdown(markdown, { omitTitle: true });
  const v1 = readMeta(dataDir, 'roadmap').versions[0];
  assert.deepEqual(v1.summary, {
    title: 'Roadmap',
    words: parsed1.words,
    sectionCount: 1,
  });

  const listed = store.listDocs().find((d) => d.slug === 'roadmap');
  const content = store.getContent('roadmap');
  assert.equal(listed.title, content.title);
  assert.equal(listed.words, content.words);
  assert.equal(listed.sectionCount, 1);
  assert.equal(store.getDoc('roadmap').title, content.title);

  const markdown2 = '# Roadmap\n\nOne two three.\n\n## Part\n\nFour five six.\n\n## Next\n\nSeven.\n';
  store.registerVersion('roadmap', { baseId: 'v1', markdown: markdown2 });
  const parsed2 = renderMarkdown(markdown2, { omitTitle: true });
  const v2 = readMeta(dataDir, 'roadmap').versions.find((v) => v.id === 'v2');
  assert.deepEqual(v2.summary, { title: 'Roadmap', words: parsed2.words, sectionCount: 2 });
  assert.equal(store.listDocs().find((d) => d.slug === 'roadmap').sectionCount, 2);
});

test('init fills missing summaries for an older store', () => {
  const { store, docsDir, dataDir, slug } = storeFor();
  const file = path.join(dataDir, slug, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete meta.versions[0].summary;
  fs.writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);
  assert.equal(readMeta(dataDir, slug).versions[0].summary, undefined);

  const fresh = createStore({ docsDir, dataDir });
  fresh.init();
  const parsed = renderMarkdown(DOC, { omitTitle: true });
  assert.deepEqual(readMeta(dataDir, slug).versions[0].summary, {
    title: 'Quarter notes',
    words: parsed.words,
    sectionCount: 1,
  });
  assert.equal(fresh.listDocs().find((d) => d.slug === slug).words, parsed.words);
});

test('the list and metadata read from the summary, not from the markdown snapshot', () => {
  const { store, dataDir, slug } = storeFor();
  fs.rmSync(path.join(dataDir, slug, 'versions', 'v1.md'));
  const listed = store.listDocs().find((d) => d.slug === slug);
  assert.equal(listed.title, 'Quarter notes');
  assert.equal(listed.sectionCount, 1);
  assert.equal(store.getDoc(slug).title, 'Quarter notes');
  assert.throws(() => store.getContent(slug), (e) => e instanceof HttpError && e.code === 'version_missing');
});

test('rendered content is cached per version and stays right across rollback and deletes', () => {
  const { store, slug } = storeFor();
  const first = store.getContent(slug);
  assert.deepEqual(store.getContent(slug), first);

  store.registerVersion(slug, { baseId: 'v1', markdown: '# Quarter notes\n\nChanged body.\n' });
  const v2 = store.getContent(slug);
  assert.equal(v2.versionId, 'v2');
  assert.match(v2.html, /Changed body/);
  assert.equal(store.getContent(slug, 'v1').versionId, 'v1');

  store.rollback(slug, { versionId: 'v2', toVersionId: 'v1', reason: 'Lost the plan.' });
  const head = store.getContent(slug);
  assert.equal(head.versionId, 'v1');
  assert.equal(head.isHead, true);
  assert.equal(head.title, 'Quarter notes');

  store.deleteVersion(slug, 'v2');
  assert.throws(() => store.getContent(slug, 'v2'), (e) => e instanceof HttpError && e.status === 404);
  assert.equal(store.getContent(slug).versionId, 'v1');
});
