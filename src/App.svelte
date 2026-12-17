<script>
  import { onMount, tick } from 'svelte';
  import { api, ApiError } from './lib/api.js';
  import { app } from './lib/state.svelte.js';
  import { handleNav, navigate, parseRoute } from './lib/router.js';
  import { flattenSections, scrollToSection } from './lib/format.js';
  import { ICON_CLOSE } from './lib/icons.js';
  import { toast, toastState } from './lib/toast.svelte.js';
  import Sidebar from './lib/Sidebar.svelte';
  import Topbar from './lib/Topbar.svelte';
  import DocList from './lib/DocList.svelte';
  import Reader from './lib/Reader.svelte';
  import StateBlock from './lib/StateBlock.svelte';
  import HistoryList from './lib/HistoryList.svelte';
  import RollbackSheet from './lib/RollbackSheet.svelte';
  import RetentionSheet from './lib/RetentionSheet.svelte';
  import ConfirmSheet from './lib/ConfirmSheet.svelte';
  import TocList from './lib/TocList.svelte';
  import SkeletonList from './lib/SkeletonList.svelte';
  import SkeletonReader from './lib/SkeletonReader.svelte';

  let seq = 0;
  let sheetEl = $state(null);
  let dialogEl = $state(null);
  let rollbackDraft = $state(null);
  let rollingBack = $state(false);
  let rollbackError = $state(null);
  let confirmDraft = $state(null); // { kind: 'version', ... } | { kind: 'doc', ... }
  let confirming = $state(false);
  let confirmError = $state(null);
  let retentionDraft = $state(null); // { slug, current, versionCount }
  let savingRetention = $state(false);
  let retentionError = $state(null);

  const route = $derived(app.route);
  const modalType = $derived(app.modal?.type ?? null);
  const modalToc = $derived(
    app.modal?.type === 'toc' && app.doc.content
      ? flattenSections(app.doc.content.sections).filter((s) => !s.isTitle)
      : [],
  );

  function describeError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Check that it is running, then retry.';
      return err.message;
    }
    return 'Something went wrong while loading.';
  }

  function missingText() {
    const d = app.doc;
    if (d.error?.code === 'version_not_found') return `Version “${d.version ?? ''}” doesn't exist for “${d.slug}”.`;
    return `“${d.slug}” isn't in this library.`;
  }

  async function load() {
    const mySeq = ++seq;
    const r = parseRoute();
    app.route = r;
    app.modal = null;

    if (r.name === 'list') {
      app.doc = { status: 'idle', content: null, error: null, slug: null, version: null };
      app.annotations = [];
      app.events = [];
      app.list = { status: 'loading', error: null };
      document.title = 'Documents · doc-review';
      try {
        const res = await api.docs();
        if (mySeq !== seq) return;
        app.docs = res.docs;
        app.recent = res.recent || [];
        app.list = { status: 'ready', error: null };
      } catch (err) {
        if (mySeq !== seq) return;
        app.docs = null;
        app.recent = [];
        app.list = { status: 'error', error: describeError(err) };
      }
    } else if (r.name === 'doc') {
      app.doc = { status: 'loading', content: null, error: null, slug: r.slug, version: r.version };
      app.annotations = [];
      app.events = [];
      document.title = `${r.slug} · doc-review`;
      const [docsRes, contentRes, annotationsRes, eventsRes] = await Promise.all([
        app.docs ? Promise.resolve({ docs: app.docs, recent: app.recent }) : api.docs().catch(() => null),
        api.content(r.slug, r.version).then(
          (c) => ({ ok: true, c }),
          (e) => ({ ok: false, e }),
        ),
        api.annotations(r.slug, r.version || 'head').then(
          (x) => x.annotations,
          () => [],
        ),
        api.events(r.slug).then(
          (x) => x.events ?? [],
          () => [],
        ),
      ]);
      if (mySeq !== seq) return;
      app.annotations = annotationsRes;
      app.events = eventsRes;
      if (docsRes) {
        app.docs = docsRes.docs;
        app.recent = docsRes.recent || [];
      }
      if (contentRes.ok) {
        const content = contentRes.c;
        if (r.version && content.isHead) {
          history.replaceState({}, '', `/doc/${encodeURIComponent(r.slug)}`);
        }
        app.doc = { status: 'ready', content, error: null, slug: r.slug, version: r.version };
        document.title = `${content.title} · doc-review`;
      } else if (contentRes.e instanceof ApiError && contentRes.e.status === 404) {
        app.doc = { status: 'missing', content: null, error: contentRes.e, slug: r.slug, version: r.version };
        document.title = 'Not found · doc-review';
      } else {
        app.doc = { status: 'error', content: null, error: describeError(contentRes.e), slug: r.slug, version: r.version };
      }
    } else {
      app.doc = { status: 'idle', content: null, error: null, slug: null, version: null };
      app.annotations = [];
      app.events = [];
      app.list = { status: 'idle', error: null };
      document.title = 'Page not found · doc-review';
    }

    await tick();
    if (mySeq === seq && sheetEl) {
      sheetEl.scrollTop = 0;
      sheetEl.focus({ preventScroll: true });
    }
  }

  async function pickFromModal(id) {
    if (dialogEl?.open) dialogEl.close();
    app.modal = null;
    await tick();
    scrollToSection(id);
  }

  /* ---------- rollback (reject the head, restore an earlier version) ---------- */

  function describeRollbackError(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Nothing was rolled back.';
      if (err.code === 'version_conflict') return 'This version is no longer current. Reload the document to roll back the latest version.';
      return err.message;
    }
    return 'Something went wrong while rolling back.';
  }

  async function startRollback(version) {
    const content = app.doc.content;
    if (!content?.isHead) return;
    app.modal = null;
    rollbackError = null;
    await tick();
    rollbackDraft = {
      from: { id: content.versionId, note: content.note ?? null, annotationCount: app.annotations.length },
      to: { id: version.id, note: version.note ?? null },
    };
  }

  function closeRollback() {
    rollbackDraft = null;
    rollbackError = null;
  }

  async function confirmRollback(reason) {
    if (!rollbackDraft || rollingBack) return;
    const content = app.doc.content;
    if (!content) return;
    rollingBack = true;
    rollbackError = null;
    try {
      const res = await api.rollback(content.slug, {
        versionId: content.versionId,
        toVersionId: rollbackDraft.to.id,
        reason,
      });
      rollbackDraft = null;
      // Show the restored head in place, with its notes and the activity record.
      const next = await api.content(content.slug);
      const [anns, evs, list] = await Promise.all([
        api.annotations(content.slug, 'head').catch(() => ({ annotations: [] })),
        api.events(content.slug).catch(() => ({ events: app.events })),
        api.docs().catch(() => null),
      ]);
      app.annotations = anns.annotations ?? [];
      app.events = evs.events ?? [];
      if (list) {
        app.docs = list.docs;
        app.recent = list.recent || [];
      }
      app.doc = { ...app.doc, status: 'ready', content: next, error: null, version: null };
      toast(`Rolled back to ${res.event.to} — ${res.event.from} stays in history`);
    } catch (err) {
      rollbackError = describeRollbackError(err);
    } finally {
      rollingBack = false;
    }
  }

  $effect(() => {
    const type = app.modal?.type ?? null;
    if (!dialogEl) return;
    if (type && !dialogEl.open) dialogEl.showModal();
    if (!type && dialogEl.open) dialogEl.close();
  });

  /* ---------- deleting an old revision / the whole document ---------- */

  function deleteErrorText(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Nothing was deleted.';
      return err.message;
    }
    return 'Something went wrong while deleting.';
  }

  function closeConfirm() {
    if (confirming) return;
    confirmDraft = null;
    confirmError = null;
  }

  async function startDeleteVersion(version) {
    const content = app.doc.content;
    if (!content?.isHead || version.isHead) return;
    let annotationCount = null;
    try {
      const d = await api.doc(content.slug);
      annotationCount = d.versions.find((v) => v.id === version.id)?.annotationCount ?? null;
    } catch {
      /* the sheet can still ask without the count */
    }
    if (app.doc.content?.slug !== content.slug) return;
    app.modal = null;
    confirmError = null;
    await tick();
    confirmDraft = {
      kind: 'version',
      slug: content.slug,
      versionId: version.id,
      annotationCount,
    };
  }

  async function startDeleteDocument() {
    const content = app.doc.content;
    if (!content) return;
    let noteCount = null;
    try {
      const res = await api.annotations(content.slug);
      noteCount = res.annotations.length;
    } catch {
      /* the sheet can still ask without the count */
    }
    if (app.doc.content?.slug !== content.slug) return;
    app.modal = null;
    confirmError = null;
    await tick();
    confirmDraft = {
      kind: 'doc',
      slug: content.slug,
      title: content.title,
      versionCount: content.versions.length,
      noteCount,
    };
  }

  async function confirmDeleteVersion() {
    if (!confirmDraft || confirmDraft.kind !== 'version' || confirming) return;
    const { slug, versionId } = confirmDraft;
    confirming = true;
    confirmError = null;
    try {
      const res = await api.deleteVersion(slug, versionId);
      const n = res.notesRemoved ?? 0;
      toast(n ? `Deleted ${versionId} — ${n} note${n === 1 ? '' : 's'} removed with it` : `Deleted ${versionId}`);
      confirmDraft = null;
      const [next, list] = await Promise.all([api.content(slug).catch(() => null), api.docs().catch(() => null)]);
      if (next && app.doc.content?.slug === slug) {
        app.doc = { ...app.doc, content: next };
      }
      if (list) {
        app.docs = list.docs;
        app.recent = list.recent || [];
      }
    } catch (err) {
      confirmError = deleteErrorText(err);
    } finally {
      confirming = false;
    }
  }

  async function confirmDeleteDocument() {
    if (!confirmDraft || confirmDraft.kind !== 'doc' || confirming) return;
    const { slug, title } = confirmDraft;
    confirming = true;
    confirmError = null;
    try {
      await api.deleteDocument(slug);
      confirmDraft = null;
      toast(`Deleted ${title}`);
      navigate('/');
    } catch (err) {
      confirmError = deleteErrorText(err);
    } finally {
      confirming = false;
    }
  }

  /* ---------- version retention (how many old versions a document keeps) ---------- */

  function retentionErrorText(err) {
    if (err instanceof ApiError) {
      if (err.status === 0) return 'The server could not be reached. Nothing was changed.';
      return err.message;
    }
    return 'Something went wrong while saving the limit.';
  }

  async function startRetention() {
    const content = app.doc.content;
    if (!content?.isHead) return;
    app.modal = null;
    retentionError = null;
    await tick();
    retentionDraft = {
      slug: content.slug,
      current: content.keepVersions ?? 10,
      versionCount: content.versions.length,
    };
  }

  function closeRetention() {
    if (savingRetention) return;
    retentionDraft = null;
    retentionError = null;
  }

  async function confirmRetention(keepVersions) {
    if (!retentionDraft || savingRetention) return;
    const { slug } = retentionDraft;
    savingRetention = true;
    retentionError = null;
    try {
      const res = await api.setKeepVersions(slug, { keepVersions });
      const n = res.pruned?.length ?? 0;
      const versions = keepVersions === 1 ? '1 version' : `${keepVersions} versions`;
      const prunedText = n === 1 ? '1 older version' : `${n} older versions`;
      toast(n ? `Keeping the last ${versions} — ${prunedText} removed` : `Keeping the last ${versions}`);
      retentionDraft = null;
      // The head content carries keepVersions and the trimmed version list.
      const [next, list] = await Promise.all([api.content(slug).catch(() => null), api.docs().catch(() => null)]);
      if (next && app.doc.content?.slug === slug) {
        app.doc = { ...app.doc, content: next };
      }
      if (list) {
        app.docs = list.docs;
        app.recent = list.recent || [];
      }
    } catch (err) {
      retentionError = retentionErrorText(err);
    } finally {
      savingRetention = false;
    }
  }

  onMount(() => {
    const onNav = () => load();
    window.addEventListener('popstate', onNav);
    window.addEventListener('app:navigate', onNav);
    load();
    return () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('app:navigate', onNav);
    };
  });
