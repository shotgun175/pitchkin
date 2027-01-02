<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import { outTo } from '../app/frame.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { focused, focusHeading, focusWrong, goesNext } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { hold } from '../app/update.svelte.ts';
  import { Entrance, type EntrancePorts, type Tried } from '../auth/entrance.svelte.ts';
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

  type Placed = 'forgot' | 'code' | 'unfinished';
  type Props = {
    app: App;
    leave: Pick<Leave, 'open' | 'done'>;
    /** Where the person came from, and goes when they are in. */
    from?: string;
    /**
     * The steps in the history of the browser, on a route of its own, so that the phone's Back leads from one to
     * all the ways. `at` is the step that the address stands for, if any.
     */
    steps?: { readonly at: Placed | null; open: (step: Placed) => void; back: () => void };
    ports?: Partial<Omit<EntrancePorts, 'app'>>;
  };
  const { app, leave, from = '/', steps, ports = {} }: Props = $props();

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
  // i18n-lint words: tells the phone what the last key of its keyboard does, which it words itself
  const KEY = { next: 'next', go: 'go' } as const;

  let email = $state('');
  let password = $state('');
  /** What had the focus when the form was sent. */
  let since: Element | null = null;
  const { step, running, told, question } = $derived(entrance);
  const at = $derived(steps?.at ?? null);
  const kept = $derived(question?.kind === 'kept' ? question : null);

  /** Says that something else is under way, beside which a button would do nothing. */
  const isOff = (at: Tried): boolean => running !== null && running !== at;

  /** Gives the password away: from then on it is nowhere on the page. */
  function take(): { email: string; password: string } {
    const given = { email, password };
    password = '';
    return given;
  }
  const send = submits(async () => {
    if (goesNext()) return false;
    since = focused();
    if (email.trim() === '') return entrance.lacks('email');
    return password === '' ? entrance.lacks('password') : entrance.password(take);
  });
  const goOn = (): void => {
    entrance.heard();
    leave.done(outTo(from));
  };
  function open(next: Exclude<Placed, 'unfinished'>): void {
    entrance.open(next);
    if (at !== next) steps?.open(next);
  }
  const back = (): void => (at === null ? entrance.open('ways') : steps?.back());

  /** What was typed must not be there when the page comes back out of the memory of the browser. */
  function hide(): void {
    password = '';
    entrance.forget();
  }

  $effect(() => () => entrance.leave());
  const saysIn = $derived(step === 'in');
  // What it says then is nowhere else, and a passkey may be under way: a page that loads again would lose both.
  // i18n-lint words: the name of the hold
  $effect(() => (saysIn ? hold('session') : undefined));
  // Each of them is told once when it turns true, whatever else changes in the app meanwhile.
  const canOffer = $derived(entrance.canOffer);
  const isDone = $derived(entrance.done);
  const isIn = $derived(isDone || step === 'in' || step === 'taken');
  $effect(() => {
    if (canOffer) untrack(() => void entrance.offer());
  });
  // The step goes out of the history first, or the way back would lead to the form.
  $effect(() => {
    if (isIn && at !== null) untrack(back);
  });
  $effect(() => {
    if (isDone && at === null) untrack(goOn);
  });
  /** Goes to the step that the history has gone to. */
  function follow(): void {
    if (isIn || step === (at ?? 'ways')) return;
    // The login is forgotten, so the way forward leads to nothing that could be finished.
    if (at === 'unfinished') return back();
    entrance.open(at ?? 'ways');
    // The login is being removed, and the answer to that belongs to this step.
    if (entrance.step === 'unfinished') steps?.open('unfinished');
  }
  let placed: Placed | null = null;
  $effect(() => {
    if (at === placed) return;
    placed = at;
    untrack(follow);
  });
  /** Gives the step an entry in the history to which an answer led, and takes it away with the step. */
  function place(): void {
    if (step === 'unfinished') steps?.open('unfinished');
    else if (at === 'unfinished') back();
  }
  let shown = untrack(() => entrance.step);
  $effect(() => {
    if (step === shown) return;
    shown = step;
    untrack(place);
    password = '';
    // The buttons of the last step are gone, and the focus with them.
    void tick().then(focusHeading);
  });
  $effect(() => {
    if (told?.isField) void tick().then(() => focusWrong(since));
  });
