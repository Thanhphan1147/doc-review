<script>
  import { onMount } from 'svelte';
  import { ICON_CLOSE } from './icons.js';

  // A plain yes/no confirmation for destructive actions that cannot be undone
  // (deleting a document, deleting an old revision). Focus starts on Cancel.
  let {
    title,
    message,
    detail = null,
    confirmLabel = 'Delete',
    busyLabel = 'Deleting…',
    busy = false,
    error = null,
    onconfirm,
    onclose,
  } = $props();

  let dialogEl = $state(null);
  let cancelEl = $state(null);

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
    cancelEl?.focus();
  });
</script>

<dialog
  class="modal composer confirm-sheet"
  bind:this={dialogEl}
  aria-labelledby="confirm-title"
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
    <h2 class="modal-title" id="confirm-title">{title}</h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()} disabled={busy}>
      {@html ICON_CLOSE}
    </button>
  </div>

  <div class="composer-body">
    <p class="confirm-text">{message}</p>
    {#if detail}
      <p class="delete-note">{detail}</p>
    {/if}

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      <span class="spacer"></span>
      <button type="button" class="btn-text" bind:this={cancelEl} onclick={() => closeDialog()} disabled={busy}>
        Cancel
      </button>
      <button type="button" class="btn-danger-fill" onclick={onconfirm} disabled={busy}>
        {busy ? busyLabel : confirmLabel}
      </button>
    </div>
  </div>
</dialog>
