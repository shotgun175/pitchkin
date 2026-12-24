<script lang="ts">
  import Name from '../../../src/lib/ui/Name.svelte';
  import Row from '../../../src/lib/ui/Row.svelte';
  import Tile from '../../../src/lib/ui/Tile.svelte';

  const { name }: { name: string } = $props();
</script>

<Row href="/g/a"><Name {name} />{#snippet leading()}<Tile seed="a" {name} />{/snippet}</Row>
