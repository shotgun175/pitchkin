<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { installHint, type InstallHint } from '../app/install.svelte.ts';
  import { inviteUrl, opened } from '../app/links.ts';
  import {
    focused,
    focusHeading,
    focusWrong,
    goesNext,
    isPageSeen,
    keepFocus,
    watchPage,
  } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { hold } from '../app/update.svelte.ts';
  import { firebaseClient } from '../auth/firebase.ts';
  import { Registration, type RegistrationPorts, type Wrong } from '../auth/registration.svelte.ts';
  import { problemText } from '../auth/text.ts';
  import { i18n, t, type MessageKey } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { systemClock } from '../ports/clock.ts';
  import Banner from './Banner.svelte';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Codes from './Codes.svelte';
  import Field from './Field.svelte';
  import InsideApp from './InsideApp.svelte';
  import KeptQuestion from './KeptQuestion.svelte';
  import Msg from './Msg.svelte';
  import PasteLink from './PasteLink.svelte';
  import ResetForm from './ResetForm.svelte';
  import Screen from './Screen.svelte';
  import VerifyEmail from './VerifyEmail.svelte';

  type Props = {
    app: App;
    leave: Pick<Leave, 'open' | 'done'>;
    /** The id in the address, which may be anything. */
    id: string;
    ports?: Partial<Omit<RegistrationPorts, 'app'>>;
    /** Where our links lead. */
    origin?: string;
    hint?: InstallHint;
  };
  const {
    app,
    leave,
    id,
    ports = {},
    origin = __PK_CONFIG__.origin,
    hint = installHint(),
  }: Props = $props();

  const registration = untrack(
    () =>
      new Registration(
        {
          app,
          firebase: firebaseClient(__PK_CONFIG__.firebase, (...what) => fetch(...what)),
          clock: systemClock,
          locale: () => i18n.locale,
          ...ports,
        },
        id,
      ),
  );
  const { view, running, told, wrong, question, isHere, isOwner } = $derived(registration);

  let password = $state('');
  // i18n-lint words: tells the phone what the last key of its keyboard does, which it words itself
  const KEY = { next: 'next', go: 'go' } as const;
  /** What had the focus when a form was sent, whichever it was. */
  let since: Element | null = null;
  const byPasskey = submits(() => registration.passkey());
  const byPassword = submits(async () => {
    if (goesNext()) return false;
    return registration.password(() => password);
  });

  /** What to say at a field, if anything. */
  const errorOf = (fault: Wrong[keyof Wrong], missing: string): string | undefined =>
    fault === 'missing' ? missing : fault && problemText(fault);
  const goSignIn = (): void => leave.done('/signin');
  /** Shows the other form. The button that leads there goes. */
  function choose(isByPassword: boolean): void {
    keepFocus();
    registration.choose(isByPassword);
  }

  /** What was typed must not be there when the page comes back out of the memory of the browser. */
  function hide(): void {
    password = '';
    registration.forget();
  }

  $effect(() => () => registration.leave());
  $effect(() => {
    const { link } = opened;
    // What it had no time for, or no use for, it takes once that has changed.
    void running;
    void isHere;
    untrack(() => registration.look(link));
  });
  $effect(() =>
    watchPage((what) => {
      if (what === 'seen' && isPageSeen()) void registration.glance();
    }),
  );
  const { hasLogin } = $derived(registration);
  // i18n-lint words: the name of the hold
  $effect(() => (hasLogin ? hold('signup') : undefined));

  $effect(() => {
    if (view.at === 'over') untrack(() => leave.done(registration.next));
  });
  const screen = $derived(isHere ? 'here' : view.at);
  let shown = untrack(() => screen);
  let isFirst = true;
  $effect(() => {
    if (screen === shown) return;
    // On the first screen the focus stays where the browser has it.
    const wasFirst = isFirst;
    isFirst = false;
    shown = screen;
    untrack(() => {
      if (screen !== 'reset' && screen !== 'form' && screen !== 'mailed') password = '';
    });
    if (!wasFirst) void tick().then(focusHeading);
  });
  $effect(() => {
    if (Object.keys(wrong).length > 0) void tick().then(() => focusWrong(since));
  });
</script>

<svelte:window onpagehide={hide} onsubmitcapture={() => (since = focused())} />

