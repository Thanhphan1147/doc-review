<script>
  import BrandMark from './BrandMark.svelte';
  import { handleNav } from './router.js';
  import { app } from './state.svelte.js';
  import { ICON_BACK } from './icons.js';

  let { route } = $props();

  const docTitle = $derived.by(() => {
    if (route.name !== 'doc') return '';
    if (app.doc.status === 'ready') return app.doc.content.title;
    if (app.doc.status === 'missing') return 'Not found';
    return route.slug;
  });
</script>

<header class="topbar">
  {#if route.name === 'doc'}
    <a class="icon-btn topbar-back" href="/" aria-label="Back to documents" onclick={(e) => handleNav(e, '/')}>
      {@html ICON_BACK}
    </a>
    <span class="topbar-doc-title">{docTitle}</span>
    <span class="crumbs">
      <a class="crumb" href="/" onclick={(e) => handleNav(e, '/')}>Documents</a>
      <span class="crumb-sep">/</span>
      <span class="crumb-current">{docTitle}</span>
    </span>
    <span class="topbar-actions">
      <button type="button" class="text-btn toc-toggle" aria-haspopup="dialog" onclick={() => (app.modal = { type: 'toc' })}>
        Contents
      </button>
    </span>
  {:else}
    <a class="topbar-brand" href="/" aria-label="doc-review, all documents" onclick={(e) => handleNav(e, '/')}>
      <BrandMark />
      <span>doc-review</span>
    </a>
    <span class="crumbs">
      <span class="crumb-current">{route.name === 'missing' ? 'Not found' : 'Documents'}</span>
    </span>
  {/if}
</header>
