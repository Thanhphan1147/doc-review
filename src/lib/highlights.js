import { flattenSections } from './format.js';

/**
 * Paint the saved notes of the viewed version with the CSS Custom Highlight
 * API: range notes in the accent tint, section notes in amber.
 */
export function applyHighlights(map, annotations, content) {
  if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight !== 'function') return;
  const sections = new Map(flattenSections(content.sections).map((s) => [s.id, s]));
  const textRanges = [];
  const sectionRanges = [];

  for (const a of annotations) {
    let range = null;
    if (a.kind === 'section') {
      const bounds = a.sectionId && sections.has(a.sectionId) ? map.sectionBounds(a.sectionId) : null;
      if (bounds) range = map.rangeFromOffsets(bounds.start, bounds.end);
      else if (Number.isInteger(a.start) && Number.isInteger(a.end)) range = map.rangeFromOffsets(a.start, a.end);
    } else if (Number.isInteger(a.start) && Number.isInteger(a.end)) {
      range = map.rangeFromOffsets(a.start, a.end);
    }
    if (range) (a.kind === 'section' ? sectionRanges : textRanges).push(range);
  }

  CSS.highlights.set('annot-text', new Highlight(...textRanges));
  CSS.highlights.set('annot-section', new Highlight(...sectionRanges));
}

export function clearAnnotationHighlights() {
  if (typeof CSS === 'undefined' || !CSS.highlights) return;
  CSS.highlights.delete('annot-text');
  CSS.highlights.delete('annot-section');
}