</script>

<a class="skip-link" href="#main">Skip to content</a>

<div class="app">
  <Sidebar docs={app.docs} activeSlug={route.name === 'doc' ? route.slug : null} />
  <Topbar {route} />
  <div class="sheet-wrap">
    <main class="sheet" id="main" tabindex="-1" bind:this={sheetEl}>
      {#if route.name === 'list'}
        {#if app.list.status === 'loading'}
          <SkeletonList />
        {:else if app.list.status === 'error'}
          <div class="page">
            <div class="page-head"><div><h1 class="page-title">Documents</h1></div></div>
            <StateBlock title="Couldn't load documents" text={app.list.error} onRetry={load} />
          </div>
        {:else}
          <DocList docs={app.docs ?? []} recent={app.recent} />
        {/if}
      {:else if route.name === 'doc'}
        {#if app.doc.status === 'loading'}
          <SkeletonReader />
        {:else if app.doc.status === 'error'}
          <div class="page reader">
            <StateBlock title="Couldn't load this document" text={app.doc.error} onRetry={load} />
          </div>
        {:else if app.doc.status === 'missing'}
          <div class="page">
            <StateBlock title="Not found" text={missingText()}>
              <a class="text-link" href="/" onclick={(e) => handleNav(e, '/')}>All documents</a>
            </StateBlock>
          </div>
        {:else if app.doc.status === 'ready'}
          <Reader content={app.doc.content} />
        {/if}
      {:else}
        <div class="page">
          <StateBlock title="Page not found" text="There is nothing at this address.">
            <a class="text-link" href="/" onclick={(e) => handleNav(e, '/')}>All documents</a>
          </StateBlock>
        </div>
      {/if}
    </main>
  </div>
</div>

<dialog
  class="modal"
  bind:this={dialogEl}
  aria-labelledby="modal-title"
  onclose={() => (app.modal = null)}
  onclick={(e) => {
    if (e.target === dialogEl) dialogEl.close();
  }}
>
  {#if modalType}
    <div class="modal-head">
      <h2 class="modal-title" id="modal-title">{modalType === 'history' ? 'History' : 'Contents'}</h2>
      <button type="button" class="icon-btn" aria-label="Close" onclick={() => dialogEl.close()}>{@html ICON_CLOSE}</button>
    </div>
    <div class="modal-body">
      {#if modalType === 'history' && app.doc.content}
        <HistoryList
          content={app.doc.content}
          events={app.events}
          canRollback={app.doc.content.isHead}
          onrollback={startRollback}
          ondeleteversion={startDeleteVersion}
          onretention={app.doc.content.isHead ? startRetention : null}
        />
        <div class="hist-foot">
          <button type="button" class="text-btn btn-danger" onclick={startDeleteDocument}>Delete document</button>
        </div>
      {:else if modalType === 'toc'}
        {#if modalToc.length}
          <TocList items={modalToc} onpick={pickFromModal} />
        {:else}
          <p class="state-text">This document has no sections yet.</p>
        {/if}
      {/if}
    </div>
  {/if}
</dialog>

{#if rollbackDraft}
  <RollbackSheet
    from={rollbackDraft.from}
    to={rollbackDraft.to}
    busy={rollingBack}
    error={rollbackError}
    onconfirm={confirmRollback}
    onclose={closeRollback}
  />
{/if}

{#if retentionDraft}
  <RetentionSheet
    slug={retentionDraft.slug}
    current={retentionDraft.current}
    versionCount={retentionDraft.versionCount}
    busy={savingRetention}
    error={retentionError}
    onconfirm={confirmRetention}
    onclose={closeRetention}
  />
{/if}

{#if confirmDraft}
  {#if confirmDraft.kind === 'version'}
    {@const n = confirmDraft.annotationCount}
    <ConfirmSheet
      title={`Delete ${confirmDraft.versionId}?`}
      message={n > 0
        ? `${confirmDraft.versionId} and the ${n} note${n === 1 ? '' : 's'} written on it are removed from the store.`
        : n === 0
          ? `${confirmDraft.versionId}'s snapshot is removed from the store; no notes were written on it.`
          : `${confirmDraft.versionId}'s snapshot and any notes written on it are removed from the store.`}
      detail="Later versions stay, its number is not reused, and rollback events that mention it are kept as the record."
      confirmLabel={`Delete ${confirmDraft.versionId}`}
      busy={confirming}
      error={confirmError}
      onconfirm={confirmDeleteVersion}
      onclose={closeConfirm}
    />
  {:else}
    {@const vc = confirmDraft.versionCount}
    {@const nc = confirmDraft.noteCount}
    <ConfirmSheet
      title="Delete this document?"
      message={`“${confirmDraft.title}” is removed from the library with its ${vc} version${vc === 1 ? '' : 's'}${nc ? ` and ${nc} note${nc === 1 ? '' : 's'}` : ''}. The markdown file and its store are deleted.`}
      detail="This cannot be undone."
      confirmLabel="Delete document"
      error={confirmError}
      onconfirm={confirmDeleteDocument}
      onclose={closeConfirm}
    />
  {/if}
{/if}

<div class="toast" class:is-on={toastState.on} role="status" aria-live="polite">{toastState.text}</div>
