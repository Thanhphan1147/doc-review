export const nf = new Intl.NumberFormat('en');

export function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${fmtDate(iso)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export function flattenSections(tree, out = []) {
  for (const s of tree ?? []) {
    out.push(s);
    flattenSections(s.children ?? [], out);
  }
  return out;
}

export const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function docUrl(slug, version) {
  const base = `/doc/${encodeURIComponent(slug)}`;
  return version && !version.isHead ? `${base}?v=${encodeURIComponent(version.id)}` : base;
}

export function scrollToSection(id) {
  const target = document.getElementById(`sec-${id}`);
  if (target) target.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
}

/** Collapse whitespace and cut to `max` characters with an ellipsis. */
export function truncate(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
