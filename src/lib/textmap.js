import { flattenSections } from './format.js';

/**
 * Each section's own content span: the blocks below its heading and before its
 * first child heading (or the end of the section when it has no children).
 * Update mode clamps a swipe to one of these, so an update touches one heading
 * or one section's own text — never a sub-section.
 */
export function sectionContentRanges(sections, blocks) {
  const ranges = [];
  for (const section of flattenSections(sections)) {
    const limit = section.children?.length
      ? Math.min(...section.children.map((c) => c.startLine))
      : section.endLine;
    const own = blocks.filter((b) => b.start != null && b.startLine > section.startLine && b.startLine < limit);
    if (own.length) {
      ranges.push({ sectionId: section.id, start: own[0].start, end: own[own.length - 1].end });
    }
  }
  return ranges;
}

function firstTextIn(node) {
  if (node.nodeType === 3) return node;
  for (let c = node.firstChild; c; c = c.nextSibling) {
    const t = firstTextIn(c);
    if (t) return t;
  }
  return null;
}

function lastTextIn(node) {
  if (node.nodeType === 3) return node;
  for (let c = node.lastChild; c; c = c.previousSibling) {
    const t = lastTextIn(c);
    if (t) return t;
  }
  return null;
}

/** A caret reported on an element is resolved to the nearest text node around it. */
function normalizeCaret(node, offset) {
  if (!node) return null;
  if (node.nodeType === 3) return { node, offset: Math.min(Math.max(offset, 0), node.nodeValue.length) };
  if (node.nodeType !== 1) return null;
  const children = node.childNodes;
  if (!children.length) return null;
  const off = Math.min(Math.max(offset, 0), children.length);
  if (off < children.length) {
    const t = firstTextIn(children[off]);
    if (t) return { node: t, offset: 0 };
    for (let i = off + 1; i < children.length; i++) {
      const tt = firstTextIn(children[i]);
      if (tt) return { node: tt, offset: 0 };
    }
  }
  for (let i = Math.min(off, children.length) - 1; i >= 0; i--) {
    const tt = lastTextIn(children[i]);
    if (tt) return { node: tt, offset: tt.nodeValue.length };
  }
  return null;
}

/**
 * A text map over exactly what the reader shows: the title heading (rendered in
 * the page header) followed by the article body. Offsets are stable for a
 * version because the rendered HTML is deterministic.
 *
 * Also indexes section spans in the same offset space, so highlights, tap
 * hit-testing and saved annotations all speak one coordinate system.
 */
