import { api, ApiError } from './api.js';

const navEl = document.getElementById('doc-nav');
const topbarEl = document.getElementById('topbar');
const sheetEl = document.getElementById('main');
const modalEl = document.getElementById('modal');
const toastEl = document.getElementById('toast');

const state = { docs: null, content: null };
let renderSeq = 0;
let toastTimer = null;

const icons = {
  back: '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const brandMark = '<svg class="brand-mark" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><rect x="3.6" y="2.2" width="12.8" height="15.6" rx="2.6" fill="none" stroke="#1b6c80" stroke-width="1.5"/><path d="M6.6 6.4h6.8M6.6 9.4h4.2" stroke="#5d5f60" stroke-width="1.4" stroke-linecap="round"/><path d="M6.6 12.6h6.8" stroke="#a86f0c" stroke-width="2.6" stroke-linecap="round" opacity="0.9"/></svg>';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf = new Intl.NumberFormat('en');

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${fmtDate(iso)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function flattenSections(tree, out = []) {
  for (const s of tree) {
    out.push(s);
    flattenSections(s.children, out);
  }
  return out;
}

function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 1800);
}

/* ---------- Routing ---------- */

function parseRoute() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(location.search);
  if (path === '/') return { name: 'list' };
  const m = /^\/doc\/([^/]+)$/.exec(path);
  if (m) return { name: 'doc', slug: decodeURIComponent(m[1]), version: params.get('v') || null };
  return { name: 'missing' };
}

function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', url);
  else history.pushState({}, '', url);
  render();
}

function docUrl(slug, version) {
  const base = `/doc/${encodeURIComponent(slug)}`;
  return version && !version.isHead ? `${base}?v=${encodeURIComponent(version.id)}` : base;
}

/* ---------- Chrome ---------- */

function renderNav(docs, activeSlug) {
  if (!docs) {
    navEl.innerHTML = '';
    return;
  }
  navEl.innerHTML =
    '<p class="nav-label">Documents</p>' +
    docs
      .map(
        (d) => `<a class="nav-item" href="/doc/${encodeURIComponent(d.slug)}" data-nav${
          d.slug === activeSlug ? ' aria-current="page"' : ''
        }><span class="nav-item-title">${esc(d.title)}</span><span class="nav-item-v">${esc(d.headVersionId)}</span></a>`,
      )
      .join('');
}

function listTopbar() {
  return `<a class="topbar-brand" href="/" data-nav aria-label="doc-review, all documents">${brandMark}<span>doc-review</span></a>
    <span class="crumbs"><span class="crumb-current">Documents</span></span>`;
}

function readerTopbar(title) {
  return `<a class="icon-btn topbar-back" href="/" data-nav aria-label="Back to documents">${icons.back}</a>
    <span class="topbar-doc-title">${esc(title)}</span>
    <span class="crumbs"><a class="crumb" href="/" data-nav>Documents</a><span class="crumb-sep">/</span><span class="crumb-current">${esc(title)}</span></span>
    <span class="topbar-actions"><button type="button" class="text-btn toc-toggle" data-action="open-toc" aria-haspopup="dialog">Contents</button></span>`;
}

/* ---------- States ---------- */

function skeletonList() {
  const row = `<div class="sk-row"><div class="sk-col"><div class="sk sk-line1"></div><div class="sk sk-line2"></div></div><div class="sk sk-meta"></div></div>`;
  return `<div class="page" aria-busy="true">
    <div class="page-head"><div><div class="sk sk-title"></div><div class="sk sk-sub"></div></div></div>
    <div class="sk-rows">${row}${row}${row}</div>
    <span class="sr-only">Loading documents</span>
  </div>`;
}

