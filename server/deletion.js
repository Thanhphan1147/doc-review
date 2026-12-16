import { decodeHTML } from 'entities';
import { renderMarkdown, flattenSections } from './markdown.js';

/** A selection the server cannot turn into a clean markdown edit. */
export class DeletionError extends Error {}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * Text nodes of the rendered article, each tagged with the source lines of the
 * top-level block it sits in (`data-line` on depth-0 elements). This mirrors what
 * the reader's text map walks in the browser DOM: every text node, decoded, in
 * document order.
 */
function textNodesWithBlocks(html) {
  const nodes = [];
  let i = 0;
  let depth = 0;
  let block = null;

  const push = (raw) => {
    if (!raw) return;
    const text = decodeHTML(raw);
    if (text === '') return;
    nodes.push({ text, block });
  };

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      push(html.slice(i));
      break;
    }
    if (lt > i) push(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < html.length) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    const raw = html.slice(lt + 1, j);
    i = j + 1;
    if (!raw || raw.startsWith('!')) continue;
    const closing = raw.startsWith('/');
    const match = /^\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
    const tag = match ? match[1].toLowerCase() : '';
    if (closing) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) block = null;
      continue;
    }
    if (/\/\s*$/.test(raw) || VOID_TAGS.has(tag)) continue;
    if (depth === 0) {
      const m = /data-line="(\d+)-(\d+)"/.exec(raw);
      block = m ? { startLine: Number(m[1]), endLine: Number(m[2]) } : null;
    } else if (depth === 1 && block === null) {
      // `<pre>` wraps `<code data-line>` for fences: the anchor sits one level in.
      const m = /data-line="(\d+)-(\d+)"/.exec(raw);
      if (m) block = { startLine: Number(m[1]), endLine: Number(m[2]) };
    }
    depth++;
  }
  return nodes;
}

/**
 * The offset space the reader annotates in: the title heading's text, then the
 * article's text nodes each preceded by "\n". Returns the article-local text
 * plus the top-level blocks (source line range + local offset span) that carry
 * data-line anchors.
 */
export function textLayout(markdown) {
  const src = String(markdown).replace(/\r\n?/g, '\n');
  const parsed = renderMarkdown(src, { omitTitle: true });
  const title = parsed.title ? String(parsed.title) : '';
  const nodes = textNodesWithBlocks(parsed.html);

  let pos = 0;
  for (let k = 0; k < nodes.length; k++) {
    if (k > 0) pos += 1; // the reader joins text nodes with "\n"
    nodes[k].start = pos;
    pos += nodes[k].text.length;
    nodes[k].end = pos;
  }
  const article = nodes.map((n) => n.text).join('\n');
  const base = title ? title.length + 1 : 0;

  const blocks = [];
  for (const n of nodes) {
    if (!n.block) continue;
    const last = blocks[blocks.length - 1];
    if (last && last.startLine === n.block.startLine && last.endLine === n.block.endLine) {
      last.end = n.end;
    } else {
      blocks.push({ startLine: n.block.startLine, endLine: n.block.endLine, start: n.start, end: n.end });
    }
  }

  // Section roots keyed by the heading's first source line: deleting a heading
  // removes the whole section, so the line range of each heading is needed.
  const headings = new Map();
  for (const s of flattenSections(parsed.sections)) {
    if (s.isTitle) continue;
    headings.set(s.startLine, s);
  }

  return { title, article, base, blocks, headings, total: base + article.length };
}

