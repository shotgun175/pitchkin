<script lang="ts">
  import type { FailKind } from '../app/failed.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    /** Nothing when nobody could tell. */
    why?: FailKind | undefined;
    /** Loads the page again. */
    reload: () => void;
  };
  const { why = 'failed', reload }: Props = $props();
  const title = $derived(
    why === 'nowhere' ? t('error.nothing') : why === 'old' ? t('error.old') : t('error.title'),
  );
</script>

<!-- It never shows the text of the error, which may hold what somebody typed. -->
<Screen {title}>
  {#if why === 'old'}
    <Button onclick={reload}><Msg key="broken.go" /></Button>
  {:else}
    <Button href="/"><Msg key="error.home" /></Button>
  {/if}
</Screen>