function skeletonReader() {
  const widths = [100, 96, 88, 100, 62, 0, 100, 92, 100, 74, 0, 100, 96, 58];
  const lines = widths
    .map((w) => (w === 0 ? '<div class="sk gap"></div>' : `<div class="sk" style="width:${w}%"></div>`))
    .join('');
  return `<div class="page reader" aria-busy="true">
    <div class="sk-reader-head"><div class="sk sk-reader-title"></div><div class="sk sk-reader-meta"></div></div>
    <div class="sk-reader-body">${lines}</div>
    <span class="sr-only">Loading document</span>
  </div>`;
}

function errorBlock(title, text, withRetry) {
  return `<div class="state-block" role="alert">
    <p class="state-title">${esc(title)}</p>
    <p class="state-text">${esc(text)}</p>
    ${withRetry ? '<div class="state-actions"><button type="button" class="btn-outline" data-action="retry">Retry</button></div>' : ''}
  </div>`;
}

function describeError(err) {
  if (err instanceof ApiError) {
    if (err.status === 0) return 'The server could not be reached. Check that it is running, then retry.';
    return err.message;
  }
  return 'Something went wrong while loading.';
}

/* ---------- Views ---------- */

function docRow(d) {
  return `<li><a class="doc-row" href="/doc/${encodeURIComponent(d.slug)}" data-nav>
    <span class="doc-row-main">
      <span class="doc-row-title">${esc(d.title)}</span>
      <span class="doc-row-sub">${d.sectionCount} section${d.sectionCount === 1 ? '' : 's'} · ${nf.format(d.words)} words</span>
    </span>
    <span class="doc-row-end">
      <span class="doc-row-v">${esc(d.headVersionId)}</span>
      <span class="doc-row-date">${fmtDate(d.updatedAt)}</span>
    </span>
  </a></li>`;
}

function recentRow(r) {
  const slug = encodeURIComponent(r.slug);
  const href = r.isHead ? `/doc/${slug}` : `/doc/${slug}?v=${encodeURIComponent(r.versionId)}`;
  const sub = [fmtDate(r.createdAt), r.note || null].filter(Boolean).join(' · ');
  return `<li><a class="recent-row" href="${href}" data-nav>
    <span class="recent-v">${esc(r.versionId)}</span>
    <span class="recent-main">
      <span class="recent-title">${esc(r.title)}</span>
      <span class="recent-sub">${esc(sub)}</span>
    </span>
  </a></li>`;
}

function tocHtml(items) {
  return `<ul class="toc-list">${items
    .map((s) => `<li><a class="toc-link" data-level="${s.level}" href="#sec-${esc(s.id)}">${esc(s.title)}</a></li>`)
    .join('')}</ul>`;
}

function docView(content) {
  const slug = encodeURIComponent(content.slug);
  const ts = content.titleSection;
  const titleAttrs = ts ? ` data-section="${esc(ts.id)}" data-line="${ts.startLine}-${ts.endLine}"` : '';
  const versions = content.versions
    .map((v) => {
      const current = v.id === content.versionId;
      return `<a class="version-link" href="${docUrl(content.slug, v)}" data-nav${current ? ' aria-current="true"' : ''}>${esc(v.id)}</a>`;
    })
    .join('');
  const tocItems = flattenSections(content.sections).filter((s) => !s.isTitle);
  const notice = content.isHead
    ? ''
    : `<p class="notice"><span>Viewing ${esc(content.versionId)}, an earlier version. Current is ${esc(content.headVersionId)}.</span><a href="/doc/${slug}" data-nav>Open ${esc(content.headVersionId)}</a></p>`;
  return `<div class="page reader">
    <header class="doc-head">
      <h1 class="doc-title"${titleAttrs}>${esc(content.title)}</h1>
      <div class="doc-meta">
        <nav class="versions" aria-label="Versions">${versions}</nav>
        <button type="button" class="text-btn" data-action="open-history" aria-haspopup="dialog">History ${icons.chevron}</button>
      </div>
    </header>
    ${notice}
    <div class="reader-grid">
      <article class="prose" id="doc-content" aria-label="${esc(content.title)}">${content.html}</article>
      <nav class="toc" aria-label="Contents">
        <p class="toc-title">Contents</p>
        ${tocItems.length ? tocHtml(tocItems) : '<p class="state-text">No sections.</p>'}
      </nav>
    </div>
  </div>`;
}

