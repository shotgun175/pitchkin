<script lang="ts">
  import Button from '../../../src/lib/ui/Button.svelte';
  import Sheet from '../../../src/lib/ui/Sheet.svelte';

  const { onclose, long = false }: { onclose: () => void; long?: boolean } = $props();
  let open = $state(false);
</script>

<p>Before</p>
<Button onclick={() => (open = true)}>Open</Button>
<Sheet
  {open}
  title="Join as Ana?"
  onclose={() => {
    open = false;
    onclose();
  }}
>
  <p>Everybody in the group sees it.</p>
  {#if long}
    {#each Array.from({ length: 60 }, (_, index) => index) as line (line)}<p>Line {line}</p>{/each}
  {/if}
  {#snippet actions()}
    <Button>Join</Button>
    <Button kind="quiet" onclick={() => (open = false)}>Cancel</Button>
  {/snippet}
</Sheet>
