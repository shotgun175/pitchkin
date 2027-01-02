<script lang="ts">
  import { deviceName } from '../app/device.ts';
  import { keepFocus } from '../app/page.ts';
  import type { Way } from '../auth/api.ts';
  import type { Problem } from '../auth/errors.ts';
  import { endPasskeys, passkeyAdd } from '../auth/passkey.ts';
  import { problemText } from '../auth/text.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    way: Way;
    /** Called when the passkey is there, or when the person wants none now. */
    ondone: () => void;
  };
  const { way, ondone }: Props = $props();

  /** After these the same button would only say the same again. */
  // i18n-lint words: codes of answers
  const OVER: readonly string[] = ['already', 'unsupported', 'fresh_signin_required'];

  let isBusy = $state(false);
  let problem = $state.raw<Problem | null>(null);
  /** Says that there is nothing to try again. */
  let isOver = $state(false);

  $effect(() => endPasskeys);

  async function add(): Promise<void> {
    isBusy = true;
    problem = null;
    try {
      const answer = await passkeyAdd(deviceName() ?? t('offer.device'), way);
      if (answer.ok) ondone();
      else {
        ({ problem } = answer);
        isOver = OVER.includes(answer.code);
        // The button goes then.
        if (isOver) keepFocus();
      }
    } finally {
      isBusy = false;
    }
  }
</script>

<!-- Asked right after somebody came in without a passkey. It stands in nobody's way: "Not now" is always there. -->
<Card title={t('offer.title')}>
  <p><Msg key="offer.body" /></p>
  {#if problem !== null}<Banner tone="warn">{problemText(problem)}</Banner>{/if}
  {#if isOver}
    <Button onclick={ondone}><Msg key="offer.go" /></Button>
  {:else}
    <Button busy={isBusy} onclick={() => void add()}><Msg key="offer.add" /></Button>
    <Button kind="quiet" onclick={ondone}><Msg key="offer.later" /></Button>
  {/if}
</Card>
