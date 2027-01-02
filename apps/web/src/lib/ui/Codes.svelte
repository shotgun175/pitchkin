<script lang="ts">
  import { writeCopied } from '../app/clipboard.ts';
  import { CODES_FILE, codesText } from '../auth/codes-file.ts';
  import { withoutTurns } from '../i18n/format.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';
  import Toggle from './Toggle.svelte';

  type Props = {
    /** The name of the account. */
    name: string;
    /** The codes. Nobody can show them again. */
    codes: readonly string[];
    /** When they were made. */
    at: number;
    /** Says that the person wanted no account any more when it was made. */
    isLate?: boolean;
    /** Where the app is. */
    origin?: string;
    /** Called when the person says that they have saved them. */
    ondone: () => void;
  };
  const {
    name,
    codes,
    at,
    isLate = false,
    origin = __PK_CONFIG__.origin,
    ondone,
  }: Props = $props();

  const text = $derived(codesText(name, codes, origin, at));
  /** The file, for as long as the codes are on the screen. */
  let file = $state('');
  $effect(() => {
    // i18n-lint words: the type of the file
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    file = url;
    return () => URL.revokeObjectURL(url);
  });

  let isSaved = $state(false);
  /** What became of the last of the three ways, as far as anybody here can know. */
  let told = $state<'offered' | 'filed' | 'copied' | 'failed' | null>(null);
  /** Counts the offers. A browser asks whether to save a password once its field is gone. */
  let offers = $state(0);

  /** Sends the form nowhere: a password manager sees that it was sent, and asks whether to save it. */
  function offer(event: SubmitEvent): void {
    event.preventDefault();
    offers += 1;
    told = 'offered';
  }
  async function copy(): Promise<void> {
    told = null;
    told = (await writeCopied(text)) ? 'copied' : 'failed';
  }
</script>

<Screen title={t('codes.title')}>
  {#if isLate}<Banner tone="warn"><Msg key="codes.late" /></Banner>{/if}
  <p><Msg key="codes.why" /></p>
  <p class="paper"><Msg key="codes.file.title" args={{ name: { raw: name } }} /><br />{origin}</p>
  <ol>
    {#each codes as code (code)}<li><code data-raw>{code}</code></li>{/each}
  </ol>
  <div class="ways">
    <Banner tone="warn"><Msg key="codes.picture" /></Banner>
    <form onsubmit={offer}>
      {#key offers}
        <!-- Nobody types here. It is there for the password manager alone, which saves what a form sends. -->
        <div class="unseen" aria-hidden="true">
          <label
            >{t('codes.username_label')}<input
              type="text"
              name="username"
              autocomplete="username"
              tabindex="-1"
              readonly
              value={t('codes.username', { name: withoutTurns(name) })}
            /></label
          >
          <label
            >{t('codes.password_label')}<input
              type="password"
              name="password"
              autocomplete="new-password"
              tabindex="-1"
              readonly
              value={codes.join(' ')}
            /></label
          >
        </div>
      {/key}
      <Button type="submit"><Msg key="codes.manager" /></Button>
    </form>
    <!-- ui-lint href: the address of a file that this page has made of the codes -->
    <Button kind="quiet" href={file} download={CODES_FILE} onclick={() => (told = 'filed')}
      ><Msg key="codes.download" /></Button
    >
    <Button kind="quiet" onclick={() => void copy()}><Msg key="codes.copy" /></Button>
    <Live role="status">
      {#if told === 'offered'}<p><Msg key="codes.offered" /></p>
      {:else if told === 'filed'}<p><Msg key="codes.filed" args={{ file: CODES_FILE }} /></p>
      {:else if told === 'copied'}<p><Msg key="codes.copied" /></p>
      {:else if told === 'failed'}<p><Msg key="codes.copy_failed" /></p>{/if}
    </Live>
    <Toggle label={t('codes.saved')} bind:checked={isSaved} />
    <Button disabled={!isSaved} onclick={ondone}><Msg key="codes.done" /></Button>
  </div>
</Screen>

<style>
  ol {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
    gap: var(--space-3) var(--space-4);
    margin: 0;
    padding: var(--space-3) var(--space-4);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    list-style: none;
  }

  /* With large letters a code takes two lines, which must stand closer than two codes. */
  li {
    line-height: 1.3;
  }

  code {
    font-family: ui-monospace, monospace;
    font-variant-numeric: slashed-zero;
    overflow-wrap: anywhere;
    user-select: all;
  }

  .ways,
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .ways :global(p) {
    margin: 0;
  }

  .unseen {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  .paper {
    display: none;
  }

  /* On paper stand the codes, whose they are and where they work. */
  @media print {
    .paper {
      display: block;
    }

    .ways {
      display: none;
    }

    ol {
      display: block;
      border: 0;
    }

    ol,
    .paper {
      background: white;
      color: black;
    }

    :global(.banners) {
      display: none;
    }
  }
</style>
