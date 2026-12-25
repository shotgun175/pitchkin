<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { focusHeading } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { Entrance, type EntrancePorts } from '../auth/entrance.svelte.ts';
  import { firebaseClient } from '../auth/firebase.ts';
  import { hasPlatformPasskey } from '../auth/passkey.ts';
  import { problemText } from '../auth/text.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { systemClock } from '../ports/clock.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import KeptQuestion from './KeptQuestion.svelte';
  import Msg from './Msg.svelte';
  import PasskeyOffer from './PasskeyOffer.svelte';
  import PasteLink from './PasteLink.svelte';
  import RecoveryForm from './RecoveryForm.svelte';
  import ResetForm from './ResetForm.svelte';
  import Screen from './Screen.svelte';
  import UnsentQuestion from './UnsentQuestion.svelte';

  type Props = {
    app: App;
    leave: Pick<Leave, 'open' | 'done'>;
    /** Where the person came from, and goes when they are in. */
    from?: string;
    ports?: Partial<Omit<EntrancePorts, 'app'>>;
  };
  const { app, leave, from = '/', ports = {} }: Props = $props();

  const entrance = untrack(
    () =>
      new Entrance({
        app,
        firebase: firebaseClient(__PK_CONFIG__.firebase, (...what) => fetch(...what)),
        clock: systemClock,
        locale: () => i18n.locale,
        hasPasskey: hasPlatformPasskey,
        ...ports,
      }),
  );

  // i18n-lint words: tells the browser to offer the passkeys of the phone below the field
  const FILL = 'username webauthn';

  let email = $state('');
  let password = $state('');
  const { step, running, told, question } = $derived(entrance);
  const kept = $derived(question?.kind === 'kept' ? question : null);

  /** Gives the password away: from then on it is nowhere on the page. */
  function take(): { email: string; password: string } {
    const given = { email, password };
    password = '';
    return given;
  }
  const send = submits(() => entrance.password(take));
  const goOn = (): void => leave.done(from);

  /** What was typed must not be there when the page comes back out of the memory of the browser. */
  function hide(): void {
    password = '';
    entrance.forget();
  }

  $effect(() => () => entrance.leave());
  // Each of them is told once when it turns true, whatever else changes in the app meanwhile.
  const canOffer = $derived(entrance.canOffer);
  const isDone = $derived(entrance.done);
  $effect(() => {
    if (canOffer) untrack(() => void entrance.offer());
  });
  $effect(() => {
    if (isDone) untrack(goOn);
  });
  let shown = untrack(() => entrance.step);
  $effect(() => {
    if (step === shown) return;
    shown = step;
    password = '';
    // The buttons of the last step are gone, and the focus with them.
    void tick().then(focusHeading);
  });
</script>

<svelte:window onpagehide={hide} />

{#snippet other()}
  <button type="button" class="link" onclick={() => entrance.open('ways')}
    ><Msg key="signin.other" /></button
  >
{/snippet}
{#snippet failure(at: 'passkey' | 'password' | 'login')}
  {#if told?.at === at && !told.isField}
    {@const { again } = told}
    <Banner
      tone="danger"
      action={again === null ? undefined : { label: t('signin.again'), run: () => void again() }}
      >{problemText(told.problem)}</Banner
    >
  {/if}
{/snippet}

{#if step === 'ways'}
  <Screen title={t('signin.title')} back="/">
    {#if entrance.removed}<Banner tone="info"><Msg key="signin.removed" /></Banner>{/if}
    <Button busy={running === 'passkey'} onclick={() => void entrance.passkey()}
      ><Msg key="signin.passkey" /></Button
    >
    {@render failure('passkey')}
    <p class="or"><span><Msg key="signin.or" /></span></p>
    <form novalidate onsubmit={send}>
      <Field kind="email" label={t('signin.email')} autocomplete={FILL} bind:value={email} />
      <Field
        kind="password"
        label={t('signin.password')}
        showLabel={t('signin.show')}
        hideLabel={t('signin.hide')}
        error={told?.at === 'password' && told.isField ? problemText(told.problem) : undefined}
        bind:value={password}
      />
      <Button kind="quiet" type="submit" busy={running === 'password'}
        ><Msg key="signin.go" /></Button
      >
    </form>
    {@render failure('password')}
    <div class="more">
      <button type="button" class="link" onclick={() => entrance.open('forgot')}
        ><Msg key="signin.forgot" /></button
      >
      <button type="button" class="link" onclick={() => entrance.open('code')}
        ><Msg key="signin.code" /></button
      >
    </div>
  </Screen>
{:else if step === 'forgot'}
  <Screen title={t('signin.forgot')}>
    <p><Msg key="reset.hint" /></p>
    <ResetForm bind:email online={app.online} onsent={() => entrance.mailed()} />
    <div class="more">{@render other()}</div>
  </Screen>
{:else if step === 'mailed'}
  <Screen title={t('reset.sent_title')}>
    <p><Msg key="reset.sent" /></p>
    <Button onclick={() => entrance.open('ways')}><Msg key="signin.go" /></Button>
  </Screen>
{:else if step === 'code'}
  <Screen title={t('signin.code')}>
    <RecoveryForm {entrance} />
    <div class="more">{@render other()}</div>
  </Screen>
{:else if step === 'unfinished'}
  <Screen title={t('signin.unfinished')}>
    <p><Msg key="auth.error.no_account" /></p>
    <PasteLink {leave} kind="main"><Msg key="signin.invite" /></PasteLink>
    <Button kind="quiet" busy={running === 'login'} onclick={() => void entrance.removeLogin()}
      ><Msg key="signin.remove" /></Button
    >
    {@render failure('login')}
    <div class="more">{@render other()}</div>
  </Screen>
{:else}
  <Screen title={t('signin.in')}>
    {#if entrance.after?.usedCode}<p><Msg key="signin.code_used" /></p>{/if}
    {#if entrance.after?.codes}<Banner tone="warn">{problemText(entrance.after.codes)}</Banner>{/if}
    {#if entrance.after?.offer}<PasskeyOffer way={entrance.way} ondone={goOn} />
    {:else}<Button onclick={goOn}><Msg key="offer.go" /></Button>{/if}
  </Screen>
{/if}

<KeptQuestion
  count={kept?.ids.length ?? null}
  body={t('kept.body_signin', {
    n: kept?.ids.length ?? 0,
    day: kept === null ? '' : formatDayOf(kept.oldest, i18n.region),
  })}
  agree={t('kept.agree_signin')}
  {leave}
  onagree={() => void entrance.agree()}
  onclose={() => entrance.close()}
/>
<UnsentQuestion
  question={question?.kind === 'unsent' ? question : null}
  busy={running !== null}
  onagain={() => void entrance.sendFirst()}
  onanyway={() => void entrance.agree()}
  onclose={() => entrance.close()}
/>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .or {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    color: var(--text2);
  }

  .or::before,
  .or::after {
    flex: 1;
    border-block-start: 1px solid var(--line);
    content: '';
  }

  .more {
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .link {
    min-width: 44px;
    min-height: 44px;
    padding: var(--space-2) var(--space-3);
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }

  .link:active {
    background: var(--tint);
  }
</style>
