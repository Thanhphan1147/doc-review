<script>
  import { fmtDate, nf } from './format.js';
  import { handleNav, navigate } from './router.js';
  import { api, ApiError } from './api.js';
  import { app } from './state.svelte.js';
  import { toast } from './toast.svelte.js';
  import { VERSION_LABEL } from './version.js';

  let { docs, recent } = $props();

  let fileEl = $state(null);
  let uploading = $state(false);
  let uploadError = $state(null);

  const sections = $derived(docs.reduce((n, d) => n + d.sectionCount, 0));
  const words = $derived(docs.reduce((n, d) => n + d.words, 0));
  const sub = $derived(
    docs.length
      ? `${docs.length} document${docs.length === 1 ? '' : 's'} · ${sections} section${sections === 1 ? '' : 's'} · ${nf.format(words)} words`
      : 'No documents yet',
  );

  // Add document: the picked .md becomes the first version of a new document,
  // then the reader opens it so the reviewer can start straight away.
  async function pickFile(e) {
    const input = e.currentTarget;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file || uploading) return;
    uploadError = null;
    if (!/\.md$/i.test(file.name)) {
      uploadError = 'Only .md files can be added.';
      return;
    }
    uploading = true;
    try {
      let markdown;
      try {
        markdown = await file.text();
      } catch {
        uploadError = 'That file could not be read.';
        return;
      }
      const { doc } = await api.createDocument({ filename: file.name, markdown });
      toast(`Added ${doc.title}`);
      api
        .docs()
        .then((res) => {
          app.docs = res.docs;
          app.recent = res.recent || [];
        })
        .catch(() => {});
      navigate(`/doc/${encodeURIComponent(doc.slug)}`);
    } catch (err) {
      uploadError =
        err instanceof ApiError
          ? err.status === 0
            ? 'The server could not be reached. Nothing was added.'
            : err.message
          : 'Something went wrong while reading that file.';
    } finally {
      uploading = false;
    }
  }
</script>

<div class="page">
  <div class="page-head">
    <div>
      <h1 class="page-title">Documents</h1>
      <p class="page-sub">{sub}</p>
    </div>
    <button type="button" class="btn-outline add-doc-btn" onclick={() => fileEl?.click()} disabled={uploading}>
      {uploading ? 'Adding…' : 'Add document'}
    </button>
    <input
      class="file-input"
      type="file"
      accept=".md,text/markdown"
      tabindex="-1"
      aria-hidden="true"
      bind:this={fileEl}
      onchange={pickFile}
    />
  </div>

  {#if uploadError}
    <p class="composer-error upload-error" role="alert">{uploadError}</p>
  {/if}

  {#if !docs.length}
    <div class="state-block">
      <p class="state-title">No documents yet</p>
      <p class="state-text">
        Use <strong>Add document</strong> to upload a .md file — it becomes the document's first version.
      </p>
    </div>
  {:else}
    <div class="list-grid">
      <ul class="doc-list">
        {#each docs as d (d.slug)}
          {@const href = `/doc/${encodeURIComponent(d.slug)}`}
          <li>
            <a class="doc-row" {href} onclick={(e) => handleNav(e, href)}>
              <span class="doc-row-main">
                <span class="doc-row-title">{d.title}</span>
                <span class="doc-row-sub">
                  {d.sectionCount} section{d.sectionCount === 1 ? '' : 's'} · {nf.format(d.words)} words
                </span>
              </span>
              <span class="doc-row-end">
                {#if d.ready}<span class="pill pill-positive">Ready</span>{/if}
                <span class="doc-row-v">{d.headVersionId}</span>
                <span class="doc-row-date">{fmtDate(d.updatedAt)}</span>
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if recent.length}
        <aside class="recent" aria-label="Latest versions">
          <p class="rail-title">Latest versions</p>
          <ul class="recent-list">
            {#each recent as r (`${r.slug}@${r.versionId}`)}
              {@const href = r.isHead
                ? `/doc/${encodeURIComponent(r.slug)}`
                : `/doc/${encodeURIComponent(r.slug)}?v=${encodeURIComponent(r.versionId)}`}
              {@const rsub = [fmtDate(r.createdAt), r.note || null].filter(Boolean).join(' · ')}
              <li>
                <a class="recent-row" {href} onclick={(e) => handleNav(e, href)}>
                  <span class="recent-v">{r.versionId}</span>
                  <span class="recent-main">
                    <span class="recent-title">{r.title}</span>
                    <span class="recent-sub">{rsub}</span>
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        </aside>
      {/if}
    </div>
  {/if}
  <p class="page-version" title="Build version">{VERSION_LABEL}</p>
</div>
