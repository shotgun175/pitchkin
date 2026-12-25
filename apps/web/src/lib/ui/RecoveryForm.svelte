<script lang="ts">
  import { tick } from 'svelte';
  import { focused, focusWrong } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { problemText } from '../auth/text.ts';
  import type { Entrance } from '../auth/entrance.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Msg from './Msg.svelte';

  type Props = { entrance: Pick<Entrance, 'code' | 'lacks' | 'told' | 'running'> };
  const { entrance }: Props = $props();

  let code = $state('');
  const told = $derived(entrance.told?.at === 'code' ? entrance.told : null);

  /** Gives the code away: from then on it is nowhere on the page. */
  function take(): string {
    const given = code;
    code = '';
    return given;
  }
  /** What had the focus when the form was sent. */
  let since: Element | null = null;
  const send = submits(async () => {
    since = focused();
    return code.trim() === '' ? entrance.lacks('code') : entrance.code(take);
  });
  $effect(() => {
    if (told?.isField) void tick().then(() => focusWrong(since));
  });
</script>

<svelte:window onpagehide={() => (code = '')} />

<form novalidate onsubmit={send}>
  <Field
    kind="code"
    label={t('signin.code_label')}
    hint={t('signin.code_hint')}
    error={told?.isField ? problemText(told.problem) : undefined}
    bind:value={code}
  />
  <Button type="submit" busy={entrance.running === 'code'}><Msg key="signin.go" /></Button>
</form>
{#if told !== null && !told.isField}
  <Banner tone="danger">{problemText(told.problem)}</Banner>
{/if}

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
</style>