/* ---------- Modal ---------- */

function openModal(title, bodyHtml) {
  modalEl.innerHTML = `<div class="modal-head">
      <h2 class="modal-title" id="modal-title">${esc(title)}</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Close">${icons.close}</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>`;
  modalEl.showModal();
  const body = modalEl.querySelector('.modal-body');
  if (body) body.scrollTop = 0;
}

function openHistory() {
  const c = state.content;
  if (!c) return;
  const rows = [...c.versions]
    .reverse()
    .map((v) => {
      const current = v.id === c.versionId;
      const title = v.isHead ? 'Current version' : v.baseId ? `Generated from ${v.baseId}` : 'Initial import';
      const sub = [fmtDateTime(v.createdAt), v.note || null].filter(Boolean).join(' · ');
      const end = current
        ? '<span class="hist-end">Viewing</span>'
        : `<a class="hist-action" href="${docUrl(c.slug, v)}" data-nav>Open</a>`;
      return `<li class="hist-row">
        <span class="hist-v">${esc(v.id)}</span>
        <span class="hist-main">
          <span class="hist-title">${esc(title)}</span>
          <span class="hist-sub">${esc(sub)}</span>
        </span>
        ${end}
      </li>`;
    })
    .join('');
  openModal('History', `<ul class="hist-list">${rows}</ul>`);
}

function openToc() {
  const c = state.content;
  if (!c) return;
  const items = flattenSections(c.sections).filter((s) => !s.isTitle);
  openModal('Contents', items.length ? tocHtml(items) : '<p class="state-text">This document has no sections yet.</p>');
}

function jumpToSection(id) {
  if (modalEl.open) modalEl.close();
  const target = document.getElementById(id);
  if (target) target.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
}

/* ---------- Renderers ---------- */

async function renderListView(seq) {
  state.content = null;
  document.title = 'Documents · doc-review';
  topbarEl.innerHTML = listTopbar();
  sheetEl.innerHTML = skeletonList();

  let docs;
  let recent = [];
  try {
    const res = await api.docs();
    docs = res.docs;
    recent = res.recent || [];
  } catch (err) {
    if (seq !== renderSeq) return;
    renderNav(null, null);
    sheetEl.innerHTML = `<div class="page"><div class="page-head"><div><h1 class="page-title">Documents</h1></div></div>${errorBlock(
      "Couldn't load documents",
      describeError(err),
      true,
    )}</div>`;
    return;
  }
  if (seq !== renderSeq) return;

  state.docs = docs;
  renderNav(docs, null);

  if (!docs.length) {
    sheetEl.innerHTML = `<div class="page"><div class="page-head"><div><h1 class="page-title">Documents</h1></div></div>
      <div class="state-block"><p class="state-title">No documents yet</p><p class="state-text">Add a .md file to the docs directory and reload this page.</p></div></div>`;
    sheetEl.scrollTop = 0;
    sheetEl.focus({ preventScroll: true });
    return;
  }

  const sections = docs.reduce((n, d) => n + d.sectionCount, 0);
  const words = docs.reduce((n, d) => n + d.words, 0);
  const sub = `${docs.length} document${docs.length === 1 ? '' : 's'} · ${sections} section${sections === 1 ? '' : 's'} · ${nf.format(words)} words`;
  sheetEl.innerHTML = `<div class="page">
    <div class="page-head"><div><h1 class="page-title">Documents</h1><p class="page-sub">${sub}</p></div></div>
    <div class="list-grid">
      <ul class="doc-list">${docs.map(docRow).join('')}</ul>
      ${
        recent.length
          ? `<aside class="recent" aria-label="Latest versions">
              <p class="rail-title">Latest versions</p>
              <ul class="recent-list">${recent.map(recentRow).join('')}</ul>
            </aside>`
          : ''
      }
    </div>
  </div>`;
  sheetEl.scrollTop = 0;
  sheetEl.focus({ preventScroll: true });
}

