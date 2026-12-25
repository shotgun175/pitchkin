<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { goHome } from '../app/page.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Message from './Message.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    app: Pick<App, 'reason' | 'lost' | 'pending' | 'online'>;
    /** Starts the app anew. */
    home?: () => void;
  };
  const { app, home = goHome }: Props = $props();

  const title = $derived(
    app.reason === 'emptied'
      ? t('ended.emptied_title')
      : app.reason === 'unfinished'
        ? t('ended.unfinished_title')
        : t('ended.title'),
  );
</script>

<Message icon="info" {title}>
  <p>
    {#if app.reason === 'revoked'}<Msg key="ended.revoked" />
    {:else if app.reason === 'emptied'}<Msg key="ended.emptied" />
    {:else if app.reason === 'unfinished'}<Msg key="ended.unfinished" />
    {:else if app.reason === 'other_tab' && !app.pending}<Msg key="ended.other_tab" />
    {:else}<Msg key="ended.removed" />{/if}
  </p>
  {#if app.lost > 0}<p><strong><Msg key="ended.lost" args={{ n: app.lost }} /></strong></p>{/if}
  {#if app.pending || app.reason === 'offline'}
    <p>
      <Msg key={app.reason === 'other_tab' ? 'banner.signing_out_tab' : 'banner.signing_out'} />
    </p>
  {/if}
  <p class="aside"><Msg key="ended.history" /></p>
  {#snippet actions()}
    <!-- Without a network there is nothing to load: the app went from the phone with the rest. -->
    <Button disabled={!app.online} onclick={home}><Msg key="ended.go" /></Button>
    {#if !app.online}<p><Msg key="ended.offline" /></p>{/if}
  {/snippet}
</Message>

<style>
  .aside {
    color: var(--text2);
  }
</style>
