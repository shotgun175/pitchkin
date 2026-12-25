<script lang="ts">
  import { writeCopied } from '../app/clipboard.ts';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';

  /** What the button copies. */
  const { text }: { text: string } = $props();

  let told = $state<'copied' | 'failed' | null>(null);

  async function copy(): Promise<void> {
    told = null;
    told = (await writeCopied(text)) ? 'copied' : 'failed';
  }
</script>

<div>
  <Button kind="quiet" onclick={() => void copy()}
    ><Icon name="copy" /><Msg key="kept.copy" /></Button
  >
  <Live role="status">
    {#if told === 'copied'}<p><Msg key="kept.copied" /></p>
    {:else if told === 'failed'}<p><Msg key="kept.copy_failed" /></p>{/if}
  </Live>
  {#if told === 'failed'}<p class="text" data-raw>{text}</p>{/if}
</div>

<style>
  div {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  p {
    margin: 0;
  }

  .text {
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--sunk);
    white-space: pre-line;
    overflow-wrap: anywhere;
    -webkit-user-select: all;
    user-select: all;
  }
</style>
