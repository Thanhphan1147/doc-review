<script>
  const widths = [100, 96, 88, 100, 62, 0, 100, 92, 100, 74, 0, 100, 96, 58];
</script>

<div class="page reader" aria-busy="true">
  <div class="sk-reader-head">
    <div class="sk sk-reader-title"></div>
    <div class="sk sk-reader-meta"></div>
  </div>
  <div class="sk-reader-body">
    {#each widths as w, i (i)}
      {#if w === 0}
        <div class="sk gap"></div>
      {:else}
        <div class="sk" style={`width:${w}%`}></div>
      {/if}
    {/each}
  </div>
  <span class="sr-only">Loading document</span>
</div>
