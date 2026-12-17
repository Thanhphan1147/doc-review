<script>
  import { onMount } from 'svelte';
  import { ICON_CLOSE } from './icons.js';

  let { slug, current = 10, versionCount = 0, busy = false, error = null, onconfirm, onclose } = $props();

  const MIN = 1;
  const MAX = 1000;

  let dialogEl = $state(null);
  let inputEl = $state(null);
  let value = $state(String(current));
  let lift = $state(0);

  const limit = $derived(Number(value));
  const valid = $derived(Number.isInteger(limit) && limit >= MIN && limit <= MAX);
  const canSave = $derived(!busy && valid);
  const willPrune = $derived(valid ? Math.max(0, versionCount - limit) : 0);
  const removed = $derived(`${willPrune} older version${willPrune === 1 ? '' : 's'}`);

  // Ignore the tail of the click that opened this sheet (same guard as the other sheets).
  const GUARD_MS = 350;
  let openedAt = 0;

  function closeDialog() {
    if (typeof dialogEl.close === 'function') dialogEl.close();
    else {
      dialogEl.removeAttribute('open');
      onclose();
    }
  }

  onMount(() => {
    openedAt = performance.now();
    if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
    else dialogEl.setAttribute('open', '');
    inputEl?.focus();
    inputEl?.select();
    const vv = window.visualViewport;
    const update = () => {
      if (vv) lift = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    };
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    update();
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  });

  function submit(e) {
    e.preventDefault();
    if (canSave) onconfirm(limit);
  }
</script>

<dialog
  class="modal composer rollback-sheet retention-sheet"
  bind:this={dialogEl}
  aria-labelledby="retention-title"
  style:transform={lift ? `translateY(${-lift}px)` : null}
  onclose={onclose}
  onclickcapture={(e) => {
    if (performance.now() - openedAt < GUARD_MS) {
      e.stopPropagation();
      e.preventDefault();
    }
  }}
  onclick={(e) => {
    if (e.target === dialogEl && !busy) closeDialog();
  }}
>
  <div class="modal-head">
    <h2 class="modal-title" id="retention-title">Keep last versions</h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()} disabled={busy}>
      {@html ICON_CLOSE}
    </button>
  </div>

  <form class="composer-body" onsubmit={submit}>
    <label class="field-label" for="retention-input">Keep the newest</label>
    <div class="retention-row">
      <input
        id="retention-input"
        class="composer-input retention-input"
        bind:this={inputEl}
        bind:value={value}
        type="number"
        min={MIN}
        max={MAX}
        step="1"
        inputmode="numeric"
        aria-describedby="retention-hint"
        disabled={busy}
      />
      <span class="retention-unit">versions</span>
    </div>

    <p class="delete-note" id="retention-hint">
      {#if !valid}
        Enter a whole number from {MIN} to {MAX}.
      {:else if willPrune > 0}
        Saving removes {removed} of “{slug}” and the notes written on them right away. The current version is always kept.
      {:else}
        Each new version removes the oldest one beyond this limit, with its notes. The current version is always kept.
      {/if}
    </p>

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      <span class="spacer"></span>
      <button type="button" class="btn-text" onclick={() => closeDialog()} disabled={busy}>Cancel</button>
      <button type="submit" class="btn-primary" disabled={!canSave}>{busy ? 'Saving…' : 'Save'}</button>
    </div>
  </form>
</dialog>
