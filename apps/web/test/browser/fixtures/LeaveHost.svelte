<script lang="ts">
  import type { Leave } from '../../../src/lib/app/leave.svelte';
  import LeaveQuestion from '../../../src/lib/ui/LeaveQuestion.svelte';

  type Props = {
    leave: Leave;
    /** Whether the screen with the form is still there. */
    here?: boolean;
  };
  const { leave, here = true }: Props = $props();
</script>

{#if here}<form><input aria-label="What for" /></form>{:else}<h1>Activity</h1>{/if}
<LeaveQuestion {leave} />
