<script>
  let { title, text, onRetry = null, children } = $props();
</script>

<div class="state-block" role="alert">
  <p class="state-title">{title}</p>
  <p class="state-text">{text}</p>
  {#if onRetry || children}
    <div class="state-actions">
      {#if onRetry}
        <button type="button" class="btn-outline" onclick={onRetry}>Retry</button>
      {/if}
      {#if children}
        {@render children()}
      {/if}
    </div>
  {/if}
</div>
