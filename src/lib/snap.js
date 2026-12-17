const WORD_CHAR = /[\p{L}\p{N}_'’-]/u;

export function isWordChar(ch) {
  return typeof ch === 'string' && ch !== '' && WORD_CHAR.test(ch);
}

/**
 * The word at (or ending at) a caret offset — or the next word when the caret
 * sits in a gap, and the previous word when there is nothing after it.
 * Stays inside [min, max).
 */
export function snapWord(text, offset, min = 0, max = text.length) {
  const at = Math.min(Math.max(offset, min), max);

  if (at < max && isWordChar(text[at])) {
    let s = at;
    let e = at;
    while (s > min && isWordChar(text[s - 1])) s--;
    while (e < max && isWordChar(text[e])) e++;
    return { start: s, end: e };
  }
  if (at > min && isWordChar(text[at - 1])) {
    let s = at;
    let e = at;
    while (s > min && isWordChar(text[s - 1])) s--;
    while (e < max && isWordChar(text[e])) e++;
    return { start: s, end: e };
  }

  let i = at;
  while (i < max && !isWordChar(text[i])) i++;
  if (i < max) {
    let e = i;
    while (e < max && isWordChar(text[e])) e++;
    return { start: i, end: e };
  }

  let j = at;
  while (j > min && !isWordChar(text[j - 1])) j--;
  if (j > min) {
    let s = j;
    while (s > min && isWordChar(text[s - 1])) s--;
    return { start: s, end: j };
  }
  return { start: at, end: at };
}

/**
 * Snap a raw anchor/focus pair to word boundaries inside text[min..max):
 * a collapsed caret picks the word under it, an expanded selection pulls in
 * partial words at both ends and drops leading/trailing non-word characters.
 * With `keepPunctuation` only whitespace is trimmed at the edges, so a
 * sentence-ending "." the finger covered stays in the selection (deletion).
 */
export function snapRange(text, anchor, focus, min = 0, max = text.length, { keepPunctuation = false } = {}) {
  const clamp = (v) => Math.min(Math.max(v, min), max);
  const a = clamp(Math.min(anchor, focus));
  const b = clamp(Math.max(anchor, focus));

  if (a === b) return snapWord(text, a, min, max);

  let s = a;
  let e = b;
  // Pull in a partial word only when the edge sits strictly inside one; an edge
  // in the gap after or before a word leaves that word alone.
  if (a > min && a < max && isWordChar(text[a - 1]) && isWordChar(text[a])) {
    while (s > min && isWordChar(text[s - 1])) s--;
  }
  if (b > min && b < max && isWordChar(text[b - 1]) && isWordChar(text[b])) {
    while (e < max && isWordChar(text[e])) e++;
  }
  if (keepPunctuation) {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
  } else {
    while (s < e && !isWordChar(text[s])) s++;
    while (e > s && !isWordChar(text[e - 1])) e--;
  }
  if (e <= s) return snapWord(text, b, min, max);
  return { start: s, end: e };
}

/**
 * Shape a finished selection into the payload an annotation is created from.
 * Range notes quote the selected text; section notes quote the heading and
 * keep the whole section's offsets as their span.
 */
export function buildAnnotationDraft(text, { kind, sectionId = null, sectionTitle = null, start, end }) {
  const s = Math.min(Math.max(start, 0), text.length);
  const e = Math.min(Math.max(end, s), text.length);
  const quote = kind === 'section' && sectionTitle ? sectionTitle : text.slice(s, e);
  return {
    kind,
    sectionId,
    start: s,
    end: e,
    quote: quote.slice(0, 4000),
    prefix: text.slice(Math.max(0, s - 32), s),
    suffix: text.slice(e, Math.min(text.length, e + 32)),
  };
}
