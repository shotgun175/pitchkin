<script lang="ts">
  import Icon from '../../../src/lib/ui/Icon.svelte';
  import Name from '../../../src/lib/ui/Name.svelte';
  import Row from '../../../src/lib/ui/Row.svelte';
  import Tile from '../../../src/lib/ui/Tile.svelte';

  type Props = { name: string; lines?: 1 | 2; amount?: boolean; mark?: boolean; by?: boolean };
  const { name, lines = 2, amount = false, mark = false, by = false }: Props = $props();
</script>

<Row href="/g/a">
  <Name {name} {lines} />
  {#snippet leading()}<Tile seed="a" {name} />{/snippet}
  {#snippet trailing()}
    {#if amount}<span class="amount">$900,719,925,474</span>{/if}
    {#if mark}<small><Icon name="waiting" /><span>Not sent yet</span></small>{/if}
    {#if by}<small>added by <bdi>{name}</bdi> on Monday</small>{/if}
  {/snippet}
</Row>