</script>

<svelte:window onpagehide={hide} />

{#snippet other()}
  <button type="button" class="link" disabled={running === 'login'} onclick={back}
    ><Msg key="signin.other" /></button
  >
{/snippet}
{#snippet failure(at: Tried)}
  {#if told?.at === at && (!told.isField || at === 'code')}
    {@const { again } = told}
    <Banner
      tone="danger"
      action={again === null ? undefined : { label: t('signin.again'), run: () => void again() }}
      >{problemText(told.problem)}</Banner
    >
  {/if}
{/snippet}

{#if step === 'ways'}
  <Screen title={t('signin.title')} back={outTo('/')}>
    {#if entrance.removed}<Banner tone="info"><Msg key="signin.removed" /></Banner>{/if}
    <Button
      busy={running === 'passkey'}
      disabled={isOff('passkey')}
      onclick={() => void entrance.passkey()}><Msg key="signin.passkey" /></Button
    >
    {@render failure('passkey')}
    <p class="or"><span><Msg key="signin.or" /></span></p>
    <form novalidate onsubmit={send}>
      <Field
        kind="email"
        label={t('signin.email')}
        autocomplete={FILL}
        enter={password === '' ? KEY.next : KEY.go}
        error={told?.at === 'email' ? problemText(told.problem) : undefined}
        bind:value={email}
      />
      <Field
        kind="password"
        label={t('signin.password')}
        showLabel={t('signin.show')}
        hideLabel={t('signin.hide')}
        enter={KEY.go}
        error={told?.at === 'password' && told.isField ? problemText(told.problem) : undefined}
        bind:value={password}
      />
      <Button kind="quiet" type="submit" busy={running === 'password'} disabled={isOff('password')}
        ><Msg key="signin.go" /></Button
      >
    </form>
    {@render failure('password')}
    <!-- Of a code that was still on its way when the person went back. -->
    {@render failure('code')}
    <div class="more">
      <button type="button" class="link" disabled={running !== null} onclick={() => open('forgot')}
        ><Msg key="signin.forgot" /></button
      >
      <button type="button" class="link" disabled={running !== null} onclick={() => open('code')}
        ><Msg key="signin.code" /></button
      >
    </div>
  </Screen>
{:else if step === 'forgot'}
  <Screen title={t('signin.forgot')} onback={back}>
    <p><Msg key="reset.hint" /></p>
    <ResetForm bind:email online={app.online} onsent={() => entrance.mailed()} />
    <div class="more">{@render other()}</div>
  </Screen>
{:else if step === 'mailed'}
  <Screen title={t('reset.sent_title')} onback={back}>
    <p><Msg key="reset.sent" /></p>
    <Button onclick={back}><Msg key="signin.go" /></Button>
  </Screen>
{:else if step === 'code'}
  <Screen title={t('signin.code')} onback={back}>
    <RecoveryForm {entrance} />
    <div class="more">{@render other()}</div>
  </Screen>
{:else if step === 'unfinished'}
  <Screen title={t('signin.unfinished')} onback={back}>
    <p><Msg key="auth.error.no_account" /></p>
    <PasteLink {leave} kind="main"><Msg key="signin.invite" /></PasteLink>
    <Button kind="quiet" busy={running === 'login'} onclick={() => void entrance.removeLogin()}
      ><Msg key="signin.remove" /></Button
    >
    {@render failure('login')}
    <div class="more">{@render other()}</div>
  </Screen>
{:else if step === 'taken'}
  <Screen title={t('signin.taken_title')}>
    <p><Msg key="signin.taken" /></p>
    <Button onclick={() => leave.done('/you')}><Msg key="signin.taken_go" /></Button>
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
  agree={t('kept.agree_signin', { n: kept?.ids.length ?? 0 })}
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

  .link:active:not(:disabled) {
    background: var(--tint);
  }

  .link:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
