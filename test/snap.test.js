import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnnotationDraft, isWordChar, snapRange, snapWord } from '../src/lib/snap.js';

const TEXT = 'The quick brown fox';

test('isWordChar accepts letters, digits and in-word punctuation', () => {
  assert.equal(isWordChar('a'), true);
  assert.equal(isWordChar('é'), true);
  assert.equal(isWordChar('7'), true);
  assert.equal(isWordChar("'"), true);
  assert.equal(isWordChar('—'), false);
  assert.equal(isWordChar(' '), false);
  assert.equal(isWordChar(''), false);
});

test('a collapsed caret selects the word under it', () => {
  assert.deepEqual(snapRange(TEXT, 6, 6), { start: 4, end: 9 }); // inside "quick"
  assert.deepEqual(snapRange(TEXT, 4, 4), { start: 4, end: 9 }); // at its start
  assert.deepEqual(snapRange(TEXT, 9, 9), { start: 4, end: 9 }); // at its end
  assert.deepEqual(snapWord(TEXT, 1), { start: 0, end: 3 });
});

test('a collapsed caret picks the word it touches, else the next word in a gap', () => {
  assert.deepEqual(snapRange(TEXT, 3, 3), { start: 0, end: 3 }); // at the end of "The" → "The"
  assert.deepEqual(snapRange('one  two', 4, 4), { start: 5, end: 8 }); // inside a double space → "two"
  assert.deepEqual(snapRange(TEXT, 19, 19), { start: 16, end: 19 }); // after the end → "fox"
});

test('an expanded selection snaps to whole words and trims whitespace at its edges', () => {
  assert.deepEqual(snapRange(TEXT, 5, 14), { start: 4, end: 15 }); // inside quick → inside brown
  assert.deepEqual(snapRange(TEXT, 3, 11), { start: 4, end: 15 }); // starting in the gap leaves "The" out
  assert.deepEqual(snapRange(TEXT, 14, 5), { start: 4, end: 15 }); // backwards drags are the same range
  assert.deepEqual(snapRange(TEXT, 0, 9), { start: 0, end: 9 }); // "The quick"
});

test('snapping never leaves the bounds it is given (a heading)', () => {
  const text = 'Heading text\nbody words follow';
  // "Heading text" occupies [0, 12)
  assert.deepEqual(snapRange(text, 10, 999, 0, 12), { start: 8, end: 12 });
  assert.deepEqual(snapRange(text, 5, 5, 0, 12), { start: 0, end: 7 });
  assert.deepEqual(snapRange(text, 2, 11, 0, 12), { start: 0, end: 12 });
  assert.deepEqual(snapWord(text, 11, 0, 12), { start: 8, end: 12 });
});

test('hyphenated words and apostrophes stay one word', () => {
  const text = "the don't-stop list";
  assert.deepEqual(snapRange(text, 6, 6), { start: 4, end: 14 }); // "don't-stop"
  assert.deepEqual(snapRange(text, 1, 1), { start: 0, end: 3 });
});

test('punctuation-only selections fall back to a word near the focus', () => {
  const text = 'one — two';
  const r = snapRange(text, 4, 4);
  assert.deepEqual(r, { start: 6, end: 9 }); // the em dash gap → "two"
  assert.deepEqual(snapRange(text, 3, 5), { start: 6, end: 9 }); // a span covering only " —" → the next word
  assert.deepEqual(snapWord(text, 2), { start: 0, end: 3 }); // inside "one"
});

test('keeping edge punctuation (delete mode) keeps the sentence period the selection covers', () => {
  const text = 'Alpha beta. Next.';
  assert.deepEqual(snapRange(text, 0, 11), { start: 0, end: 10 }); // annotate drops "."
  assert.deepEqual(snapRange(text, 0, 11, 0, text.length, { keepPunctuation: true }), { start: 0, end: 11 });
  assert.deepEqual(snapRange(text, 2, 11, 0, text.length, { keepPunctuation: true }), { start: 0, end: 11 });
});

test('buildAnnotationDraft quotes the selected text and keeps 32 chars of context', () => {
  const text = `${'x'.repeat(40)}selected text${'y'.repeat(40)}`;
  const d = buildAnnotationDraft(text, { kind: 'range', start: 40, end: 53 });
  assert.equal(d.quote, 'selected text');
  assert.equal(d.prefix.length, 32);
  assert.equal(d.suffix.length, 32);
  assert.equal(d.start, 40);
  assert.equal(d.end, 53);
  assert.equal(d.kind, 'range');
  assert.equal(d.sectionId, null);
});

test('a section draft quotes the heading title and keeps the section span', () => {
  const text = 'Title body body body';
  const d = buildAnnotationDraft(text, { kind: 'section', sectionId: 'body', sectionTitle: 'Body', start: 0, end: 20 });
  assert.equal(d.quote, 'Body');
  assert.equal(d.kind, 'section');
  assert.equal(d.sectionId, 'body');
  assert.equal(d.start, 0);
  assert.equal(d.end, 20);
  assert.equal(d.prefix, '');
  assert.equal(d.suffix, '');
});

test('drafts clamp out-of-range offsets', () => {
  const d = buildAnnotationDraft('short text', { kind: 'range', start: -5, end: 999 });
  assert.equal(d.start, 0);
  assert.equal(d.end, 10);
  assert.equal(d.quote, 'short text');
});