{#snippet failure()}
  {#if told !== null}
    {@const { again } = told}
    <Banner
      tone="danger"
      action={again === null ? undefined : { label: t('signin.again'), run: () => void again() }}
      >{problemText(told.problem)}</Banner
    >
  {/if}
{/snippet}
{#snippet link(key: MessageKey, run: () => void)}
  <!-- i18n-lint key: one of those that are given below -->
  <button type="button" class="link" disabled={running !== null} onclick={run}><Msg {key} /></button
  >
{/snippet}

{#if screen === 'here'}
  <Screen title={t('invite.here_title')}>
    <p>
      {#if app.profile?.name}<Msg key="invite.here" args={{ name: { raw: app.profile.name } }} />
      {:else}<Msg key="invite.here_nameless" />{/if}
    </p>
    <Button onclick={() => leave.done('/')}><Msg key="invite.home" /></Button>
  </Screen>
{:else if view.at === 'checking' || view.at === 'over'}
  <Screen><div class="busy"><Busy label={t('ui.loading')} /></div></Screen>
{:else if view.at === 'form'}
  <Screen title={t('invite.title')} back="/">
    {#if opened.link?.kind === 'invite' && opened.link.id === id}
      <InsideApp
        {hint}
        url={inviteUrl(origin, opened.link.id, opened.link.secret)}
        words={t(hint === 'safari' ? 'invite.inside_safari' : 'invite.inside_chrome')}
      />
    {/if}
    <p><Msg key={isOwner ? 'invite.owner' : 'invite.line'} /></p>
    {#if app.phase === 'ready'}<p><Msg key="invite.guest" /></p>{/if}
    <form novalidate onsubmit={registration.isByPassword ? byPassword : byPasskey}>
      <Field
        label={t('signup.name')}
        hint={t('signup.name_hint')}
        autocomplete="name"
        enter={registration.isByPassword && registration.email === '' ? KEY.next : KEY.go}
        error={errorOf(wrong.name, t('signup.name_missing'))}
        bind:value={registration.name}
      />
      {#if registration.isByPassword}
        <Field
          kind="email"
          label={t('signin.email')}
          autocomplete="username"
          enter={password === '' ? KEY.next : KEY.go}
          error={errorOf(wrong.email, t('signup.email_missing'))}
          bind:value={registration.email}
        />
        <Field
          kind="new-password"
          label={t('signin.password')}
          hint={t('signup.password_hint')}
          showLabel={t('signin.show')}
          hideLabel={t('signin.hide')}
          enter={KEY.go}
          error={errorOf(wrong.password, t('signup.password_missing'))}
          bind:value={password}
        />
        <Button type="submit" busy={running === 'password'}><Msg key="signup.go" /></Button>
      {:else}
        <Button type="submit" busy={running === 'passkey'}><Msg key="signup.passkey" /></Button>
        <p class="hint"><Msg key="signup.passkey_hint" /></p>
      {/if}
    </form>
    {@render failure()}
    <div class="more">
      {#if told?.canReset}{@render link('signup.reset', () => registration.open('reset'))}{/if}
      {#if !isOwner}
        {#if registration.isByPassword}
          {@render link('signup.by_passkey', () => choose(false))}
        {:else}{@render link('signup.by_password', () => choose(true))}{/if}
      {/if}
      {@render link('signup.signin', goSignIn)}
    </div>
  </Screen>
{:else if view.at === 'verify'}
  <VerifyEmail {registration} {view} bind:password />
{:else if view.at === 'codes'}
  <Codes
    name={view.name}
    codes={view.codes}
    at={view.made}
    isLate={view.isLate}
    ondone={() => void registration.finish()}
  />
{:else if view.at === 'taken'}
  <Screen title={t('signin.taken_title')}>
    <p><Msg key="invite.taken" /></p>
    <Button onclick={() => leave.done('/you')}><Msg key="signin.taken_go" /></Button>
  </Screen>
{:else if view.at === 'reset'}
  <Screen title={t('signup.reset')}>
    <p><Msg key="reset.hint" /></p>
    <ResetForm
      bind:email={registration.email}
      online={app.online}
      onsent={() => registration.open('mailed')}
    />
    <div class="more">{@render link('signup.back', () => registration.open('form'))}</div>
  </Screen>
{:else if view.at === 'mailed'}
  <Screen title={t('reset.sent_title')}>
    <p><Msg key="reset.sent" /></p>
    <Button onclick={() => registration.open('form')}><Msg key="signup.back" /></Button>
  </Screen>
{:else if view.at === 'signin'}
  <Screen title={t('invite.signin_title')} back="/">
    <p>{problemText(view.problem)}</p>
    <Button onclick={goSignIn}><Msg key="signin.go" /></Button>
    <div class="more">{@render link('invite.retry', () => void registration.again())}</div>
  </Screen>
{:else if view.at === 'unchecked'}
  <Screen title={t('invite.unchecked')} back="/">
    <p>{problemText(view.problem)}</p>
    <Button onclick={() => void registration.again()}><Msg key="signin.again" /></Button>
  </Screen>
{:else if view.at === 'stopped'}
  <Screen title={t('invite.stopped')} back="/">
    <p>{problemText(view.problem)}</p>
    <PasteLink {leave} kind="main"><Msg key="invite.paste" /></PasteLink>
    <Button kind="quiet" onclick={goSignIn}><Msg key="signin.go" /></Button>
  </Screen>
{:else if view.at === 'none'}
  <Screen title={t('invite.none_title')} back="/">
    <p><Msg key="invite.none" /></p>
    <PasteLink {leave} kind="main"><Msg key="invite.paste" /></PasteLink>
  </Screen>
{:else if view.at === 'dead' && view.why === 'used'}
  <Screen title={t('invite.used_title')} back="/">
    <p><Msg key="invite.used" /></p>
    <p><Msg key="invite.used_signin" /></p>
    <Button onclick={goSignIn}><Msg key="signin.go" /></Button>
  </Screen>
{:else if view.at === 'dead' && view.why === 'expired'}
  <Screen title={t('invite.expired_title')} back="/"><p><Msg key="invite.expired" /></p></Screen>
{:else if view.at === 'dead' && view.why === 'revoked'}
  <Screen title={t('invite.revoked_title')} back="/"><p><Msg key="invite.revoked" /></p></Screen>
{:else}
  <Screen title={t('invite.invalid_title')} back="/">
    <p><Msg key="invite.invalid" /></p>
    <PasteLink {leave} kind="main"><Msg key="invite.paste" /></PasteLink>
  </Screen>
{/if}

<KeptQuestion
  count={question?.ids.length ?? null}
  body={t('kept.body_signup', {
    n: question?.ids.length ?? 0,
    day: question === null ? '' : formatDayOf(question.oldest, i18n.region),
  })}
  agree={t('kept.agree_signup', { n: question?.ids.length ?? 0 })}
  {leave}
  onagree={() => void registration.agree()}
  onclose={() => registration.close()}
/>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .hint {
    color: var(--text2);
  }

  .busy {
    display: grid;
    flex: 1 0 auto;
    place-content: center;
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

  .link:disabled {
    color: var(--text2);
    text-decoration: none;
    cursor: default;
  }
</style>
