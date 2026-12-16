<script>
  import { docUrl, fmtDateTime } from './format.js';
  import { handleNav } from './router.js';

  let { content } = $props();

  const rows = $derived([...content.versions].reverse());
</script>

<ul class="hist-list">
  {#each rows as v (v.id)}
    {@const current = v.id === content.versionId}
    {@const title = v.isHead ? 'Current version' : v.baseId ? `Generated from ${v.baseId}` : 'Initial import'}
    {@const sub = [fmtDateTime(v.createdAt), v.note || null].filter(Boolean).join(' · ')}
    {@const href = docUrl(content.slug, v)}
    <li class="hist-row">
      <span class="hist-v">{v.id}</span>
      <span class="hist-main">
        <span class="hist-title">{title}</span>
        <span class="hist-sub">{sub}</span>
      </span>
      {#if current}
        <span class="hist-end">Viewing</span>
      {:else}
        <a class="hist-action" {href} onclick={(e) => handleNav(e, href)}>Open</a>
      {/if}
    </li>
  {/each}
</ul>
