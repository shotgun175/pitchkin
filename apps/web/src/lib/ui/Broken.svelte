<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Message from './Message.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    app: Pick<App, 'reason' | 'stranded'>;
    /** Loads the page again. */
    reload: () => void;
  };
  const { app, reload }: Props = $props();
</script>

<Message icon="warning" title={t('broken.title')}>
  <p><Msg key={app.reason === 'locks' ? 'broken.locks' : 'broken.storage'} /></p>
  {#if app.stranded === null}
    <p><Msg key="broken.maybe" /></p>
  {:else if app.stranded > 0}
    <p><Msg key="broken.stranded" args={{ n: app.stranded }} /></p>
  {/if}
  {#snippet actions()}
    <Button onclick={reload}><Msg key="broken.go" /></Button>
  {/snippet}
</Message>
