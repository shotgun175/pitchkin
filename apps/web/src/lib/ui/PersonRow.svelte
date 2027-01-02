<script lang="ts">
  import { t } from '../i18n/index.svelte.ts';
  import Msg from './Msg.svelte';
  import Name from './Name.svelte';
  import PendingMark from './PendingMark.svelte';
  import Row from './Row.svelte';

  type Props = {
    name: string;
    /** Says that this is who is looking. */
    isYou?: boolean;
    /** Says that somebody with an account has this name. */
    hasAccount?: boolean;
    /** The day on which they were added, where that tells them apart from somebody else. */
    added?: string | undefined;
    /** What became of them, while the server does not have them. */
    mark?: 'waiting' | 'refused' | undefined;
  };
  const { name, isYou = false, hasAccount = false, added, mark }: Props = $props();

  const note = $derived(
    [
      hasAccount ? t('groups.account') : '',
      added === undefined ? '' : t('groups.added', { day: added }),
    ].filter((each) => each !== ''),
  );
</script>

{#snippet end()}
  {#if isYou}<small class="you"><Msg key="groups.you" /></small>{/if}
  {#if mark !== undefined}<PendingMark {mark} />{/if}
{/snippet}

<Row trailing={isYou || mark !== undefined ? end : undefined}>
  <Name {name} />
  {#each note as line (line)}<small class="note">{line}</small>{/each}
</Row>

<style>
  .you {
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--tint);
    color: var(--accent);
    font-weight: 600;
  }

  .note {
    position: relative;
    display: block;
    color: var(--text2);
  }
</style>
