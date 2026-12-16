import { flattenSections } from './format.js';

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
    sectionBounds: (id) => boundsById.get(id) ?? null,

    rangeFromOffsets(start, end) {
      if (!segments.length) return null;
      const s0 = Math.min(Math.max(start, 0), total);
      const e0 = Math.min(Math.max(end, 0), total);
      if (e0 <= s0) return null;
      const s = segmentAt(s0);
      const e = segmentForEnd(e0);
      const range = document.createRange();
      try {
        range.setStart(s.node, s0 - s.start);
        range.setEnd(e.node, e0 - e.start);
      } catch {
        return null;
      }
      return range;
    },

    /** Caret at a viewport point (x, y) resolved to a document text offset. */
    caretAt(x, y, rootEl) {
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
      const n = normalizeCaret(node, offset);
      if (!n) return null;
      const seg = byNode.get(n.node);
      if (!seg) return null;
      return { node: n.node, offset: seg.start + n.offset };
    },
  };
}
