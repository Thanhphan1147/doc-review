import { textLayout, blockSpan, DeletionError } from './deletion.js';

/** A selection the server cannot turn into a clean markdown replacement. */
export class UpdateError extends Error {}

export const MAX_UPDATE_TEXT = 20_000;

/** Trim whitespace-only lines off a block's line range (lists carry trailing blank lines). */
function trimBlockLines(lines, startLine, endLine) {
  let s = startLine;
  let e = endLine;
  while (e > s + 1 && lines[e - 1].trim() === '') e--;
  while (s + 1 < e && lines[s].trim() === '') s++;
  return { startLine: s, endLine: e };
}

/** Keep a single blank line where replaced lines met their neighbours. */
function tidySeam(lines, at) {
  let i = Math.min(Math.max(at, 0), lines.length);
  while (i > 0 && i < lines.length && lines[i - 1].trim() === '' && lines[i].trim() === '') lines.splice(i, 1);
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
}

/**
 * Replace the text selected at [start, end) in the reader's offset space with
 * `text` (markdown, as typed by the reviewer) and return the new markdown.
 * A selection inside one block is aligned back to its source span so the
 * block's own syntax (heading `## `, list marker, quote marker, fences,
 * surrounding bold/code) survives; a selection spanning several blocks is
 * replaced across the whole span, joining whatever source sits on either side.
 */
export function applyUpdate(markdown, { start, end, text }) {
  const src = String(markdown).replace(/\r\n?/g, '\n');
  const { title, article, base, blocks } = textLayout(src);
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new UpdateError('An update needs integer start and end offsets.');
  }
  if (start < 0 || end <= start) throw new UpdateError('The selection is empty.');
  if (typeof text !== 'string') throw new UpdateError('The replacement text must be text.');
  const replacement = text.replace(/\r\n?/g, '\n');
  if (!replacement.trim()) {
    throw new UpdateError('The replacement text is empty — use Delete mode to remove a passage.');
  }
  if (replacement.length > MAX_UPDATE_TEXT) {
    throw new UpdateError(`The replacement text is too long (${MAX_UPDATE_TEXT} characters max).`);
  }
  if (start < base) {
    if (start < (title ? title.length : 0)) {
      throw new UpdateError("The document title can't be edited from the reader — edit the markdown instead.");
    }
    start = base;
  }
  const a = Math.max(0, start - base);
  const b = Math.min(article.length, end - base);
  if (b <= a) throw new UpdateError('The selection is not in the document text.');

  const touched = blocks.filter((bl) => bl.end > a && bl.start < b);
  if (!touched.length) throw new UpdateError('The selection is not in the document text.');

  const lines = src.split('\n');
  const parts = [];
  for (const bl of touched) {
    const { startLine, endLine } = trimBlockLines(lines, bl.startLine, bl.endLine);
    const S = lines.slice(startLine, endLine).join('\n');
    const R = article.slice(bl.start, bl.end);
    const selA = Math.max(0, Math.min(R.length, a - bl.start));
    const selB = Math.max(0, Math.min(R.length, b - bl.start));
    if (selB <= selA) continue;
    parts.push({ startLine, endLine, S, R, selA, selB });
  }
  if (!parts.length) throw new UpdateError('The selection is not in the document text.');

  const span = (S, R, a0, b0) => {
    try {
      return blockSpan(S, R, a0, b0);
    } catch (err) {
      if (err instanceof DeletionError) throw new UpdateError(err.message);
      throw err;
    }
  };

  const edits = [];
  if (parts.length === 1) {
    const p = parts[0];
    const hit = span(p.S, p.R, p.selA, p.selB);
    edits.push({
      startLine: p.startLine,
      endLine: p.endLine,
      text: p.S.slice(0, hit.start) + replacement + p.S.slice(hit.end),
    });
  } else {
    const first = parts[0];
    const last = parts[parts.length - 1];
    const head = span(first.S, first.R, first.selA, first.R.length);
    const tail = span(last.S, last.R, 0, last.selB);
    edits.push({
      startLine: first.startLine,
      endLine: last.endLine,
      text: first.S.slice(0, head.start) + replacement + last.S.slice(tail.end),
    });
  }

  edits.sort((x, y) => y.startLine - x.startLine);
  for (const e of edits) {
    const count = e.endLine - e.startLine;
    lines.splice(e.startLine, count, ...e.text.split('\n'));
    tidySeam(lines, e.startLine);
  }
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (!lines.length) throw new UpdateError('An update cannot leave the document empty.');
  const next = `${lines.join('\n')}\n`;
  if (next === (src.endsWith('\n') ? src : `${src}\n`)) {
    throw new UpdateError('The update did not change the text.');
  }
  return {
    markdown: next,
    quote: article.slice(a, b).replace(/\s+/g, ' ').trim(),
    start,
    end,
    text: replacement,
  };
}
