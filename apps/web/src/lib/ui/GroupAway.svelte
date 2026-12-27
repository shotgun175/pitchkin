<!-- Says that a group is not in use, who put it away, and until when it can come back. -->
<script lang="ts">
  import { i18n } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { awayOf, type GroupView } from '../sync';
  import Msg from './Msg.svelte';

  const { view }: { view: Pick<GroupView, 'member' | 'group'> } = $props();
  const isDeleted = $derived(awayOf(view) === 'deleted');
  const until = $derived(view.member.purge_after);
</script>

{#if until === null}
  {#if isDeleted}<Msg key="groups.deleted" />{:else}<Msg key="groups.unused" />{/if}
{:else}
  {@const day = formatDayOf(until, i18n.region)}
  {#if isDeleted}<Msg key="groups.deleted.until" args={{ day }} />
  {:else}<Msg key="groups.unused.until" args={{ day }} />{/if}
{/if}
