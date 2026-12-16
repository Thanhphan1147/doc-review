<script>
  import BrandMark from './BrandMark.svelte';
  import { handleNav } from './router.js';
  import { VERSION_LABEL } from './version.js';

  let { docs = null, activeSlug = null } = $props();
</script>

<aside class="sidebar" aria-label="Documents">
  <a class="brand" href="/" aria-label="doc-review, all documents" onclick={(e) => handleNav(e, '/')}>
    <BrandMark />
    <span class="brand-name">doc-review</span>
  </a>
  <nav class="doc-nav" aria-label="Documents">
    {#if docs}
      <p class="nav-label">Documents</p>
      {#each docs as d (d.slug)}
        {@const href = `/doc/${encodeURIComponent(d.slug)}`}
        <a
          class="nav-item"
          {href}
          aria-current={d.slug === activeSlug ? 'page' : undefined}
          onclick={(e) => handleNav(e, href)}
        >
          <span class="nav-item-title">{d.title}</span>
          <span class="nav-item-v">{d.headVersionId}</span>
        </a>
      {/each}
    {/if}
  </nav>
  <p class="sidebar-foot" title="Build version">{VERSION_LABEL}</p>
</aside>
