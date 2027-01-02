<script lang="ts">
  import type { Snippet } from 'svelte';

  const { role, children }: { role: 'status' | 'alert'; children: Snippet } = $props();
  let told = $state(false);

  $effect(() => {
    const timer = setTimeout(() => (told = true), 100);
    return () => clearTimeout(timer);
  });
</script>

<!--
  Words that a screen reader tells by itself. It often passes over words that come together with the place
  that tells them, so the place comes first; what is seen does not wait.
-->
<div {role}><div aria-hidden={told ? undefined : true}>{@render children()}</div></div>
