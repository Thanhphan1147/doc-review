<script>
  import { onMount } from 'svelte';
  import { ICON_CLOSE } from './icons.js';
  import { truncate } from './format.js';

  let { draft, versionId, busy = false, error = null, onconfirm, onclose } = $props();

  let dialogEl = $state(null);
  let cancelEl = $state(null);

  const isSection = $derived(draft.kind === 'section');
  const refText = $derived(
    isSection ? `Section · ${draft.label || draft.quote}` : `“${truncate(draft.quote, 160)}”`,
  );

  // A click that is the tail of the gesturing touch can arrive right after the
  // sheet opens; ignore clicks for its first moments so it cannot close the
  // sheet or press a button by accident.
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
    // Deleting is not the default outcome: put the focus on Cancel.
    cancelEl?.focus();
  });
</script>

<dialog
  class="modal composer delete-sheet"
  bind:this={dialogEl}
  aria-labelledby="delete-title"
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
    <h2 class="modal-title" id="delete-title">{isSection ? 'Delete this section?' : 'Delete this text?'}</h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()} disabled={busy}>
      {@html ICON_CLOSE}
    </button>
  </div>

  <div class="composer-body">
    <div class="composer-ref">
      <span class="swatch swatch-delete" aria-hidden="true"></span>
      <span class="composer-ref-text">{refText}</span>
    </div>
    <p class="delete-note">
      {#if isSection}
        This deletes the heading and everything under it (sub-sections included) from the edit draft. Nothing is saved yet: press Commit (or go to Annotate) and all staged edits land as one new version. Notes on {versionId} stay with that version.
      {:else}
        This removes the selected text from the edit draft. Nothing is saved yet: press Commit (or go to Annotate) and all staged edits land as one new version. Notes on {versionId} stay with that version.
      {/if}
    </p>

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      <span class="spacer"></span>
      <button type="button" class="btn-text" bind:this={cancelEl} onclick={() => closeDialog()} disabled={busy}>
        Cancel
      </button>
      <button type="button" class="btn-danger-fill" onclick={onconfirm} disabled={busy}>
        {busy ? 'Applying…' : 'Delete'}
      </button>
    </div>
  </div>
</dialog>
