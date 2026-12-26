<script lang="ts">
  import type { Question } from '../auth/entrance.svelte.ts';
  import { problemText } from '../auth/text.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    /** What was not sent; null while there is nothing to ask. */
    question: Question | null;
    /** Says that it is being tried once more. */
    busy: boolean;
    onagain: () => void;
    onanyway: () => void;
    onclose: () => void;
  };
  const { question, busy, onagain, onanyway, onclose }: Props = $props();
  const n = $derived(question?.ids.length ?? 0);
  const waiting = $derived(question?.waiting ?? 0);
</script>

<!-- For a guest who is here: what is still on the phone may be lost, and only the server knows whether. -->
<Sheet open={question !== null} title={t('unsent.title', { n })} {onclose}>
  <p><Msg key="unsent.body" args={{ n }} /></p>
  {#if question?.isStuck}
    <Live role="status">
      <p class="stuck">
        {#if question.why === null}<Msg key="unsent.stuck" />{:else}{problemText(question.why)}{/if}
      </p>
    </Live>
  {/if}
  {#snippet actions()}
    <!-- What the server has refused it would refuse again. -->
    {#if waiting > 0}
      <Button {busy} onclick={onagain}><Msg key="unsent.again" args={{ n: waiting }} /></Button>
    {/if}
    <Button kind="danger" disabled={busy} onclick={onanyway}><Msg key="unsent.anyway" /></Button>
  {/snippet}
</Sheet>

<style>
  .stuck {
    margin: 0;
    font-weight: 600;
  }
</style>
