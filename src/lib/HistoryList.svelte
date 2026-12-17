<script>
  import { docUrl, fmtDateTime } from './format.js';
  import { handleNav } from './router.js';

  let { content, events = [], canRollback = false, onrollback = null, ondeleteversion = null, onretention = null } = $props();

  const rows = $derived([...content.versions].reverse());
  const activity = $derived([...events].reverse());
  const keep = $derived(content.keepVersions ?? 10);
</script>

{#if onretention}
  <div class="hist-retention">
    <span class="hist-retention-text">
      Keeps the last <strong>{keep}</strong> {keep === 1 ? 'version' : 'versions'}
    </span>
    <button type="button" class="text-btn hist-retention-btn" onclick={onretention}>Change</button>
  </div>
{/if}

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
        <span class="hist-actions">
          {#if canRollback && onrollback}
            <button type="button" class="hist-action" onclick={() => onrollback(v)}>Roll back</button>
          {/if}
          {#if canRollback && ondeleteversion}
            <button type="button" class="hist-action hist-action-danger" onclick={() => ondeleteversion(v)}>Delete</button>
          {/if}
          <a class="hist-action" {href} onclick={(e) => handleNav(e, href)}>Open</a>
        </span>
      {/if}
    </li>
  {/each}
</ul>

{#if activity.length}
  <p class="hist-section">Activity</p>
  <ul class="hist-list">
    {#each activity as e (e.id)}
      <li class="hist-row">
        <span class="hist-v hist-v-wide">{e.from}→{e.to}</span>
        <span class="hist-main">
          <span class="hist-title">Rolled back</span>
          <span class="hist-sub">{fmtDateTime(e.at)} · {e.reason}</span>
        </span>
      </li>
    {/each}
  </ul>
{/if}
