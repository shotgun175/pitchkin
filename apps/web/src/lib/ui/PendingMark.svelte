<script lang="ts">
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    /** Whether something waits to be sent, or was refused. */
    mark: 'waiting' | 'refused';
    /** Has a screen reader tell it by itself. One mark on a screen does that, however many there are. */
    told?: boolean;
  };
  const { mark, told = false }: Props = $props();
</script>

{#snippet words()}
  <small class:refused={mark === 'refused'}>
    {#if mark === 'refused'}
      <Icon name="warning" /><Msg key="groups.unsent" />
    {:else}
      <Icon name="waiting" /><Msg key="groups.waiting" />
    {/if}
  </small>
{/snippet}

{#if told}<Live role="status" children={words} />{:else}{@render words()}{/if}

<style>
  small {
    /* No line of text around it, which would lift it above the words beside it. */
    display: flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--text2);
  }

  .refused {
    color: var(--owe);
  }
</style>
