<script>
  import { onMount, untrack } from 'svelte';
  import { ICON_CLOSE } from './icons.js';
  import { truncate } from './format.js';

  let { draft, saving = false, error = null, onsave, ondelete, onclose } = $props();

  let dialogEl = $state(null);
  let textareaEl = $state(null);
  let note = $state(untrack(() => draft.comment ?? ''));
  let lift = $state(0);

  const readOnly = $derived(Boolean(draft.readOnly));
  const canSave = $derived(!readOnly && !saving && note.trim().length > 0);
  const refText = $derived(
    draft.kind === 'section' ? `Section · ${draft.label || draft.quote}` : `“${truncate(draft.quote, 160)}”`,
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

  function grow() {
    const el = textareaEl;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }

  onMount(() => {
    openedAt = performance.now();
    if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
    else dialogEl.setAttribute('open', '');
    if (!readOnly) {
      textareaEl?.focus();
      grow();
    }
    // Lift the sheet above the on-screen keyboard where the browser shrinks the
    // visual viewport instead of the layout viewport (iOS Safari).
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
    if (canSave) onsave(note.trim());
  }
</script>

<dialog
  class="modal composer"
  bind:this={dialogEl}
  aria-labelledby="composer-title"
  style:transform={lift ? `translateY(${-lift}px)` : null}
  onclose={onclose}
  onclickcapture={(e) => {
    if (performance.now() - openedAt < GUARD_MS) {
      e.stopPropagation();
      e.preventDefault();
    }
  }}
  onclick={(e) => {
    if (e.target === dialogEl && !saving) closeDialog();
  }}
>
  <div class="modal-head">
    <h2 class="modal-title" id="composer-title">
      {readOnly ? 'Note' : draft.mode === 'edit' ? 'Edit note' : 'New note'}
    </h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()}>{@html ICON_CLOSE}</button>
  </div>

  <form class="composer-body" onsubmit={submit}>
    <div class="composer-ref">
      <span
        class="swatch"
        class:swatch-section={draft.kind === 'section'}
        class:swatch-text={draft.kind !== 'section'}
        aria-hidden="true"
      ></span>
      <span class="composer-ref-text">{refText}</span>
    </div>

    {#if readOnly}
      <p class="composer-note-text">{draft.comment}</p>
    {:else}
      <label class="field-label" for="composer-note">Note</label>
      <textarea
        id="composer-note"
        class="composer-input"
        bind:this={textareaEl}
        bind:value={note}
        rows="3"
        placeholder="What should change here?"
        oninput={grow}
      ></textarea>
    {/if}

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      {#if draft.mode === 'edit' && !readOnly}
        <button type="button" class="btn-text btn-danger" onclick={ondelete} disabled={saving}>Delete</button>
      {/if}
      <span class="spacer"></span>
      {#if readOnly}
        <button type="button" class="btn-outline" onclick={() => closeDialog()}>Close</button>
      {:else}
        <button type="button" class="btn-text" onclick={() => closeDialog()} disabled={saving}>Cancel</button>
        <button type="submit" class="btn-primary" disabled={!canSave}>{saving ? 'Saving…' : 'Save note'}</button>
      {/if}
    </div>
  </form>
</dialog>
