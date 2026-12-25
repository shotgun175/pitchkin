<script lang="ts">
  import { canPromptInstall, promptInstall, type InstallHint } from '../app/install.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    open: boolean;
    hint: InstallHint;
    /** Says that something was not sent yet. It would stay behind in the browser. */
    isWaiting: boolean;
    isGuest: boolean;
    onclose: () => void;
  };
  const { open, hint, isWaiting, isGuest, onclose }: Props = $props();

  // Asked anew each time that the sheet opens: the browser may have made its offer meanwhile.
  const canPrompt = $derived(open && hint === 'android' && canPromptInstall());

  function prompt(): void {
    void promptInstall().catch(() => undefined);
    onclose();
  }
</script>

<Sheet {open} title={t('install.title')} {onclose}>
  {#if isWaiting}<p class="first"><Msg key="install.waiting" /></p>{/if}
  {#if !canPrompt}
    <ol>
      {#if hint === 'ios'}
        <li>
          <span class="sign"><Icon name="share" /></span><span><Msg key="install.ios_share" /></span
          >
        </li>
        <li>
          <span class="sign"><Icon name="plus" /></span><span><Msg key="install.ios_add" /></span>
        </li>
        <li>
          <span class="sign"><Icon name="check" /></span><span><Msg key="install.ios_done" /></span>
        </li>
      {:else}
        <li>
          <span class="sign"><Icon name="more" /></span><span
            ><Msg key="install.android_menu" /></span
          >
        </li>
        <li>
          <span class="sign"><Icon name="plus" /></span><span
            ><Msg key="install.android_add" /></span
          >
        </li>
        <li>
          <span class="sign"><Icon name="check" /></span><span
            ><Msg key="install.android_open" /></span
          >
        </li>
      {/if}
    </ol>
  {/if}
  {#if hint === 'ios'}
    <p><Msg key={isGuest ? 'install.then_paste' : 'install.then_signin'} /></p>
  {/if}
  {#snippet actions()}
    {#if canPrompt}
      <Button onclick={prompt}><Msg key="install.prompt" /></Button>
    {:else}
      <Button onclick={onclose}><Msg key="install.ok" /></Button>
    {/if}
  {/snippet}
</Sheet>

<style>
  .first {
    padding: var(--space-3) var(--space-4);
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: var(--warn);
  }

  ol {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  li > span:last-child {
    min-width: 0;
  }

  .sign {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-control);
    background: var(--tint);
    color: var(--accent);
  }
</style>
