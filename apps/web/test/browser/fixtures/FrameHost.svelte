<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import Frame from '../../../src/lib/ui/Frame.svelte';
  import Screen from '../../../src/lib/ui/Screen.svelte';
  import BillForm from './BillForm.svelte';

  type Props = Omit<ComponentProps<typeof Frame>, 'children'> & { title?: string };
  const { title = 'The screen', ...rest }: Props = $props();
</script>

<Frame {...rest}><Screen {title} tabs><BillForm /></Screen></Frame>
