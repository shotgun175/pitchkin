<script lang="ts">
  import type { FailKind } from '../app/failed.ts';
  import { outTo } from '../app/frame.ts';
  import { isAt } from '../app/page.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Message from './Message.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    /** Nothing when nobody could tell. */
    why?: FailKind | undefined;
    /** Loads the page again. It may have to ask for something first. */
    reload: () => Promise<void>;
  };
  const { why = 'failed', reload }: Props = $props();
  let isBusy = $state(false);
  const title = $derived(
    why === 'nowhere' ? t('error.nothing') : why === 'old' ? t('error.old') : t('error.title'),
  );

  /** The way out. When the screen of the link that is open has failed itself, only the start leads out of it. */
  const out = $derived(isAt(outTo('/')) ? '/' : outTo('/'));

  async function again(): Promise<void> {
    isBusy = true;
    await reload();
  }
</script>

<!-- It never shows the text of the error, which may hold what somebody typed. -->
<Message icon={why === 'failed' ? 'warning' : 'info'} {title}>
  {#if why === 'nowhere'}<p><Msg key="error.link" /></p>{/if}
  {#snippet actions()}
    {#if why === 'old'}
      <Button busy={isBusy} onclick={() => void again()}><Msg key="error.again" /></Button>
    {:else}
      <!-- ui-lint href: the start, or a path made of a group id -->
      <Button href={out}><Msg key="error.home" /></Button>
    {/if}
  {/snippet}
</Message>