/** LCS matches (pairs of indexes, ascending) between two strings, linear memory. */
function lcsMatches(A, B) {
  const out = [];
  const row = (a0, a1, b0, b1) => {
    const len = b1 - b0;
    let prev = new Int32Array(len + 1);
    for (let i = a0; i < a1; i++) {
      const cur = new Int32Array(len + 1);
      const ch = A[i];
      for (let j = 0; j < len; j++) {
        cur[j + 1] = ch === B[b0 + j] ? prev[j] + 1 : Math.max(prev[j + 1], cur[j]);
      }
      prev = cur;
    }
    return prev;
  };
  const rec = (a0, a1, b0, b1) => {
    if (a0 >= a1 || b0 >= b1) return;
    if (a1 - a0 === 1) {
      for (let j = b0; j < b1; j++) {
        if (B[j] === A[a0]) {
          out.push([a0, j]);
          return;
        }
      }
      return;
    }
    const mid = (a0 + a1) >> 1;
    const left = row(a0, mid, b0, b1);
    // right-to-left row for A[mid:a1] against B[b0:b1]
    const len = b1 - b0;
    let right = new Int32Array(len + 1);
    for (let i = a1 - 1; i >= mid; i--) {
      const cur = new Int32Array(len + 1);
      const ch = A[i];
      for (let j = len - 1; j >= 0; j--) {
        cur[j] = ch === B[b0 + j] ? right[j + 1] + 1 : Math.max(right[j], cur[j + 1]);
      }
      right = cur;
    }
    let best = -1;
    let split = b0;
    for (let j = 0; j <= len; j++) {
      const v = left[j] + right[j];
      if (v > best) {
        best = v;
        split = b0 + j;
      }
    }
    rec(a0, mid, b0, split);
    rec(mid, a1, split, b1);
  };
  rec(0, A.length, 0, B.length);
  return out;
}

/**
 * Character alignment between a block's markdown source (S) and its rendered
 * text (R). Returns the map R index → S index (-1 when the char is a separator
 * introduced by rendering) and the contiguous matched runs.
 */