export function createTextMap({ titleEl = null, articleEl, content }) {
  const segments = [];
  const byNode = new Map();
  let text = '';

  const addRoot = (root) => {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const value = n.nodeValue;
      if (!value) continue;
      // Every text node boundary is a hard break in the offset space: a heading
      // that ends in "notes" and a paragraph that starts "The review…" must
      // never read as one word ("notesThe") to word snapping or quotes.
      if (segments.length) text += '\n';
      const seg = { node: n, start: text.length, end: text.length + value.length };
      segments.push(seg);
      byNode.set(n, seg);
      text += value;
    }
  };
  addRoot(titleEl);
  addRoot(articleEl);
  const total = text.length;

  const boundsOf = (el) => {
    if (!el) return null;
    let first = null;
    let last = null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const seg = byNode.get(n);
      if (!seg) continue;
      if (!first) first = seg;
      last = seg;
    }
    return first ? { start: first.start, end: last.end } : null;
  };

  // Top-level article blocks: source start line plus their text span.
  const blocks = [];
  for (const el of articleEl.children) {
    const line = el.dataset ? el.dataset.line : null;
    if (!line) continue;
    const startLine = Number(line.split('-')[0]);
    if (!Number.isFinite(startLine)) continue;
    const b = boundsOf(el);
    blocks.push({ startLine, start: b ? b.start : null, end: b ? b.end : null });
  }

  const boundsById = new Map();
  for (const section of flattenSections(content.sections)) {
    if (section.isTitle) {
      boundsById.set(section.id, { start: 0, end: total });
      continue;
    }
    let first = null;
    let last = null;
    for (const b of blocks) {
      if (b.start == null) continue;
      if (b.startLine >= section.startLine && b.startLine < section.endLine) {
        if (!first) first = b;
        last = b;
      }
    }
    if (first) boundsById.set(section.id, { start: first.start, end: last.end });
  }

  // Every heading block with the section it opens. Delete mode expands a
  // selection that touches a heading to the whole section.
  const headings = [];
  for (const section of flattenSections(content.sections)) {
    if (section.isTitle) continue;
    const own = blocks.find((b) => b.start != null && b.startLine === section.startLine);
    const span = boundsById.get(section.id);
    if (!own || !span) continue;
    headings.push({
      sectionId: section.id,
      title: section.title,
      path: section.path,
      start: own.start,
      end: own.end,
      sectionStart: span.start,
      sectionEnd: span.end,
    });
  }

  // Each section's own content: the blocks below its heading and before its
  // first child heading (or the end of the section when it has no children).
  // Update mode clamps a swipe to one of these, so an update touches one
  // heading or one section's own text — never a sub-section.
  const contentRanges = sectionContentRanges(content.sections, blocks);

  const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre, dt, dd, figcaption';

  // Editable text for a selection (Update mode prefill): the selected text
  // without the synthetic "\\n" separators the offset space puts between text
  // nodes, so inline formatting does not show up as line breaks in the editor.
  // Separate blocks are joined with a blank line (list items with one newline).
  const editText = (start, end) => {
    const s0 = Math.min(Math.max(start, 0), total);
    const e0 = Math.min(Math.max(end, 0), total);
    if (e0 <= s0) return '';
    const blockOf = (node) => (node.parentElement ? node.parentElement.closest(BLOCK_SELECTOR) : null);
    let out = '';
    let prevBlock = null;
    let started = false;
    for (const seg of segments) {
      if (seg.end <= s0) continue;
      if (seg.start >= e0) break;
      const a = Math.max(s0, seg.start) - seg.start;
      const b = Math.min(e0, seg.end) - seg.start;
      if (b <= a) continue;
      const blk = blockOf(seg.node);
      if (started && blk !== prevBlock) {
        const sameList =
          prevBlock && blk && prevBlock.tagName === 'LI' && blk.tagName === 'LI' && prevBlock.parentElement === blk.parentElement;
        out += sameList ? '\n' : '\n\n';
      }
      out += seg.node.nodeValue.slice(a, b);
      prevBlock = blk;
      started = true;
    }
    return out;
  };

  const segmentIndexAt = (offset) => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offset < segments[mid].end) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };

  const segmentAt = (offset) => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offset < segments[mid].end) hi = mid;
      else lo = mid + 1;
    }
    return segments[lo];
  };

  const segmentForEnd = (offset) => {
    const target = offset - 1;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (target < segments[mid].end) hi = mid;
      else lo = mid + 1;
    }
    return segments[lo];
  };

  return {
    text,
    total,
    segments,
    boundsById,
    boundsOf,
    headings,
    editText,
    sectionBounds: (id) => boundsById.get(id) ?? null,

    /** The section's own content span that contains `offset`, if any (update mode clamp). */
    contentAt(offset) {
      for (const r of contentRanges) if (offset >= r.start && offset <= r.end) return r;
      return null;
    },

    /**
     * Rectangles for a span of the offset space, taken text node by text node.
     * A single Range across blocks would stretch its first and last line to the
     * whole line box (a heading's line runs under its copy button, for one), so
     * each node contributes its own tightly-fitted fragments instead.
     */
    rectsForOffsets(start, end) {
      if (!segments.length) return [];
      const s0 = Math.min(Math.max(start, 0), total);
      const e0 = Math.min(Math.max(end, 0), total);
      if (e0 <= s0) return [];
      const out = [];
      for (let i = segmentIndexAt(s0); i < segments.length; i++) {
        const seg = segments[i];
        if (seg.start >= e0) break;
        const a = Math.max(s0, seg.start) - seg.start;
        const b = Math.min(e0, seg.end) - seg.start;
        if (b <= a) continue;
        const r = document.createRange();
        try {
          r.setStart(seg.node, a);
          r.setEnd(seg.node, b);
        } catch {
          continue;
        }
        for (const rect of r.getClientRects()) {
          if (rect.width >= 0.5 && rect.height >= 0.5) out.push(rect);
        }
      }
      return out;
    },

    rangeFromOffsets(start, end) {
      if (!segments.length) return null;
      const s0 = Math.min(Math.max(start, 0), total);
      const e0 = Math.min(Math.max(end, 0), total);
      if (e0 <= s0) return null;
      const s = segmentAt(s0);
      const e = segmentForEnd(e0);
      const range = document.createRange();
      try {
        range.setStart(s.node, Math.min(Math.max(s0 - s.start, 0), s.node.nodeValue.length));
        range.setEnd(e.node, Math.min(Math.max(e0 - e.start, 0), e.node.nodeValue.length));
      } catch {
        return null;
      }
      return range;
    },

    /** Caret at a viewport point (x, y) resolved to a document text offset. */
    caretAt(x, y, rootEl) {
      return caretAtFromCaretApi(x, y, rootEl) ?? caretAtFromGeometry(x, y, rootEl);
    },
  };

  function mapped(node, offset) {
    const n = normalizeCaret(node, offset);
    if (!n) return null;
    const seg = byNode.get(n.node);
    if (!seg) return null;
    return { node: n.node, offset: seg.start + n.offset };
  }

  function caretAtFromCaretApi(x, y, rootEl) {
    let node = null;
    let offset = 0;
    if (typeof document.caretPositionFromPoint === 'function') {
      const pos = document.caretPositionFromPoint(x, y);
      if (!pos) return null;
      node = pos.offsetNode;
      offset = pos.offset;
    } else if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(x, y);
      if (!r) return null;
      node = r.startContainer;
      offset = r.startOffset;
    } else {
      return null;
    }
    if (!node) return null;
    const el = node.nodeType === 3 ? node.parentElement : node;
    if (!el || !rootEl.contains(el)) return null;
    return mapped(node, offset);
  }

  /**
   * Geometry-only caret: the block under the point, its line boxes, then a
   * binary search for the character nearest x. Needs no caret-from-point API,
   * so a swipe still finds text on browsers where that API is missing or
   * refuses to resolve into unselectable (user-select: none) text.
   */
  function caretAtFromGeometry(x, y, rootEl) {
    let el = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
    if (!el || !rootEl.contains(el)) return null;
    let block = el.closest ? el.closest(BLOCK_SELECTOR) : null;
    let segs = [];
    while (block && rootEl.contains(block)) {
      segs = segments.filter((s) => block.contains(s.node));
      if (segs.length) break;
      block = block.parentElement ? block.parentElement.closest(BLOCK_SELECTOR) : null;
    }
    if (!block || !segs.length) return null;

    // The line box (per segment) nearest to the point wins.
    let best = null;
    for (const s of segs) {
      const r = document.createRange();
      r.setStart(s.node, 0);
      r.setEnd(s.node, s.node.nodeValue.length);
      for (const box of r.getClientRects()) {
        if (box.width <= 0) continue;
        const d = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
        if (!best || d < best.d) best = { seg: s, box, d };
      }
    }
    if (!best || best.d > 48) return null;

    const { seg, box } = best;
    const len = seg.node.nodeValue.length;
    const charRect = (i) => {
      const r = document.createRange();
      r.setStart(seg.node, i);
      r.setEnd(seg.node, Math.min(i + 1, len));
      return r.getBoundingClientRect();
    };
    const cy = (rc) => (rc.top + rc.bottom) / 2;
    const cx = (rc) => (rc.left + rc.right) / 2;
    const lineCy = cy(box);
    const tol = Math.max(box.height, 8) / 2;

    // Smallest index in [0, len] where pred holds (binary search; chars run in
    // visual order, so lines ascend with the index).
    const first = (pred) => {
      let lo = 0;
      let hi = len;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pred(mid)) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };

    const a = first((i) => cy(charRect(i)) >= lineCy - tol);
    const b = first((i) => cy(charRect(i)) > lineCy + tol);
    if (a >= b) return null;

    let lo = a;
    let hi = b;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cx(charRect(mid)) < x) lo = mid + 1;
      else hi = mid;
    }
    const n = Math.min(Math.max(lo, a), b);
    return { node: seg.node, offset: seg.start + n };
  }
}
