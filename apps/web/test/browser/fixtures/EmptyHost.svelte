<script lang="ts">
  import Button from '../../../src/lib/ui/Button.svelte';
  import Empty from '../../../src/lib/ui/Empty.svelte';

  const { label }: { label: string } = $props();
</script>

<Empty title="No groups">{#snippet action()}<Button>{label}</Button>{/snippet}</Empty>
