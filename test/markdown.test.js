import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, flattenSections, findSection, sectionSource, slugify } from '../server/markdown.js';

const SAMPLE = `---
title: Ignored title
owner: tphan
---

# Working title

Intro paragraph.

## First section

Some text.

### Nested one

Nested body.

### Nested two

More body.

## Second section

\`\`\`bash
# Not a heading
echo "still code"
\`\`\`

Setext heading
--------------

Body under setext.

## First section

Duplicate title body.
`;

test('leading H1 becomes the title section spanning the whole document', () => {
  const r = renderMarkdown(SAMPLE);
  assert.equal(r.title, 'Working title');
  assert.equal(r.titleSection.startLine, 5);
  assert.equal(r.titleSection.endLine, r.lineCount);
  assert.equal(r.sections.length, 1);
  assert.equal(r.sections[0].isTitle, true);
});

test('sections nest by heading level and end before the next same-or-higher heading', () => {
  const r = renderMarkdown(SAMPLE);
  const flat = flattenSections(r.sections);
  const byId = Object.fromEntries(flat.map((s) => [s.id, s]));

  const title = byId['working-title'];
  assert.equal(title.children.map((c) => c.id).join(','), 'first-section,second-section,setext-heading,first-section-2');

  const first = byId['first-section'];
  assert.equal(first.children.map((c) => c.id).join(','), 'nested-one,nested-two');
  assert.equal(first.parentId, 'working-title');
  assert.equal(first.startLine, 9);
  assert.equal(first.endLine, 21);

  const nestedOne = byId['nested-one'];
  assert.equal(nestedOne.level, 3);
  assert.equal(nestedOne.parentId, 'first-section');
  assert.deepEqual(nestedOne.path, ['Working title', 'First section', 'Nested one']);

  const second = byId['second-section'];
  assert.equal(second.startLine, 21);
  assert.equal(second.endLine, 28);
});

test('a heading inside a fenced code block is not a section', () => {
  const r = renderMarkdown(SAMPLE);
  const flat = flattenSections(r.sections);
  assert.equal(flat.some((s) => s.title === 'Not a heading'), false);
  assert.match(r.html, /# Not a heading/);
});

test('setext headings are sections, and a heading-like line is not', () => {
  const r = renderMarkdown(SAMPLE);
  const setext = flattenSections(r.sections).find((s) => s.title === 'Setext heading');
  assert.ok(setext);
  assert.equal(setext.level, 2);
  assert.equal(setext.startLine, 28);
});

test('duplicate heading titles get unique ids', () => {
  const r = renderMarkdown(SAMPLE);
  const ids = flattenSections(r.sections).map((s) => s.id);
  assert.equal(ids.includes('first-section'), true);
  assert.equal(ids.includes('first-section-2'), true);
});

test('front matter is blanked without shifting line numbers', () => {
  const r = renderMarkdown(SAMPLE);
  // Lines 0-3 are front matter, blanked; the H1 still sits on line 5, as in the source.
  assert.equal(r.titleSection.startLine, 5);
  assert.equal(r.lineCount, 37);
});

test('omitting the title keeps the html starting at the intro paragraph', () => {
  const r = renderMarkdown(SAMPLE);
  assert.equal(/<h1/.test(r.html), false);
  assert.match(r.html, /^<p data-line="7-8" data-section="working-title">Intro paragraph\.<\/p>/);
  assert.match(r.html, /<h2[^>]*id="sec-first-section"[^>]*>First section<\/h2>/);
});

test('keeping the title renders it as a heading with the anchor id', () => {
  const r = renderMarkdown(SAMPLE, { omitTitle: false });
  assert.match(r.html, /<h1[^>]*id="sec-working-title"[^>]*>Working title<\/h1>/);
});

test('top-level blocks carry source line ranges and their section id', () => {
  const r = renderMarkdown(SAMPLE);
  assert.match(r.html, /<pre><code data-line="23-27" data-section="second-section"/);
  assert.match(r.html, /<h3 data-line="13-14" data-section="nested-one" id="sec-nested-one">/);
});

test('a document without an H1 has no title section', () => {
  const r = renderMarkdown('## Only section\n\nBody.\n');
  assert.equal(r.title, null);
  assert.equal(r.titleSection, null);
  assert.equal(r.sections.length, 1);
  assert.equal(r.sections[0].id, 'only-section');
});

test('empty sections are allowed and end at the next heading', () => {
  const r = renderMarkdown('# T\n\n## Empty\n\n## Next\n\nBody.\n');
  const empty = findSection(r.sections, 'empty');
  assert.equal(empty.endLine, 4);
  assert.equal(sectionSource(r.markdown, empty).trimEnd(), '## Empty');
});

test('sectionSource returns the raw markdown of a section including children', () => {
  const r = renderMarkdown(SAMPLE);
  const first = findSection(r.sections, 'first-section');
  const src = sectionSource(r.markdown, first);
  assert.match(src, /^## First section/);
  assert.match(src, /### Nested two/);
  assert.match(src, /More body\./);
  assert.equal(src.includes('## Second section'), false);
});

test('tables are wrapped so they scroll inside their own frame', () => {
  const r = renderMarkdown('# T\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  assert.match(r.html, /<div class="table-wrap" data-line="2-5" data-section="t"><table>/);
  assert.match(r.html, /<\/table><\/div>/);
});

test('table data cells carry their column header as data-label for the stacked phone layout', () => {
  const r = renderMarkdown('# T\n\n| A | `B` |\n| --- | :---: |\n| 1 | 2 |\n| 3 | 4 |\n');
  assert.match(r.html, /<td data-label="A">1<\/td>/);
  assert.match(r.html, /<td style="text-align:center" data-label="B">2<\/td>/);
  assert.match(r.html, /<td data-label="A">3<\/td>/);
  assert.match(r.html, /<td style="text-align:center" data-label="B">4<\/td>/);
  assert.equal(/<th[^>]*data-label/.test(r.html), false);
});

test('an empty header column adds no label and empty cells stay empty', () => {
  const r = renderMarkdown('# T\n\n|  | B |\n| --- | --- |\n| 1 | 2 |\n');
  assert.match(r.html, /<td>1<\/td>/);
  assert.match(r.html, /<td data-label="B">2<\/td>/);
});

test('external links open in a new tab, anchors do not', () => {
  const r = renderMarkdown('[out](https://example.org) and [in](#section)');
  assert.match(r.html, /<a href="https:\/\/example\.org" target="_blank" rel="noopener noreferrer">/);
  assert.match(r.html, /<a href="#section">/);
});

test('slugify is stable and strips accents', () => {
  assert.equal(slugify('Release 0.4 — draft notes'), 'release-0-4-draft-notes');
  assert.equal(slugify('Café déjà vu'), 'cafe-deja-vu');
  assert.equal(slugify('???'), '');
});
