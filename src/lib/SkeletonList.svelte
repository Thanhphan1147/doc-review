<div class="page" aria-busy="true">
  <div class="page-head">
    <div><div class="sk sk-title"></div><div class="sk sk-sub"></div></div>
  </div>
  <div class="sk-rows">
    {#each [0, 1, 2] as i (i)}
      <div class="sk-row">
        <div class="sk-col"><div class="sk sk-line1"></div><div class="sk sk-line2"></div></div>
        <div class="sk sk-meta"></div>
      </div>
    {/each}
  </div>
  <span class="sr-only">Loading documents</span>
</div>
