<script lang="ts">
  import { live } from '../../../src/lib/app/live.svelte';

  const { query }: { query: () => Promise<number> } = $props();
  // svelte-ignore state_referenced_locally
  const count = live(query, -1);
</script>

<p>{count.ready ? 'ready' : 'waiting'} {count.value}</p>
