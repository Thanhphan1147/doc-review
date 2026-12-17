<script>
  import { fmtDate, nf } from './format.js';
  import { handleNav } from './router.js';
  import { VERSION_LABEL } from './version.js';

  let { docs, recent } = $props();

  const sections = $derived(docs.reduce((n, d) => n + d.sectionCount, 0));
  const words = $derived(docs.reduce((n, d) => n + d.words, 0));
  const sub = $derived(
    `${docs.length} document${docs.length === 1 ? '' : 's'} · ${sections} section${sections === 1 ? '' : 's'} · ${nf.format(words)} words`,
  );
</script>

{#if !docs.length}
  <div class="page">
    <div class="page-head"><div><h1 class="page-title">Documents</h1></div></div>
    <div class="state-block">
      <p class="state-title">No documents yet</p>
      <p class="state-text">Add a .md file to the docs directory and reload this page.</p>
    </div>
    <p class="page-version" title="Build version">{VERSION_LABEL}</p>
  </div>
{:else}
  <div class="page">
    <div class="page-head">
      <div>
        <h1 class="page-title">Documents</h1>
        <p class="page-sub">{sub}</p>
      </div>
    </div>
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
    <p class="page-version" title="Build version">{VERSION_LABEL}</p>
  </div>
{/if}
