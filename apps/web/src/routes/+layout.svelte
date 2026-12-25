<script lang="ts">
  import 'virtual:tokens.css';
  import '../app.css';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { theApp } from '../lib/app/app.svelte';
  import { leave } from '../lib/app/leave.svelte';
  import { focusHeading } from '../lib/app/page';
  import { update } from '../lib/app/update.svelte';
  import Frame from '../lib/ui/Frame.svelte';
  import LeaveQuestion from '../lib/ui/LeaveQuestion.svelte';
  import type { LayoutProps } from './$types';

  const { children }: LayoutProps = $props();
  const app = theApp();
  afterNavigate(({ from }) => {
    leave.arrived();
    // On the first screen the focus stays where the browser has it.
    if (from !== null) focusHeading();
  });
</script>

<Frame {app} {update} {leave} path={page.url.pathname}>{@render children()}</Frame>
<!-- Outside of what depends on the phase, so that the question outlasts a change of it. -->
<LeaveQuestion {leave} />
