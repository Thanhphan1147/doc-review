<script>
  import { api, ApiError } from './api.js';
  import { app } from './state.svelte.js';
  import { docUrl, flattenSections, scrollToSection } from './format.js';
  import { handleNav } from './router.js';
  import { ICON_CHEVRON, ICON_COPY } from './icons.js';
  import { createTextMap } from './textmap.js';
  import { Annotator } from './annotate.js';
  import { toast } from './toast.svelte.js';
  import { VERSION_LABEL } from './version.js';
  import TocList from './TocList.svelte';
  import Composer from './Composer.svelte';

  let { content } = $props();

  let rootEl = $state(null);
  let titleEl = $state(null);
  let proseEl = $state(null);
  let map = $state.raw(null);
  let engine = null;

  let annotateMode = $state(false);
  let metaEl = $state(null);
  let metaStuck = $state(false);
  let liveInfo = $state(null);
  let markBoxes = $state.raw([]);
  let layoutTick = $state(0);
  let composer = $state(null);
  let saving = $state(false);
  let saveError = $state(null);

  const slug = $derived(encodeURIComponent(content.slug));
  const ts = $derived(content.titleSection);
  const allSections = $derived(flattenSections(content.sections));
  const tocItems = $derived(allSections.filter((s) => !s.isTitle));

  function sectionPath(id) {
    const s = allSections.find((x) => x.id === id);
    return s ? s.path.join(' › ') : '';
  }

  // The text map and the gesture engine are built once the article HTML is in the DOM.
  $effect(() => {
    if (!rootEl || !proseEl) return;
    const m = createTextMap({ titleEl, articleEl: proseEl, content });
    map = m;
    injectCopyButtons(proseEl, content);
    const inst = new Annotator({
      root: rootEl,
      map: m,
      content,
      enabled: content.isHead,
      onCommit: (draft) => openNew(draft),
      onLive: (info) => {
        liveInfo = info;
      },
      onError: (err) => {
        toast(`Annotate failed: ${err && err.message ? err.message : err}`);
      },
    });
    inst.attach();
    engine = inst;
    rootEl.addEventListener('click', onRootClick);
    return () => {
      rootEl.removeEventListener('click', onRootClick);
      inst.detach();
      engine = null;
    };
  });

  // Annotate mode: swipes select at once and the reader stops scrolling under the finger.
  $effect(() => {
    const on = annotateMode;
    engine?.setMode(on);
  });

  // The version / Annotate / History row sticks to the top of the sheet while
  // reading; it takes a hairline only once it is actually pinned, so content
  // scrolling beneath it is not cut off mid-air.
  $effect(() => {
    const meta = metaEl;
    if (!meta) return;
    const sheet = meta.closest('.sheet');
    if (!sheet) return;
    const update = () => {
      const top = sheet.getBoundingClientRect().top + sheet.clientTop;
      metaStuck = meta.getBoundingClientRect().top <= top + 0.5;
    };
    update();
    sheet.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      sheet.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  });

  // Marks — saved notes and the live swipe preview — are a layer of tinted boxes
  // over the text, placed relative to the reader so they scroll with it. Both
  // colours repaint on every move (and on relayout), in every browser: CSS
  // Custom Highlight does not paint over user-select: none text in WebKit.
  $effect(() => {
    const root = rootEl;
    const m = map;
    void layoutTick;
    void annotateMode; // the header changes height with the mode, so the text moves
    if (!root || !m) {
      markBoxes = [];
      return;
    }
    const base = root.getBoundingClientRect();
    const boxes = [];
    const add = (start, end, tone) => {
      for (const r of m.rectsForOffsets(start, end)) {
        boxes.push({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height, tone });
      }
    };
    for (const a of app.annotations) {
      if (a.kind === 'section') {
        const bounds = a.sectionId ? m.sectionBounds(a.sectionId) : null;
        if (bounds) add(bounds.start, bounds.end, 'sec');
        else if (Number.isInteger(a.start) && Number.isInteger(a.end)) add(a.start, a.end, 'sec');
      } else if (Number.isInteger(a.start) && Number.isInteger(a.end)) {
        add(a.start, a.end, 'txt');
      }
    }
    if (liveInfo) add(liveInfo.start, liveInfo.end, liveInfo.kind === 'section' ? 'live-sec' : 'live-txt');
    markBoxes = boxes;
  });

  // Late fonts, rotation or a resized window move the text under the boxes.
  $effect(() => {
    if (!rootEl || !proseEl) return;
    let alive = true;
    const bump = () => {
      if (alive) layoutTick += 1;
    };
    const ro = new ResizeObserver(bump);
    ro.observe(rootEl);
    ro.observe(proseEl);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(bump, () => {});
    return () => {
      alive = false;
      ro.disconnect();
    };
  });

  /* ---------- copy buttons ---------- */

  function injectCopyButtons(articleEl, content) {
    for (const s of flattenSections(content.sections)) {
      if (s.isTitle) continue;
      const el = articleEl.querySelector(`#sec-${CSS.escape(s.id)}`);
      if (!el || el.querySelector(':scope > .copy-btn')) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.dataset.section = s.id;
      btn.setAttribute('aria-label', `Copy section: ${s.title}`);
      btn.innerHTML = ICON_COPY;
      el.appendChild(btn);
    }
  }

  function sectionSource(id) {
    const s = allSections.find((x) => x.id === id);
    if (!s) return null;
    const lines = content.markdown.replace(/\r\n?/g, '\n').split('\n');
    return lines.slice(s.startLine, Math.min(s.endLine, lines.length)).join('\n');
  }

  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('copy failed');
  }

  async function copySection(id) {
    const text = sectionSource(id);
    if (text == null) return;
    try {
      if (navigator.clipboard?.writeText && window.isSecureContext) await navigator.clipboard.writeText(text);
      else legacyCopy(text);
      toast('Section copied');
    } catch {
      try {
        legacyCopy(text);
        toast('Section copied');
      } catch {
        toast("Couldn't copy");
      }
    }
  }

  /* ---------- taps: copy buttons and reopening a note ---------- */

  function onRootClick(e) {
    const copyBtn = e.target.closest?.('button.copy-btn');
    if (copyBtn) {
      e.preventDefault();
      copySection(copyBtn.dataset.section);
      return;
    }
    const inst = engine;
    if (!inst || inst.recentGesture()) return;
    const hit = inst.locate(e.clientX, e.clientY);
    if (!hit) return;

    const anns = app.annotations;
    const rangeHits = anns
      .filter((a) => a.kind === 'range' && hit.offset >= a.start && hit.offset < a.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start) || String(b.createdAt).localeCompare(String(a.createdAt)));
    if (rangeHits.length) {
      openExisting(rangeHits[0]);
      return;
    }
    if (hit.headingSectionId) {
      const sectionNote = anns.find((a) => a.kind === 'section' && a.sectionId === hit.headingSectionId);
      if (sectionNote) openExisting(sectionNote);
    }
  }

  /* ---------- composer ---------- */

  function openNew(draft) {
    if (!content.isHead) {
      engine?.clearLive();
      return;
    }
    saveError = null;
    composer = {
      mode: 'new',
      readOnly: false,
      ...draft,
      label: draft.kind === 'section' ? sectionPath(draft.sectionId) : null,
      comment: '',
    };
  }

  function openExisting(a) {
    saveError = null;
    composer = {
      mode: 'edit',
      readOnly: !content.isHead,
      id: a.id,
      kind: a.kind,
      sectionId: a.sectionId,
      start: a.start,
      end: a.end,
      quote: a.quote,
      prefix: a.prefix,
      suffix: a.suffix,
      comment: a.comment,
      label: a.kind === 'section' ? sectionPath(a.sectionId) : null,
    };
  }

  function closeComposer() {
    engine?.clearLive();
    composer = null;
    saveError = null;
  }

  function describeError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Your note was not saved.';
      return err.message;
    }
    return 'Something went wrong while saving.';
  }

  async function saveComposer(comment) {
    if (!composer || saving) return;
    saving = true;
    saveError = null;
    try {
      if (composer.mode === 'new') {
        const body = {
          versionId: content.versionId,
          kind: composer.kind,
          start: composer.start,
          end: composer.end,
          quote: composer.quote,
          prefix: composer.prefix,
          suffix: composer.suffix,
          comment,
        };
        if (composer.kind === 'section') body.sectionId = composer.sectionId;
        const { annotation } = await api.createAnnotation(content.slug, body);
        app.annotations = [...app.annotations, annotation];
      } else {
        const { annotation } = await api.updateAnnotation(content.slug, composer.id, { comment });
        app.annotations = app.annotations.map((a) => (a.id === annotation.id ? annotation : a));
      }
      engine?.clearLive();
      composer = null;
    } catch (err) {
      saveError = describeError(err);
    } finally {
      saving = false;
    }
  }

  async function deleteComposer() {
    if (!composer?.id || saving) return;
    saving = true;
    saveError = null;
    try {
      await api.deleteAnnotation(content.slug, composer.id);
      app.annotations = app.annotations.filter((a) => a.id !== composer.id);
      engine?.clearLive();
      composer = null;
    } catch (err) {
      saveError = describeError(err);
    } finally {
      saving = false;
    }
  }
