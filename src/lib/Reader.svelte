<script>
  import { docUrl, flattenSections, scrollToSection } from './format.js';
  import { handleNav } from './router.js';
  import { app } from './state.svelte.js';
  import { ICON_CHEVRON } from './icons.js';
  import TocList from './TocList.svelte';

  let { content } = $props();

  const slug = $derived(encodeURIComponent(content.slug));
  const ts = $derived(content.titleSection);
  const tocItems = $derived(flattenSections(content.sections).filter((s) => !s.isTitle));
</script>

<div class="page reader">
  <header class="doc-head">
    <h1
      class="doc-title"
      data-section={ts?.id}
      data-line={ts ? `${ts.startLine}-${ts.endLine}` : undefined}
    >{content.title}</h1>
    <div class="doc-meta">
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
      <button
        type="button"
        class="text-btn"
        aria-haspopup="dialog"
        onclick={() => (app.modal = { type: 'history' })}
      >
        History {@html ICON_CHEVRON}
      </button>
    </div>
  </header>

  {#if !content.isHead}
    <p class="notice">
      <span>Viewing {content.versionId}, an earlier version. Current is {content.headVersionId}.</span>
      <a href={`/doc/${slug}`} onclick={(e) => handleNav(e, `/doc/${slug}`)}>Open {content.headVersionId}</a>
    </p>
  {/if}

  <div class="reader-grid">
    <article class="prose" id="doc-content" aria-label={content.title}>{@html content.html}</article>
    <nav class="toc" aria-label="Contents">
      <p class="toc-title">Contents</p>
      {#if tocItems.length}
        <TocList items={tocItems} onpick={scrollToSection} />
      {:else}
        <p class="state-text">No sections.</p>
      {/if}
    </nav>
  </div>
</div>
