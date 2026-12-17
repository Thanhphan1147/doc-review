import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDeletion, DeletionError, textLayout } from '../server/deletion.js';

/**
 * Offsets of the visible characters of `needle` in the reader's offset space
 * (title first, then article text nodes joined by "\n" separators). Separators
 * are skipped when matching, like a swipe over the rendered text would.
 */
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

function del(md, needle, occurrence = 0) {
  return applyDeletion(md, spanOf(md, needle, occurrence));
}

function delSpan(md, fromNeedle, toNeedle) {
  const a = spanOf(md, fromNeedle);
  const b = spanOf(md, toNeedle);
  return applyDeletion(md, { start: a.start, end: b.end });
}

test('textLayout matches the reader offset space', () => {
  const md = '# Release notes\n\nAlpha **bold** beta.\n\n- one\n- two\n';
  const { title, article, base, blocks, total } = textLayout(md);
  assert.equal(title, 'Release notes');
  assert.equal(base, 'Release notes'.length + 1);
  assert.equal(total, base + article.length);
  // Text nodes are separated by "\n": "Alpha ", "bold", " beta.", the "\n"
  // between blocks, the list's own newlines, "one", "two".
  assert.ok(article.startsWith('Alpha \nbold\n beta.'));
  assert.ok(article.includes('one'));
  assert.ok(article.includes('two'));
  assert.deepEqual(
    blocks.map((b) => [b.startLine, b.endLine]),
    [[2, 3], [4, 6]],
  );
  assert.equal(article.slice(blocks[1].start, blocks[1].end).trim(), 'one\n\n\ntwo');
});

test('deletes a plain phrase inside a paragraph', () => {
  const md = '# Notes\n\nAlpha beta gamma.\n\nSecond paragraph.\n';
  const out = del(md, 'beta ');
  assert.equal(out.markdown, '# Notes\n\nAlpha gamma.\n\nSecond paragraph.\n');
  assert.equal(out.quote, 'beta');
});

test('deletes a whole paragraph and leaves a single blank line', () => {
  const md = '# T\n\nFirst para.\n\nSecond para here.\n\nThird para.\n';
  const out = del(md, 'Second para here.');
  assert.equal(out.markdown, '# T\n\nFirst para.\n\nThird para.\n');
});

test('partial selection inside bold keeps the markers balanced', () => {
  const md = '# T\n\nThis is **bold** text.\n';
  assert.equal(del(md, 'bo').markdown, '# T\n\nThis is **ld** text.\n');
});

test('whole bold run takes its ** markers with it', () => {
  const md = '# T\n\nThis is **bold** text.\n';
  assert.equal(del(md, 'bold').markdown, '# T\n\nThis is text.\n');
});

test('selection reaching from plain text across a formatted run', () => {
  const md = '# T\n\nKeep this and **drop this** part now.\n';
  const out = del(md, 'and drop this part');
  assert.equal(out.markdown, '# T\n\nKeep this now.\n');
  assert.equal(out.quote, 'and drop this part');
});

test('refuses a selection that starts inside formatted text and reaches beyond it', () => {
  const md = '# T\n\nAlpha is **bold text** here.\n';
  assert.throws(() => del(md, 'old text here'), (err) => err instanceof DeletionError && /starts inside formatted text/.test(err.message));
});

test('refuses a selection that ends inside formatted text that began before it', () => {
  const md = '# T\n\nAlpha is **bold text** here.\n';
  assert.throws(() => del(md, 'is bold te'), (err) => err instanceof DeletionError && /ends inside formatted text/.test(err.message));
});

test('inline code: whole span removes the backticks, partial stays inside them', () => {
  const md = '# T\n\nRun `npm test` now.\n';
  assert.equal(del(md, 'npm test').markdown, '# T\n\nRun now.\n');
  assert.equal(del(md, 'test').markdown, '# T\n\nRun `npm ` now.\n');
});

test('a whole link text removes the [text](url) construct', () => {
  const md = '# T\n\nSee [the guide](https://example.com) for more.\n';
  assert.equal(del(md, 'the guide').markdown, '# T\n\nSee for more.\n');
});

test('deleting one list item removes its line and keeps the others', () => {
  const md = '# T\n\n- Alpha item\n- Beta item\n- Gamma item\n';
  assert.equal(del(md, 'Beta item').markdown, '# T\n\n- Alpha item\n- Gamma item\n');
});

