import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUpdate, UpdateError, MAX_UPDATE_TEXT } from '../server/update.js';
import { textLayout } from '../server/deletion.js';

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

function upd(md, needle, text, occurrence = 0) {
  return applyUpdate(md, { ...spanOf(md, needle, occurrence), text });
}

function updSpan(md, fromNeedle, toNeedle, text) {
  const a = spanOf(md, fromNeedle);
  const b = spanOf(md, toNeedle);
  return applyUpdate(md, { start: a.start, end: b.end, text });
}

test('replaces a plain phrase inside a paragraph', () => {
  const md = '# Notes\n\nAlpha beta gamma.\n\nSecond paragraph.\n';
  const out = upd(md, 'beta', 'delta');
  assert.equal(out.markdown, '# Notes\n\nAlpha delta gamma.\n\nSecond paragraph.\n');
  assert.equal(out.quote, 'beta');
  assert.equal(out.text, 'delta');
});

test('replaces a whole paragraph and keeps a single blank line', () => {
  const md = '# T\n\nFirst para.\n\nSecond para here.\n\nThird para.\n';
  const out = upd(md, 'Second para here.', 'A **new** second paragraph.');
  assert.equal(out.markdown, '# T\n\nFirst para.\n\nA **new** second paragraph.\n\nThird para.\n');
});

test('a partial replacement inside bold keeps the markers balanced', () => {
  const md = '# T\n\nThis is **bold** text.\n';
  assert.equal(upd(md, 'bo', 'xx').markdown, '# T\n\nThis is **xxld** text.\n');
});

test('replacing a whole bold run drops its markers', () => {
  const md = '# T\n\nThis is **bold** text.\n';
  assert.equal(upd(md, 'bold', 'strong').markdown, '# T\n\nThis is strong text.\n');
});

test('inline code: whole span removes backticks, partial stays inside them', () => {
  const md = '# T\n\nRun `npm test` now.\n';
  assert.equal(upd(md, 'npm test', 'npm ci').markdown, '# T\n\nRun npm ci now.\n');
  assert.equal(upd(md, 'test', 'check').markdown, '# T\n\nRun `npm check` now.\n');
});

test('a whole link text replacement removes the [text](url) construct', () => {
  const md = '# T\n\nSee [the guide](https://example.com) for more.\n';
  assert.equal(upd(md, 'the guide', 'our docs').markdown, '# T\n\nSee our docs for more.\n');
});

test('replaces text inside a list item and keeps the marker and other items', () => {
  const md = '# T\n\n- Alpha item\n- Beta item\n- Gamma item\n';
  assert.equal(upd(md, 'Beta item', 'Delta item').markdown, '# T\n\n- Alpha item\n- Delta item\n- Gamma item\n');
});

test('renames ATX and setext headings without touching their syntax', () => {
  const atx = '# T\n\n## Plan\n\nBody stays.\n';
  assert.equal(upd(atx, 'Plan', 'Approach').markdown, '# T\n\n## Approach\n\nBody stays.\n');
  const setext = '# T\n\nVersioning\n----------\n\nBody stays.\n';
  assert.equal(upd(setext, 'Versioning', 'Releases').markdown, '# T\n\nReleases\n----------\n\nBody stays.\n');
});

test('replaces inside a fenced code block without touching the fence', () => {
  const md = '# T\n\n```js\nconst beta = 2;\n```\n';
  assert.equal(upd(md, 'beta', 'gamma').markdown, '# T\n\n```js\nconst gamma = 2;\n```\n');
});

test('partial blockquote replacement keeps the quote marker', () => {
  const md = '# T\n\n> Quoted line here.\n\nAfter.\n';
  assert.equal(upd(md, 'line', 'text').markdown, '# T\n\n> Quoted text here.\n\nAfter.\n');
});

test('a replacement written across source lines keeps the newlines', () => {
  const md = '# T\n\nThis paragraph is written\nacross two source lines.\n';
  assert.equal(upd(md, 'written\nacross', 'wrapped\nwith care').markdown, '# T\n\nThis paragraph is wrapped\nwith care two source lines.\n');
});

test('a selection spanning blocks is replaced across the whole span', () => {
  const md = '# T\n\nPara one.\n\nPara two.\n\nPara three.\n';
  const out = updSpan(md, 'one.', 'two.', 'one. Merged two.');
  assert.equal(out.markdown, '# T\n\nPara one. Merged two.\n\nPara three.\n');
});

test('a selection spanning a paragraph and the next heading replaces both', () => {
  const md = '# T\n\nIntro text.\n\n## Plan\n\nBody.\n\n## After\n\nKeep.\n';
  const out = updSpan(md, 'text.', 'Plan', 'text.\n\n## Approach');
  assert.equal(out.markdown, '# T\n\nIntro text.\n\n## Approach\n\nBody.\n\n## After\n\nKeep.\n');
});

test('multi-line replacement inside a paragraph becomes a soft break', () => {
  const md = '# T\n\nAlpha beta gamma.\n';
  assert.equal(upd(md, 'beta', 'first\nsecond').markdown, '# T\n\nAlpha first\nsecond gamma.\n');
});

test('the title cannot be replaced', () => {
  const md = '# Release notes\n\nBody text.\n';
  assert.throws(
    () => applyUpdate(md, { start: 0, end: 7, text: 'X' }),
    (err) => err instanceof UpdateError && /title/.test(err.message),
  );
});

test('refuses empty replacement, missing text, unchanged text and too-long text', () => {
  const md = '# T\n\nBody text.\n';
  assert.throws(() => applyUpdate(md, { ...spanOf(md, 'Body'), text: '   ' }), /empty/);
  assert.throws(() => applyUpdate(md, { ...spanOf(md, 'Body'), text: 42 }), /must be text/);
  assert.throws(() => applyUpdate(md, { ...spanOf(md, 'Body'), text: 'Body' }), /did not change/);
  assert.throws(
    () => applyUpdate(md, { ...spanOf(md, 'Body'), text: 'x'.repeat(MAX_UPDATE_TEXT + 1) }),
    /too long/,
  );
});

test('invalid offsets are refused', () => {
  const md = '# T\n\nBody.\n';
  assert.throws(() => applyUpdate(md, { start: 5, end: 5, text: 'x' }), UpdateError);
  assert.throws(() => applyUpdate(md, { start: 'a', end: 3, text: 'x' }), UpdateError);
  assert.throws(() => applyUpdate(md, { start: -1, end: 3, text: 'x' }), UpdateError);
});

test('refuses a replacement that starts inside formatted text and reaches beyond it', () => {
  const md = '# T\n\nAlpha is **bold text** here.\n';
  assert.throws(
    () => upd(md, 'old text here', 'new'),
    (err) => err instanceof UpdateError && /starts inside formatted text/.test(err.message),
  );
});

test('refuses a replacement that ends inside formatted text that began before it', () => {
  const md = '# T\n\nAlpha is **bold text** here.\n';
  assert.throws(
    () => upd(md, 'is bold te', 'new'),
    (err) => err instanceof UpdateError && /ends inside formatted text/.test(err.message),
  );
});
