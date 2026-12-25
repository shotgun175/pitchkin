<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { goHome } from '../app/page.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    app: Pick<App, 'reason' | 'lost' | 'pending' | 'online'>;
    /** Starts the app anew. */
    home?: () => void;
  };
  const { app, home = goHome }: Props = $props();

  const isEmptied = $derived(app.reason === 'emptied');
</script>

<Screen title={t(isEmptied ? 'ended.emptied_title' : 'ended.title')}>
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
  <!-- Without a network there is nothing to load: the app went from the phone with the rest. -->
  <Button disabled={!app.online} onclick={home}><Msg key="ended.go" /></Button>
  {#if !app.online}<p class="aside"><Msg key="ended.offline" /></p>{/if}
</Screen>

<style>
  .aside {
    color: var(--text2);
  }
</style>