test('deleting every list item removes the list', () => {
  const md = '# T\n\nBefore.\n\n- one\n- two\n\nAfter.\n';
  const out = delSpan(md, 'one', 'two');
  assert.equal(out.markdown, '# T\n\nBefore.\n\nAfter.\n');
});

test('deletes a heading section (heading + child blocks) in one go', () => {
  const md = '# T\n\n## One\n\nFirst section text.\n\n### Child\n\nChild text.\n\n## Two\n\nSecond.\n';
  const out = delSpan(md, 'One', 'Child text.');
  assert.equal(out.markdown, '# T\n\n## Two\n\nSecond.\n');
});

test('deleting a heading removes its whole section, even from a partial heading selection', () => {
  const md = '# T\n\n## One\n\nFirst section text.\n\n### Child\n\nChild text.\n\n## Two\n\nSecond.\n';
  assert.equal(del(md, 'One').markdown, '# T\n\n## Two\n\nSecond.\n');
  assert.equal(del(md, 'On').markdown, '# T\n\n## Two\n\nSecond.\n');
});

test('deleting a setext heading removes its whole section', () => {
  const md = '# T\n\nVersioning\n----------\n\nVersions here.\n\n## After\n\nKeep.\n';
  assert.equal(del(md, 'Versioning').markdown, '# T\n\n## After\n\nKeep.\n');
});

test('a partial selection that leaves only punctuation drops the block (no leftover ".")', () => {
  const md = '# T\n\nAlpha beta.\n\nNext.\n';
  // Selecting "Alpha beta" without its period leaves "." in the source.
  assert.equal(del(md, 'Alpha beta').markdown, '# T\n\nNext.\n');
  assert.equal(del(md, 'Alpha beta.').markdown, '# T\n\nNext.\n');
});

test('partial first + whole middle + partial last block', () => {
  const md = '# T\n\nIntro one.\n\nDrop this whole paragraph.\n\nOutro tail.\n';
  const out = applyDeletion(md, { start: spanOf(md, 'one.').start, end: spanOf(md, 'Outro').end });
  assert.equal(out.markdown, '# T\n\nIntro\n\n tail.\n');
  assert.equal(out.quote, 'one. Drop this whole paragraph. Outro');
});

test('deletes inside a fenced code block without touching the fence', () => {
  const md = '# T\n\n```js\nconst beta = 2;\n```\n';
  assert.equal(del(md, 'beta').markdown, '# T\n\n```js\nconst = 2;\n```\n');
});

test('deleting a whole fenced code block removes the fence lines', () => {
  const md = '# T\n\nBefore.\n\n```js\nconst beta = 2;\n```\n\nAfter.\n';
  assert.equal(del(md, 'const beta = 2;').markdown, '# T\n\nBefore.\n\nAfter.\n');
});

test('partial blockquote deletion keeps the quote marker', () => {
  const md = '# T\n\n> Quoted line here.\n\nAfter.\n';
  assert.equal(del(md, 'line').markdown, '# T\n\n> Quoted here.\n\nAfter.\n');
});

test('a paragraph written across source lines', () => {
  const md = '# T\n\nThis paragraph is written\nacross two source lines.\n';
  assert.equal(del(md, 'written\nacross').markdown, '# T\n\nThis paragraph is two source lines.\n');
});

test('the title cannot be deleted', () => {
  const md = '# Release notes\n\nBody text.\n';
  assert.throws(() => applyDeletion(md, { start: 0, end: 7 }), (err) => err instanceof DeletionError && /title/.test(err.message));
});

test('a deletion cannot remove the whole document', () => {
  const md = 'Just a paragraph.\n';
  assert.throws(() => del(md, 'Just a paragraph.'), (err) => err instanceof DeletionError && /whole document/.test(err.message));
});

test('invalid offsets are refused', () => {
  const md = '# T\n\nBody.\n';
  assert.throws(() => applyDeletion(md, { start: 5, end: 5 }), DeletionError);
  assert.throws(() => applyDeletion(md, { start: 'a', end: 3 }), DeletionError);
  assert.throws(() => applyDeletion(md, { start: -1, end: 3 }), DeletionError);
});
