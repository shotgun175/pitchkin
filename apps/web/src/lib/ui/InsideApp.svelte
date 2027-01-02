<!-- A word for who opened a link in the browser inside another app, such as a chat, with a way to take it along. -->
<script lang="ts">
  import { writeCopied } from '../app/clipboard.ts';
  import type { InstallHint } from '../app/install.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import MaskedLink from './MaskedLink.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    hint: InstallHint;
    /** The link, for the browser that keeps the person. */
    url: string;
    /** Why this is not the place, and where to go. */
    words: string;
  };
  const { hint, url, words }: Props = $props();

  /** What became of the tap that copies the link. */
  let copied = $state<'yes' | 'no' | null>(null);
  async function copy(): Promise<void> {
    copied = (await writeCopied(url)) ? 'yes' : 'no';
  }
</script>

{#if hint === 'safari' || hint === 'chrome'}
  <Banner tone="warn" action={{ label: t('join.copy_link'), run: () => void copy() }}>
    <p>
      {#if copied === 'yes'}<Msg key="join.inside_copied" />{:else}{words}{/if}
    </p>
  </Banner>
  {#if copied === 'no'}
    <p><Msg key="link.failed" /></p>
    <MaskedLink link={url} />
  {/if}
{/if}
