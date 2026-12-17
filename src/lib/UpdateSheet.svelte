<script>
  import { onMount, untrack } from 'svelte';
  import { ICON_CLOSE } from './icons.js';
  import { truncate } from './format.js';

  let { draft, versionId, busy = false, error = null, onsave, onclose } = $props();

  let dialogEl = $state(null);
  let textareaEl = $state(null);
  let text = $state(untrack(() => draft.quote ?? ''));
  let lift = $state(0);

  const canSave = $derived(!busy && text.trim().length > 0);
  const refText = $derived(`“${truncate(draft.quote, 160)}”`);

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
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }

  onMount(() => {
    openedAt = performance.now();
    if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
    else dialogEl.setAttribute('open', '');
    textareaEl?.focus();
    // Put the caret at the end so typing continues the passage.
    const end = textareaEl?.value.length ?? 0;
    textareaEl?.setSelectionRange(end, end);
    grow();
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
    if (canSave) onsave(text);
  }
</script>

<dialog
  class="modal composer update-sheet"
  bind:this={dialogEl}
  aria-labelledby="update-title"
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
    <h2 class="modal-title" id="update-title">Update this text?</h2>
    <button type="button" class="icon-btn" aria-label="Close" onclick={() => closeDialog()} disabled={busy}>
      {@html ICON_CLOSE}
    </button>
  </div>

  <form class="composer-body" onsubmit={submit}>
    <div class="composer-ref">
      <span class="swatch swatch-text" aria-hidden="true"></span>
      <span class="composer-ref-text">{refText}</span>
    </div>

    <label class="field-label" for="update-text">Replacement</label>
    <textarea
      id="update-text"
      class="composer-input"
      bind:this={textareaEl}
      bind:value={text}
      rows="4"
      placeholder="Type the updated text"
      oninput={grow}
      disabled={busy}
    ></textarea>

    <p class="delete-note">
      This replaces the selected text in the edit draft. Nothing is saved yet: press Commit (or go to Annotate) and all staged edits land as one new version. Notes on {versionId} stay with that version.
    </p>

    {#if error}
      <p class="composer-error" role="alert">{error}</p>
    {/if}

    <div class="composer-actions">
      <span class="spacer"></span>
      <button type="button" class="btn-text" onclick={() => closeDialog()} disabled={busy}>Cancel</button>
      <button type="submit" class="btn-primary" disabled={!canSave}>{busy ? 'Applying…' : 'Apply update'}</button>
    </div>
  </form>
</dialog>
