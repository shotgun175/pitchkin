<script lang="ts">
  import { submits } from '../app/typing.ts';
  import type { Registration, View } from '../auth/registration.svelte.ts';
  import { problemText } from '../auth/text.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    registration: Registration;
    view: Extract<View, { at: 'verify' }>;
    /** What the person typed as their password, for a phone that has no login any more. */
    password: string;
  };
  let { registration, view, password = $bindable() }: Props = $props();

  /** Where the emails come from: people look for this in their junk folder. */
  // i18n-lint words: a part of an address
  const SENDER = 'firebaseapp.com';
  const { running, told, wrong, mailed } = $derived(registration);
  const go = submits(() => registration.tapped(() => (view.needsPassword ? password : undefined)));
</script>

<Screen title={t('verify.title')} back="/">
  <p>
    {#if view.mail === 'sent'}<Msg key="verify.sent" args={{ email: { raw: view.email } }} />
    {:else if view.mail === 'unsent'}<Msg
        key="verify.unsent"
        args={{ email: { raw: view.email } }}
      />
    {:else}<Msg key="verify.look" args={{ email: { raw: view.email } }} />{/if}
  </p>
  {#if view.mail !== 'unsent'}<p class="more">
      <Msg key="verify.junk" args={{ sender: SENDER }} />
    </p>{/if}
  {#if told !== null}
    {@const { again } = told}
    <Banner
      tone={told.at === 'tapped' && again === null ? 'warn' : 'danger'}
      action={again === null ? undefined : { label: t('signin.again'), run: () => void again() }}
      >{problemText(told.problem)}</Banner
    >
  {/if}
  <form novalidate onsubmit={go}>
    {#if view.needsPassword}
      <!-- The password manager needs to know whose password it is. -->
      <input
        class="unseen"
        type="text"
        autocomplete="username"
        value={view.email}
        readonly
        tabindex="-1"
        aria-hidden="true"
      />
      <Field
        kind="password"
        label={t('signin.password')}
        hint={t('verify.password_hint')}
        showLabel={t('signin.show')}
        hideLabel={t('signin.hide')}
        error={wrong.password === undefined
          ? undefined
          : wrong.password === 'missing'
            ? t('signup.password_missing')
            : problemText(wrong.password)}
        bind:value={password}
      />
    {/if}
    <Button type="submit" busy={running === 'tapped'}><Msg key="verify.tapped" /></Button>
  </form>
  {#if !view.needsPassword}
    <Button kind="quiet" busy={running === 'resend'} onclick={() => void registration.resend()}
      ><Msg key="verify.again" /></Button
    >
  {/if}
  <Live role="status">
    {#if mailed === 'resent'}<p><Msg key="verify.resent" /></p>
    {:else if mailed !== null}<p><Msg key="verify.wait" args={{ n: mailed.wait }} /></p>{/if}
  </Live>
  <button
    type="button"
    class="link"
    disabled={running !== null && running !== 'look'}
    onclick={() => void registration.another()}><Msg key="verify.other" /></button
  >
  <button
    type="button"
    class="link"
    disabled={running !== null && running !== 'look'}
    onclick={() => void registration.cancel()}><Msg key="verify.cancel" /></button
  >
</Screen>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  p {
    margin: 0;
  }

  .more {
    color: var(--text2);
  }

  .unseen {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  .link {
    align-self: center;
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
