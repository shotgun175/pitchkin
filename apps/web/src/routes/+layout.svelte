<script lang="ts">
  import 'virtual:tokens.css';
  import '../app.css';
  import { leave } from '../lib/app/leave.svelte';
  import LeaveQuestion from '../lib/ui/LeaveQuestion.svelte';
  import type { LayoutProps } from './$types';

  const { children }: LayoutProps = $props();
</script>

{@render children()}
<LeaveQuestion {leave} />
