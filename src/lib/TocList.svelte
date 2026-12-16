<script>
  let { items, onpick } = $props();
</script>

<ul class="toc-list">
  {#each items as s (s.id)}
    <li>
      <a
        class="toc-link"
        data-level={s.level}
        href={`#sec-${s.id}`}
        onclick={(e) => {
          e.preventDefault();
          onpick(s.id);
        }}
      >{s.title}</a>
    </li>
  {/each}
</ul>
