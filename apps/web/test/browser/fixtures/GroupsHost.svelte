<script lang="ts">
  import type { App } from '../../../src/lib/app/app.svelte.ts';
  import Frame from '../../../src/lib/ui/Frame.svelte';
  import GroupList from '../../../src/lib/ui/GroupList.svelte';
  import { ShownUpdate } from './shown-app.svelte.ts';

  const { app }: { app: App } = $props();
  const update = new ShownUpdate() as never;
  const leave = { open: () => undefined, to: () => undefined };
</script>

<Frame {app} {update} {leave} path="/"><GroupList {app} {leave} /></Frame>
