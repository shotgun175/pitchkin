<script lang="ts">
  import { tick } from 'svelte';
  import { focused, focusWrong } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { askReset } from '../auth/reset.ts';
  import { problemText } from '../auth/text.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    /** What was typed as the email on the screen before. */
    email: string;
    online: boolean;
    /** Called when the server took the email, whether it knows it or not. */
    onsent: () => void;
  };
  let { email = $bindable(), online, onsent }: Props = $props();

  let isBusy = $state(false);
  let told = $state.raw<Awaited<ReturnType<typeof askReset>>>(null);

  async function ask(): Promise<boolean> {
    if (isBusy) return false;
    const since = focused();
    isBusy = true;
    told = null;
    try {
      told = await askReset(email, i18n.locale, online);
    } finally {
      isBusy = false;
    }
    if (told !== null) {
      const { isField } = told;
      await tick();
      if (isField) focusWrong(since);
      return false;
    }
    onsent();
    return true;
  }
</script>

<form novalidate onsubmit={submits(ask)}>
  <Field
    kind="email"
    label={t('signin.email')}
    error={told?.isField ? problemText(told.problem) : undefined}
    autocomplete="username"
    bind:value={email}
  />
  <Button type="submit" busy={isBusy}><Msg key="reset.go" /></Button>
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
