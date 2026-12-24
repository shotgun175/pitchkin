<script lang="ts">
  import Button from '../../../src/lib/ui/Button.svelte';
  import Card from '../../../src/lib/ui/Card.svelte';
  import Name from '../../../src/lib/ui/Name.svelte';
  import Row from '../../../src/lib/ui/Row.svelte';
  import Screen from '../../../src/lib/ui/Screen.svelte';
  import TabBar from '../../../src/lib/ui/TabBar.svelte';
  import type { IconName } from '../../../src/lib/ui/icons.ts';

  type Props = { tabs?: boolean; rows?: number; title?: string };
  const { tabs = true, rows = 12, title = 'Lakeside cabin weekend' }: Props = $props();
  const ICONS: IconName[] = ['groups', 'friends', 'activity', 'you'];
  const items = ICONS.map((icon) => ({ id: icon, href: `/${icon}`, label: icon, icon }));
</script>

<Screen {title} back="/" {tabs}>
  <Card rows>
    {#each Array.from({ length: rows }, (_, index) => index) as row (row)}
      <Row href="/g/{row}"><Name name="Ana {row}" /></Row>
    {/each}
  </Card>
  <Button>Add someone</Button>
</Screen>
{#if tabs}<TabBar {items} current="groups" />{/if}
