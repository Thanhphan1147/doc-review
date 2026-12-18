<script>
  import { untrack, tick } from 'svelte';
  import { api, ApiError } from './api.js';
  import { app } from './state.svelte.js';
  import { docUrl, flattenSections, fmtDateTime, scrollToSection } from './format.js';
  import { handleNav } from './router.js';
  import { ICON_CHEVRON, ICON_COPY, ICON_HISTORY } from './icons.js';
  import { createTextMap } from './textmap.js';
  import { Annotator } from './annotate.js';
  import { toast } from './toast.svelte.js';
  import { VERSION_LABEL } from './version.js';
  import TocList from './TocList.svelte';
  import Composer from './Composer.svelte';
  import DeleteConfirm from './DeleteConfirm.svelte';
  import UpdateSheet from './UpdateSheet.svelte';
  import ConfirmSheet from './ConfirmSheet.svelte';

  let { content } = $props();

  let rootEl = $state(null);
  let titleEl = $state(null);
  let proseEl = $state(null);
  let map = $state.raw(null);
  let engine = null;

  let mode = $state('read'); // 'read' | 'annotate' | 'update' | 'delete'
  let metaEl = $state(null);
  let metaStuck = $state(false);
  let liveInfo = $state(null);
  let markBoxes = $state.raw([]);
  let layoutTick = $state(0);
  let composer = $state(null);
  let saving = $state(false);
  let saveError = $state(null);
  let deleteDraft = $state(null);
  let deleting = $state(false);
  let deleteError = $state(null);
  let updateDraft = $state(null);
  let updating = $state(false);
  let updateError = $state(null);
  let markingReady = $state(false);
  // Edit mode stages changes locally: `draft` is the working copy previews are
  // stacked on, and nothing is stored until it is committed as one version.
  let draft = $state.raw(null);
  let committing = $state(false);
  let leaveDraft = $state(null); // { target, count } — asked before leaving edit mode drops a draft
  let metaH = $state(0); // height of the sticky version/mode row; the mode bar sticks right under it
  // Markdown mode edits the source in a textarea; its text joins the same draft.
  let mdText = $state('');
  let mdBase = ''; // the markdown the editor started from (the staged draft or the head)
  let mdEl = $state(null);

  const slug = $derived(encodeURIComponent(content.slug));
  // What the reader shows: the staged edit draft while there is one, else the head content.
  const view = $derived(
    draft
      ? {
          ...content,
          markdown: draft.markdown,
          html: draft.html,
          sections: draft.sections,
          titleSection: draft.titleSection,
          title: draft.title ?? content.title,
        }
      : content,
  );
  const pendingCount = $derived(draft ? draft.notes.length : 0);
  const mdDirty = $derived(mode === 'markdown' && mdText !== mdBase);
  const changeCount = $derived(pendingCount + (mdDirty ? 1 : 0));
  const isEditing = $derived(mode === 'update' || mode === 'delete' || mode === 'markdown');
  const mdLines = $derived(mdText ? mdText.split('\n').length : 0);
  const gesturesOn = $derived(mode === 'annotate' || mode === 'update' || mode === 'delete');
  const ts = $derived(view.titleSection);
  const allSections = $derived(flattenSections(view.sections));
  const tocItems = $derived(allSections.filter((s) => !s.isTitle));
  const isReady = $derived(Boolean(content.ready));
  const readyAt = $derived(content.readyAt ?? null);

  function sectionPath(id) {
    const s = allSections.find((x) => x.id === id);
    return s ? s.path.join(' › ') : '';
  }

  // The text map and the gesture engine are built once the article HTML is in the DOM.
  $effect(() => {
    if (!rootEl || !proseEl) return;
    const shown = view;
    const m = createTextMap({ titleEl, articleEl: proseEl, content: shown });
    map = m;
    injectCopyButtons(proseEl, shown);
    const inst = new Annotator({
      root: rootEl,
      map: m,
      content: shown,
      enabled: content.isHead,
      onCommit: (draft) => {
        if (mode === 'delete') openDelete(draft);
        else if (mode === 'update') openUpdate(draft);
        else openNew(draft);
      },
      onLive: (info) => {
        liveInfo = info;
      },
      onError: (err) => {
        toast(`Selection failed: ${err && err.message ? err.message : err}`);
      },
    });
    inst.attach();
    // A staged preview replaces what is shown, so the engine is rebuilt; put it
    // back in the mode the reader is in (edit or annotate) right away.
    const startMode = untrack(() => mode);
    inst.setMode(startMode !== 'read', startMode);
    engine = inst;
    rootEl.addEventListener('click', onRootClick);
    return () => {
      rootEl.removeEventListener('click', onRootClick);
      inst.detach();
      engine = null;
    };
  });

  // A gesture mode (annotate, update or delete) owns the finger: swipes select at
  // once and the reader stops scrolling under it. Markdown mode scrolls normally.
  $effect(() => {
    // Read the reactive inputs before the null check: `engine?.setMode(gesturesOn, mode)`
    // would short-circuit while the engine is absent (Markdown mode) and drop the
    // effect's dependencies for good, so mode changes would stop reaching a rebuilt engine.
    const on = gesturesOn;
    const current = mode;
    if (!engine) return;
    engine.setMode(on, current);
  });

  // A new head arriving from outside (a commit landing, a rollback) clears any
  // staged draft and lands in read mode.
  $effect(() => {
    void content.versionId;
    draft = null;
    leaveDraft = null;
    mdText = '';
    mdBase = '';
    liveInfo = null;
    engine?.clearLive();
    mode = 'read';
  });

  // The version / Annotate / History row sticks to the top of the sheet while
  // reading; it takes a hairline only once it is actually pinned, so content
  // scrolling beneath it is not cut off mid-air. Its height positions the
  // sticky mode bar right under it (see .mode-bar).
  $effect(() => {
    const meta = metaEl;
    if (!meta) return;
    const sheet = meta.closest('.sheet');
    if (!sheet) return;
    const update = () => {
      const top = sheet.getBoundingClientRect().top + sheet.clientTop;
      metaStuck = meta.getBoundingClientRect().top <= top + 0.5;
      metaH = Math.ceil(meta.getBoundingClientRect().height);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(meta);
    sheet.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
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
    void mode; // the header changes height with the mode, so the text moves
    if (!root || !m || mode === 'markdown') {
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
      if (draft) break; // a staged draft has different text: saved marks do not line up
      if (a.kind === 'section') {
        const bounds = a.sectionId ? m.sectionBounds(a.sectionId) : null;
        if (bounds) add(bounds.start, bounds.end, 'sec');
        else if (Number.isInteger(a.start) && Number.isInteger(a.end)) add(a.start, a.end, 'sec');
      } else if (Number.isInteger(a.start) && Number.isInteger(a.end)) {
        add(a.start, a.end, 'txt');
      }
    }
    if (liveInfo) {
      const section = liveInfo.kind === 'section';
      const tone = mode === 'delete' ? (section ? 'live-del-sec' : 'live-del') : section ? 'live-sec' : 'live-txt';
      add(liveInfo.start, liveInfo.end, tone);
    }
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

  // A staged edit session lives only in this tab: warn before it is thrown away.
  $effect(() => {
    if (!draft && !mdDirty) return;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  // The markdown textarea grows with its content so the page scrolls naturally
  // and the sticky bar stays on screen while typing.
  function growMd() {
    const el = mdEl;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(320, el.scrollHeight + 2)}px`;
  }

  $effect(() => {
    if (mode !== 'markdown') return;
    void mdText;
    const on = () => growMd();
    window.addEventListener('resize', on);
    tick().then(growMd);
    return () => window.removeEventListener('resize', on);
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
    const lines = view.markdown.replace(/\r\n?/g, '\n').split('\n');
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
    if (draft) return; // saved notes sit on the stored head; the draft has its own text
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

  /* ---------- modes ---------- */

  function applyPreview(res) {
    draft = {
      baseVersionId: draft?.baseVersionId ?? content.versionId,
      markdown: res.markdown,
      html: res.html,
      sections: res.sections,
      titleSection: res.titleSection,
      title: res.title ?? content.title,
      notes: [...(draft?.notes ?? []), res.note],
    };
  }

  function describeCommitError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Your changes are still pending — try Commit again.';
      if (err.code === 'version_conflict') return 'The document moved on while you were editing. Discard your changes and reload to edit the latest version.';
      return err.message;
    }
    return 'Something went wrong while committing your changes.';
  }

  // Edit mode → read: every staged delete/update (and a Markdown mode edit) lands
  // as one version. Only Apply calls this — leaving edit mode another way drops
  // the draft after asking.
  async function applyEdits() {
    if (committing) return false;
    const rawChanged = mode === 'markdown' && mdDirty;
    const base = draft ?? content;
    const notes = [...(draft?.notes ?? []), ...(rawChanged ? ['Edited the markdown source'] : [])];
    const markdown = rawChanged ? mdText : base.markdown;
    if (!notes.length) {
      draft = null;
      mdText = '';
      mdBase = '';
      engine?.clearLive();
      liveInfo = null;
      mode = 'read';
      return true;
    }
    committing = true;
    try {
      const n = notes.length;
      const note = n === 1 ? notes[0] : `Edited (${n}): ${notes.join('; ')}`;
      const res = await api.commitEdits(content.slug, {
        baseId: draft?.baseVersionId ?? content.versionId,
        markdown,
        note,
      });
      const id = res.version.id;
      const pruned = res.pruned?.length ?? 0;
      draft = null;
      mdText = '';
      mdBase = '';
      engine?.clearLive();
      liveInfo = null;
      mode = 'read';
      toast(`Applied ${n} change${n === 1 ? '' : 's'} as ${id}${pruned ? ` — ${pruned} old version${pruned === 1 ? '' : 's'} pruned` : ''}`);
      await swapHeadInPlace();
      return true;
    } catch (err) {
      toast(describeCommitError(err));
      return false;
    } finally {
      committing = false;
    }
  }

  // Discard drops the draft (and any typed markdown) and stays in edit mode.
  function discardPending() {
    if (committing || (!draft && !mdDirty)) return;
    const n = changeCount;
    draft = null;
    if (mode === 'markdown') {
      mdBase = content.markdown;
      mdText = content.markdown;
    }
    engine?.clearLive();
    liveInfo = null;
    toast(`Discarded ${n} change${n === 1 ? '' : 's'}`);
  }

  function enterMarkdown() {
    const base = draft?.markdown ?? content.markdown;
    mdBase = base;
    mdText = base;
  }

  async function setMode(next) {
    const target = mode === next ? 'read' : next;
    if (target === mode) return;
    if (target === 'markdown') {
      enterMarkdown();
      engine?.clearLive();
      liveInfo = null;
      mode = 'markdown';
      return;
    }
    // Markdown → an edit tool keeps what was typed: one preview renders the
    // source into the staged draft, then the tool takes over.
    if (mode === 'markdown' && (target === 'update' || target === 'delete') && mdDirty) {
      if (committing) return;
      committing = true;
      try {
        const res = await api.editPreview(content.slug, { markdown: mdText, kind: 'markdown' });
        applyPreview(res);
        mdText = '';
        mdBase = '';
        engine?.clearLive();
        liveInfo = null;
        mode = target;
      } catch (err) {
        toast(describeUpdateError(err));
      } finally {
        committing = false;
      }
      return;
    }
    const leavingEdit = isEditing && (target === 'read' || target === 'annotate');
    if (leavingEdit && changeCount > 0) {
      // Leaving edit mode would drop the draft: ask first. Nothing is committed
      // by leaving — only Apply saves a version.
      engine?.clearLive();
      liveInfo = null;
      leaveDraft = { target, count: changeCount };
      return;
    }
    if (target === 'read' || target === 'annotate') draft = null;
    if (mode === 'markdown') {
      mdText = '';
      mdBase = '';
    }
    engine?.clearLive();
    liveInfo = null;
    mode = target;
  }

  function cancelLeave() {
    leaveDraft = null;
  }

  // Confirmed: drop the draft and go where the reviewer was heading.
  function confirmLeave() {
    if (!leaveDraft) return;
    const { target, count } = leaveDraft;
    leaveDraft = null;
    draft = null;
    mdText = '';
    mdBase = '';
    engine?.clearLive();
    liveInfo = null;
    mode = target;
    toast(`Draft dropped — ${count} change${count === 1 ? '' : 's'} discarded`);
  }

  // Swap the new head in place after an edit so the reading position is kept.
  async function swapHeadInPlace() {
    try {
      const next = await api.content(content.slug);
      app.annotations = [];
      app.doc = { ...app.doc, status: 'ready', content: next, error: null };
    } catch {
      /* the toast already confirmed the edit; a reload shows the new head */
    }
    api
      .docs()
      .then((list) => {
        app.docs = list.docs;
        app.recent = list.recent || [];
      })
      .catch(() => {});
  }

  /* ---------- hand-off: ready for review ---------- */

  async function markReady() {
    if (markingReady || isReady) return;
    markingReady = true;
    try {
      const res = await api.markReady(content.slug, { versionId: content.versionId });
      app.doc = {
        ...app.doc,
        content: { ...content, ready: res.ready, readyAt: res.readyAt },
      };
      toast(`Marked ${content.versionId} ready for review`);
      api
        .docs()
        .then((list) => {
          app.docs = list.docs;
          app.recent = list.recent || [];
        })
        .catch(() => {});
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 0) toast('The server could not be reached. Nothing was marked ready.');
        else if (err.code === 'version_conflict') toast('This version is no longer current. Reload the document to mark the latest version ready.');
        else toast(err.message);
      } else {
        toast('Something went wrong while marking this ready.');
      }
    } finally {
      markingReady = false;
    }
  }

  /* ---------- update mode ---------- */

  function openUpdate(draft) {
    if (!content.isHead) {
      engine?.clearLive();
      return;
    }
    updateError = null;
    updateDraft = { ...draft };
  }

  function closeUpdate() {
    engine?.clearLive();
    updateDraft = null;
    updateError = null;
  }

  function describeUpdateError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. This change was not applied.';
      return err.message;
    }
    return 'Something went wrong while applying the update.';
  }

  async function confirmUpdate(text) {
    if (!updateDraft || updating) return;
    updating = true;
    updateError = null;
    try {
      const base = draft ?? content;
      const res = await api.editPreview(content.slug, {
        markdown: base.markdown,
        kind: 'update',
        start: updateDraft.start,
        end: updateDraft.end,
        text,
      });
      applyPreview(res);
      engine?.clearLive();
      liveInfo = null;
      updateDraft = null;
    } catch (err) {
      updateError = describeUpdateError(err);
    } finally {
      updating = false;
    }
  }

  /* ---------- delete mode ---------- */

  function openDelete(draft) {
    if (!content.isHead) {
      engine?.clearLive();
      return;
    }
    deleteError = null;
    deleteDraft = {
      ...draft,
      label: draft.kind === 'section' ? sectionPath(draft.sectionId) : null,
    };
  }

  function closeDelete() {
    engine?.clearLive();
    deleteDraft = null;
    deleteError = null;
  }

  function describeDeleteError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. This change was not applied.';
      return err.message;
    }
    return 'Something went wrong while applying the deletion.';
  }

  async function confirmDelete() {
    if (!deleteDraft || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      const base = draft ?? content;
      const res = await api.editPreview(content.slug, {
        markdown: base.markdown,
        kind: 'delete',
        start: deleteDraft.start,
        end: deleteDraft.end,
      });
      applyPreview(res);
      engine?.clearLive();
      liveInfo = null;
      deleteDraft = null;
    } catch (err) {
      deleteError = describeDeleteError(err);
    } finally {
      deleting = false;
    }
  }
</script>

<div class="page reader" class:annotating={gesturesOn} bind:this={rootEl}>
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
      >{view.title}</h1>
      {#if ts}
        <button
          type="button"
          class="copy-btn title-copy"
          data-section={ts.id}
          aria-label={`Copy section: ${view.title}`}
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
    {#if content.isHead}
      <div class="mode-group" role="group" aria-label="Review modes">
        <button
          type="button"
          class="mode-btn"
          class:is-on={mode === 'annotate'}
          aria-pressed={mode === 'annotate'}
          onclick={() => setMode('annotate')}
        >Annotate</button>
        <button
          type="button"
          class="mode-btn"
          class:is-on={mode === 'update'}
          aria-pressed={mode === 'update'}
          onclick={() => setMode('update')}
        >Update</button>
        <button
          type="button"
          class="mode-btn"
          class:is-on={mode === 'delete'}
          aria-pressed={mode === 'delete'}
          onclick={() => setMode('delete')}
        >Delete</button>
        <button
          type="button"
          class="mode-btn"
          class:is-on={mode === 'markdown'}
          aria-pressed={mode === 'markdown'}
          onclick={() => setMode('markdown')}
        >Markdown</button>
      </div>
    {/if}
    <button
      type="button"
      class="text-btn hist-btn"
      aria-haspopup="dialog"
      aria-label="History"
      onclick={() => (app.modal = { type: 'history' })}
    >
      <span class="hist-icon" aria-hidden="true">{@html ICON_HISTORY}</span>
      <span class="hist-label">History {@html ICON_CHEVRON}</span>
    </button>
  </div>

  {#if content.isHead}
    {#if mode !== 'read'}
      <div class="mode-bar" role="status" style={`top:${metaH}px`}>
        <span>
          {#if mode === 'annotate'}
            <strong>Annotate mode</strong> — swipe over text to select it; a heading selects its whole section. Scrolling is off.
          {:else if mode === 'markdown'}
            <strong>Markdown mode</strong> — edit the source directly.
            {#if changeCount}
              {changeCount} change{changeCount === 1 ? '' : 's'} pending — Apply saves them as one new version.
            {:else}
              Nothing is saved until Apply.
            {/if}
          {:else if mode === 'update'}
            <strong>Edit mode</strong> — swipe over text to replace it; a heading selects its own line, inside one section.
            {#if changeCount}
              {changeCount} change{changeCount === 1 ? '' : 's'} pending — Apply saves them as one new version.
            {:else}
              Each change stages here as a draft; nothing is saved until Apply. Scrolling is off.
            {/if}
          {:else}
            <strong>Edit mode</strong> — swipe over text to remove it; a heading selects its whole section.
            {#if changeCount}
              {changeCount} change{changeCount === 1 ? '' : 's'} pending — Apply saves them as one new version.
            {:else}
              Each change stages here as a draft; nothing is saved until Apply. Scrolling is off.
            {/if}
          {/if}
        </span>
        {#if isEditing && changeCount > 0}
          <span class="mode-actions">
            <button type="button" class="mode-done" onclick={discardPending} disabled={committing}>Discard</button>
            <button type="button" class="mode-done mode-commit" onclick={applyEdits} disabled={committing}>
              {committing ? 'Applying…' : 'Apply'}
            </button>
          </span>
        {:else}
          <button type="button" class="mode-done" class:mode-commit={isEditing} onclick={() => (isEditing ? applyEdits() : (mode = 'read'))} disabled={committing}>
            {mode === 'annotate' ? 'Done' : committing ? 'Applying…' : 'Apply'}
          </button>
        {/if}
      </div>
    {:else}
      <p class="gesture-hint">Tap <strong>Annotate</strong> to add a note, <strong>Update</strong> / <strong>Delete</strong> to edit the text, or <strong>Markdown</strong> to edit the source directly. Edits stack up as a draft in edit mode — press <strong>Apply</strong> to save them as one new version; a heading takes its whole section in Annotate and Delete, while Update edits just the heading, within one section.</p>
    {/if}
  {/if}

  {#if content.isHead && mode === 'read'}
    <div class="handoff" class:is-ready={isReady}>
      {#if isReady}
        <span class="pill pill-positive">Ready for review</span>
        <span class="handoff-text">Waiting for the agent — marked {fmtDateTime(readyAt)}. A new version clears it.</span>
      {:else}
        <button type="button" class="btn-outline" onclick={markReady} disabled={markingReady}>
          {markingReady ? 'Marking…' : 'Ready for review'}
        </button>
        <span class="handoff-text">Marks {content.versionId} as waiting for the agent to pick up.</span>
      {/if}
    </div>
  {/if}


  {#if !content.isHead}
    <p class="notice">
      <span>Viewing {content.versionId}, an earlier version. Current is {content.headVersionId}.</span>
      <a href={`/doc/${slug}`} onclick={(e) => handleNav(e, `/doc/${slug}`)}>Open {content.headVersionId}</a>
    </p>
  {/if}

  <div class="reader-grid" class:is-markdown={mode === 'markdown'}>
    {#if mode === 'markdown'}
      <section class="md-editor" aria-label="Markdown source">
        <div class="md-editor-head">
          <label class="field-label" for="md-source">Markdown source</label>
          <span class="md-count">{mdLines} line{mdLines === 1 ? '' : 's'} · {mdText.length} characters</span>
        </div>
        <textarea
          id="md-source"
          class="md-textarea"
          bind:this={mdEl}
          bind:value={mdText}
          spellcheck="false"
          autocapitalize="off"
          autocorrect="off"
          autocomplete="off"
          aria-label="Markdown source"
        ></textarea>
      </section>
    {:else}
      <article class="prose" id="doc-content" aria-label={view.title} bind:this={proseEl}>{@html view.html}</article>
      <nav class="toc" aria-label="Contents">
        <p class="toc-title">Contents</p>
        {#if tocItems.length}
          <TocList items={tocItems} onpick={scrollToSection} />
        {:else}
          <p class="state-text">No sections.</p>
        {/if}
      </nav>
    {/if}
  </div>
  <p class="page-version" title="Build version">{VERSION_LABEL}</p>
</div>

{#if leaveDraft}
  {@const n = leaveDraft.count}
  <ConfirmSheet
    title="Leave edit mode?"
    message={`Your draft will be dropped: ${n} staged change${n === 1 ? '' : 's'} ${n === 1 ? 'has' : 'have'} not been saved.`}
    detail={`Press Cancel to keep editing. To save the changes, press Cancel and then Apply — they land as one new version.`}
    confirmLabel="Drop draft"
    busyLabel="Dropping…"
    onconfirm={confirmLeave}
    onclose={cancelLeave}
  />
{/if}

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

{#if deleteDraft}
  <DeleteConfirm
    draft={deleteDraft}
    versionId={content.versionId}
    busy={deleting}
    error={deleteError}
    onconfirm={confirmDelete}
    onclose={closeDelete}
  />
{/if}

{#if updateDraft}
  <UpdateSheet
    draft={updateDraft}
    versionId={content.versionId}
    busy={updating}
    error={updateError}
    onsave={confirmUpdate}
    onclose={closeUpdate}
  />
{/if}