export function alignRuns(S, R) {
  const n = S.length;
  const m = R.length;
  const mapR = new Int32Array(m).fill(-1);
  let p = 0;
  while (p < n && p < m && S[p] === R[p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && S[n - 1 - s] === R[m - 1 - s]) s++;
  for (let i = 0; i < p; i++) mapR[i] = i;
  for (let k = 0; k < s; k++) mapR[m - s + k] = n - s + k;

  const a0 = p;
  const a1 = n - s;
  const b0 = p;
  const b1 = m - s;
  if (a1 > a0 && b1 > b0) {
    const A = S.slice(a0, a1);
    const B = R.slice(b0, b1);
    if (A.length * B.length > 24_000_000) {
      throw new DeletionError('This passage is too irregular to edit automatically.');
    }
    for (const [i, j] of lcsMatches(A, B)) mapR[b0 + j] = a0 + i;
    // An LCS can match a character to a distant coincidence while the next
    // source character is the same (e.g. "the guid" + "e" far away). Prefer
    // continuing the previous match when the next source character allows it.
    const nextS = new Int32Array(m).fill(n + 1);
    for (let i = m - 1, nx = n + 1; i >= 0; i--) {
      nextS[i] = nx;
      if (mapR[i] >= 0) nx = mapR[i];
    }
    for (let i = 0, lastS = -1; i < m; i++) {
      if (mapR[i] < 0) continue;
      if (lastS >= 0 && mapR[i] !== lastS + 1) {
        const cand = lastS + 1;
        if (cand < n && S[cand] === R[i] && cand < nextS[i]) mapR[i] = cand;
      }
      lastS = mapR[i];
    }
  }

  const runs = [];
  for (let i = 0; i < m; i++) {
    if (mapR[i] < 0) continue;
    const prev = runs[runs.length - 1];
    if (prev && prev.rEnd === i && prev.sEnd === mapR[i]) {
      prev.rEnd = i + 1;
      prev.sEnd = mapR[i] + 1;
    } else {
      runs.push({ rStart: i, rEnd: i + 1, sStart: mapR[i], sEnd: mapR[i] + 1 });
    }
  }
  return { mapR, runs };
}

/** Do the source gaps around a matched run form a formatting pair (`**`…`**`, `[`…`](url)`, `` ` ``…`` ` ``)? */
function isFormatPair(gapBefore, gapAfter) {
  const left = gapBefore.trim();
  const right = gapAfter.trim();
  if (!left || !right) return false;
  if (left === right && /^[*_~`]+$/.test(left)) return true;
  if ((left === '[' || left === '![') && right.startsWith(']')) return true;
  return false;
}

/**
 * Where in a block's source the selected rendered characters [a, b) live.
 * Whole formatting wrappers around a fully selected run come along; a selection
 * that starts or ends inside a wrapping run while reaching beyond it is refused
 * (it would leave unbalanced delimiters behind).
 */
export function blockSpan(S, R, a, b) {
  const { mapR, runs } = alignRuns(S, R);
  const fi = runs.findIndex((r) => r.rEnd > a && r.rStart < b);
  if (fi === -1) throw new DeletionError("That selection can't be located in the markdown.");
  let li = fi;
  while (li + 1 < runs.length && runs[li + 1].rStart < b) li++;
  const first = runs[fi];
  const last = runs[li];

  const gapBefore = (i) => S.slice(i > 0 ? runs[i - 1].sEnd : 0, runs[i].sStart);
  const gapAfter = (i) => S.slice(runs[i].sEnd, i + 1 < runs.length ? runs[i + 1].sStart : S.length);

  if (fi === li) {
    const whole = a <= first.rStart && b >= first.rEnd;
    if (whole) {
      const gL = gapBefore(fi);
      const gR = gapAfter(fi);
      if (isFormatPair(gL, gR)) return { start: first.sStart - gL.length, end: first.sEnd + gR.length };
      return { start: first.sStart, end: first.sEnd };
    }
    const s0 = a > first.rStart && mapR[a] >= 0 ? mapR[a] : first.sStart;
    const s1 = b < first.rEnd && mapR[b - 1] >= 0 ? mapR[b - 1] + 1 : first.sEnd;
    return { start: Math.min(s0, s1), end: Math.max(s0, s1) };
  }

  let s0;
  if (a <= first.rStart) {
    s0 = first.sStart;
    if (isFormatPair(gapBefore(fi), gapAfter(fi))) s0 = first.sStart - gapBefore(fi).length;
  } else {
    if (isFormatPair(gapBefore(fi), gapAfter(fi))) {
      throw new DeletionError('The selection starts inside formatted text — select the whole phrase, or plain text at the edge.');
    }
    s0 = mapR[a] >= 0 ? mapR[a] : first.sStart;
  }

  let s1;
  if (b >= last.rEnd) {
    s1 = last.sEnd;
    if (isFormatPair(gapBefore(li), gapAfter(li))) s1 = last.sEnd + gapAfter(li).length;
  } else {
    if (isFormatPair(gapBefore(li), gapAfter(li))) {
      throw new DeletionError('The selection ends inside formatted text — select the whole phrase, or plain text at the edge.');
    }
    s1 = mapR[b - 1] >= 0 ? mapR[b - 1] + 1 : last.sEnd;
  }
  if (s1 <= s0) throw new DeletionError("That selection can't be located in the markdown.");
  return { start: s0, end: s1 };
}

/** Does a block still hold words or numbers, or only leftover punctuation/markers? */
function hasContent(text) {
  for (const line of text.split('\n')) {
    const stripped = line.replace(/^\s*(?:[-*+]|\d+[.)]|>)\s*/, '');
    if (/[\p{L}\p{N}]/u.test(stripped)) return true;
  }
  return false;
}

/** Drop list/quote markers a partial edit left empty and trim stray edge whitespace. */
function tidyEditedBlock(text) {
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      out.push(line);
      continue;
    }
    if (fenced) {
      out.push(line);
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s*$/.test(line)) continue;
    if (/^\s*>\s*$/.test(line)) continue;
    out.push(line.replace(/[ \t]+$/, ''));
  }
  while (out.length && out[0].trim() === '') out.shift();
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

/** Keep a single blank line where deleted lines met their neighbours. */
function tidySeam(lines, at) {
  let i = Math.min(Math.max(at, 0), lines.length);
  while (i > 0 && i < lines.length && lines[i - 1].trim() === '' && lines[i].trim() === '') lines.splice(i, 1);
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
}

/**
 * Remove the text selected at [start, end) in the reader's offset space from a
 * markdown document and return the new markdown. Blocks that are fully covered
 * lose their source lines; partial blocks are edited through the character
 * alignment between rendered text and source.
 */
export function applyDeletion(markdown, { start, end }) {
  const src = String(markdown).replace(/\r\n?/g, '\n');
  const { title, article, base, blocks, headings } = textLayout(src);
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new DeletionError('A deletion needs integer start and end offsets.');
  }
  if (start < 0 || end <= start) throw new DeletionError('The selection is empty.');
  if (start < base) {
    if (start < (title ? title.length : 0)) {
      throw new DeletionError("The document title can't be edited from the reader — edit the markdown instead.");
    }
    start = base;
  }
  const a = Math.max(0, start - base);
  const b = Math.min(article.length, end - base);
  if (b <= a) throw new DeletionError('The selection is not in the document text.');

  const touched = blocks.filter((bl) => bl.end > a && bl.start < b);
  if (!touched.length) throw new DeletionError('The selection is not in the document text.');

  // Deleting a section heading deletes the whole section it opens (heading plus
  // everything under it, sub-headings included), even when only part of the
  // heading text was in the selection.
  const expanded = [];
  for (const bl of touched) {
    const sec = headings.get(bl.startLine);
    if (sec) expanded.push(sec);
  }
  const inExpanded = (bl) => expanded.some((sec) => bl.startLine >= sec.startLine && bl.startLine < sec.endLine);
  const targets = blocks.filter((bl) => (bl.end > a && bl.start < b) || inExpanded(bl));

  const lines = src.split('\n');
  const edits = [];
  for (const bl of targets) {
    if (inExpanded(bl)) {
      let startLine = bl.startLine;
      let endLine = bl.endLine;
      while (endLine > startLine + 1 && lines[endLine - 1].trim() === '') endLine--;
      while (startLine + 1 < endLine && lines[startLine].trim() === '') startLine++;
      edits.push({ startLine, endLine });
      continue;
    }
    // A block's map can carry its trailing blank lines (lists do): leave those
    // in place so a partial edit does not glue the block to what follows.
    let startLine = bl.startLine;
    let endLine = bl.endLine;
    while (endLine > startLine + 1 && lines[endLine - 1].trim() === '') endLine--;
    while (startLine + 1 < endLine && lines[startLine].trim() === '') startLine++;

    const R = article.slice(bl.start, bl.end);
    const selA = Math.max(0, Math.min(R.length, a - bl.start));
    const selB = Math.max(0, Math.min(R.length, b - bl.start));
    if (selB <= selA) continue;
    // Whitespace-only text nodes inside a block (e.g. the newlines a fence or
    // list carries) are not visible text: a selection covering the block's
    // visible characters counts as covering the whole block.
    const trimStart = R.trimStart().length === 0 ? R.length : R.length - R.trimStart().length;
    const trimEnd = R.trimEnd().length;
    if (selA <= trimStart && selB >= trimEnd) {
      edits.push({ startLine, endLine });
      continue;
    }
    const S = lines.slice(startLine, endLine).join('\n');
    const span = blockSpan(S, R, selA, selB);
    const s0 = span.start;
    let s1 = span.end;
    // A word removed from between two spaces ("is **bold** text") leaves "is  text"; take one space with it.
    const space = (ch) => ch === ' ' || ch === '\t';
    if (s0 > 0 && s1 < S.length && space(S[s0 - 1]) && space(S[s1])) s1 += 1;
    const next = tidyEditedBlock(S.slice(0, s0) + S.slice(s1));
    // A partial edit that leaves only punctuation or markers behind (".") is
    // not worth keeping: drop the block like a fully covered one.
    if (!next.trim() || !hasContent(next)) edits.push({ startLine, endLine });
    else edits.push({ startLine, endLine, text: next });
  }
  if (!edits.length) throw new DeletionError('The selection removed nothing.');

  edits.sort((x, y) => y.startLine - x.startLine);
  for (const e of edits) {
    const count = e.endLine - e.startLine;
    if (e.text !== undefined) lines.splice(e.startLine, count, ...e.text.split('\n'));
    else lines.splice(e.startLine, count);
    tidySeam(lines, e.startLine);
  }

  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (!lines.length) throw new DeletionError('A deletion cannot remove the whole document.');
  return {
    markdown: `${lines.join('\n')}\n`,
    quote: article.slice(a, b).replace(/\s+/g, ' ').trim(),
    start,
    end,
  };
}