</script>

<div class="page reader" class:annotating={annotateMode} bind:this={rootEl}>
  <div class="mark-layer" aria-hidden="true">
    {#each markBoxes as b, i (i)}
      <span
        class="mark-box {b.tone}"
        style={`left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`}
      ></span>
    {/each}
  </div>
  <header class="doc-head">
    <div class="doc-title-row">
      <h1
        class="doc-title"
        bind:this={titleEl}
        data-section={ts?.id}
        data-line={ts ? `${ts.startLine}-${ts.endLine}` : undefined}
      >{content.title}</h1>
      {#if ts}
        <button
          type="button"
          class="copy-btn title-copy"
          data-section={ts.id}
          aria-label={`Copy section: ${content.title}`}
        >{@html ICON_COPY}</button>
      {/if}
    </div>
  </header>

  <div class="doc-meta" class:is-stuck={metaStuck} bind:this={metaEl}>
    <nav class="versions" aria-label="Versions">
      {#each content.versions as v (v.id)}
        {@const href = docUrl(content.slug, v)}
        <a
          class="version-link"
          {href}
          aria-current={v.id === content.versionId ? 'true' : undefined}
          onclick={(e) => handleNav(e, href)}
        >{v.id}</a>
      {/each}
    </nav>
    <div class="doc-actions">
      {#if content.isHead}
        <button
          type="button"
          class="mode-btn"
          class:is-on={annotateMode}
          aria-pressed={annotateMode}
          onclick={() => (annotateMode = !annotateMode)}
        >{annotateMode ? 'Done' : 'Annotate'}</button>
      {/if}
      <button
        type="button"
        class="text-btn"
        aria-haspopup="dialog"
        onclick={() => (app.modal = { type: 'history' })}
      >
        History {@html ICON_CHEVRON}
      </button>
    </div>
  </div>

  {#if content.isHead}
    {#if annotateMode}
      <p class="mode-bar" role="status">
        <span><strong>Annotate mode</strong> — swipe over text to select it; hold a heading for its whole section. Scrolling is off.</span>
      </p>
    {:else}
      <p class="gesture-hint">Tap <strong>Annotate</strong>, then swipe over text to add a note — or hold a heading for its whole section.</p>
    {/if}
  {/if}


  {#if !content.isHead}
    <p class="notice">
      <span>Viewing {content.versionId}, an earlier version. Current is {content.headVersionId}.</span>
      <a href={`/doc/${slug}`} onclick={(e) => handleNav(e, `/doc/${slug}`)}>Open {content.headVersionId}</a>
    </p>
  {/if}

  <div class="reader-grid">
    <article class="prose" id="doc-content" aria-label={content.title} bind:this={proseEl}>{@html content.html}</article>
    <nav class="toc" aria-label="Contents">
      <p class="toc-title">Contents</p>
      {#if tocItems.length}
        <TocList items={tocItems} onpick={scrollToSection} />
      {:else}
        <p class="state-text">No sections.</p>
      {/if}
    </nav>
  </div>
  <p class="page-version" title="Build version">{VERSION_LABEL}</p>
</div>

{#if composer}
  <Composer
    draft={composer}
    {saving}
    error={saveError}
    onsave={saveComposer}
    ondelete={deleteComposer}
    onclose={closeComposer}
  />
{/if}