function renderDocMissing(route, err) {
  state.content = null;
  document.title = 'Not found · doc-review';
  topbarEl.innerHTML = readerTopbar('Not found');
  const text =
    err.code === 'version_not_found'
      ? `Version “${route.version ?? ''}” doesn't exist for “${route.slug}”.`
      : `“${route.slug}” isn't in this library.`;
  sheetEl.innerHTML = `<div class="page"><div class="state-block">
      <p class="state-title">Not found</p>
      <p class="state-text">${esc(text)}</p>
      <div class="state-actions"><a class="text-link" href="/" data-nav>All documents</a></div>
    </div></div>`;
  sheetEl.scrollTop = 0;
}

async function renderDocView(route, seq) {
  state.content = null;
  document.title = `${route.slug} · doc-review`;
  topbarEl.innerHTML = readerTopbar(route.slug);
  sheetEl.innerHTML = skeletonReader();

  const [docsRes, contentRes] = await Promise.allSettled([
    state.docs ? Promise.resolve({ docs: state.docs }) : api.docs(),
    api.content(route.slug, route.version),
  ]);
  if (seq !== renderSeq) return;

  if (docsRes.status === 'fulfilled') {
    state.docs = docsRes.value.docs;
    renderNav(state.docs, route.slug);
  }

  if (contentRes.status === 'rejected') {
    const err = contentRes.reason;
    if (err instanceof ApiError && err.status === 404) {
      renderDocMissing(route, err);
      return;
    }
    topbarEl.innerHTML = readerTopbar(route.slug);
    sheetEl.innerHTML = `<div class="page reader">${errorBlock("Couldn't load this document", describeError(err), true)}</div>`;
    return;
  }

  const content = contentRes.value;
  if (route.version && content.isHead) history.replaceState({}, '', `/doc/${encodeURIComponent(route.slug)}`);
  state.content = content;
  document.title = `${content.title} · doc-review`;
  topbarEl.innerHTML = readerTopbar(content.title);
  sheetEl.innerHTML = docView(content);
  sheetEl.scrollTop = 0;
  sheetEl.focus({ preventScroll: true });
}

async function render() {
  const seq = ++renderSeq;
  const route = parseRoute();
  if (modalEl.open) modalEl.close();
  if (route.name === 'list') return renderListView(seq);
  if (route.name === 'doc') return renderDocView(route, seq);
  state.content = null;
  topbarEl.innerHTML = listTopbar();
  sheetEl.innerHTML = `<div class="page"><div class="state-block"><p class="state-title">Page not found</p>
    <p class="state-text">There is nothing at this address.</p>
    <div class="state-actions"><a class="text-link" href="/" data-nav>All documents</a></div></div></div>`;
}

/* ---------- Events ---------- */

document.addEventListener('click', (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === 'close-modal') {
      modalEl.close();
      return;
    }
    if (action === 'open-history') {
      openHistory();
      return;
    }
    if (action === 'open-toc') {
      openToc();
      return;
    }
    if (action === 'retry') {
      render();
      return;
    }
  }

  const nav = e.target.closest('a[data-nav]');
  if (nav && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
    e.preventDefault();
    navigate(nav.getAttribute('href'));
    return;
  }

  const tocLink = e.target.closest('a.toc-link');
  if (tocLink) {
    e.preventDefault();
    jumpToSection(tocLink.getAttribute('href').slice(1));
  }
});

modalEl.addEventListener('click', (e) => {
  if (e.target === modalEl) modalEl.close();
});
modalEl.addEventListener('close', () => {
  modalEl.innerHTML = '';
});

window.addEventListener('popstate', () => render());

render();
