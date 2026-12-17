<script>
  import { onMount } from 'svelte';
  import { ICON_CLOSE } from './icons.js';
  import { truncate } from './format.js';

  let { from, to, busy = false, error = null, onconfirm, onclose } = $props();

  let dialogEl = $state(null);
  let textareaEl = $state(null);
  let reason = $state('');
  let lift = $state(0);

  const canSave = $derived(!busy && reason.trim().length > 0);
  const fromNote = $derived(from.note ? truncate(from.note, 120) : 'No note');
  const toNote = $derived(to.note ? truncate(to.note, 120) : 'No note');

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

  function grow() {
    const el = textareaEl;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }

  onMount(() => {
    openedAt = performance.now();
    if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
    else dialogEl.setAttribute('open', '');
    textareaEl?.focus();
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
    if (canSave) onconfirm(reason.trim());
  }
</script>

<dialog
  class="modal composer rollback-sheet"
  bind:this={dialogEl}
  aria-labelledby="rollback-title"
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
    <h2 class="modal-title" id="rollback-title">Roll back to {to.id}?</h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()} disabled={busy}>
      {@html ICON_CLOSE}
    </button>
  </div>

  <form class="composer-body" onsubmit={submit}>
    <div class="rollback-pair">
      <div class="rollback-row">
        <span class="rollback-v">{from.id}</span>
        <span class="rollback-main">
          <span class="rollback-label">Rejected</span>
          <span class="rollback-note">{fromNote}</span>
        </span>
      </div>
      <div class="rollback-row">
        <span class="rollback-v">{to.id}</span>
        <span class="rollback-main">
          <span class="rollback-label">Becomes current</span>
          <span class="rollback-note">{toNote}</span>
        </span>
      </div>
    </div>

    <label class="field-label" for="rollback-reason">Reason</label>
    <textarea
      id="rollback-reason"
      class="composer-input rollback-input"
      bind:this={textareaEl}
      bind:value={reason}
      rows="3"
      placeholder={`Why is ${from.id} being rejected?`}
      oninput={grow}
      disabled={busy}
    ></textarea>

    <p class="delete-note">
      Nothing is deleted: {from.id} keeps its snapshot and its notes. The next run reads this reason before it tries
      again.
    </p>

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      <span class="spacer"></span>
      <button type="button" class="btn-text" onclick={() => closeDialog()} disabled={busy}>Cancel</button>
      <button type="submit" class="btn-primary" disabled={!canSave}>{busy ? 'Rolling back…' : 'Roll back'}</button>
    </div>
  </form>
</dialog>
