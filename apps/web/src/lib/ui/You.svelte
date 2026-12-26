<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { live } from '../app/live.svelte.ts';
  import { watchPage } from '../app/page.ts';
  import { useTheme } from '../app/theme.ts';
  import { DEFAULTS, type Settings } from '../db/defaults.ts';
  import { i18n, LOCALES, t, type MessageKey } from '../i18n/index.svelte.ts';
  import { nameOfLanguage } from '../i18n/intl.ts';
  import type { NoticesAnswer } from '../push/browser.ts';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Choice from './Choice.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Name from './Name.svelte';
  import Row from './Row.svelte';
  import Screen from './Screen.svelte';
  import SignOut from './SignOut.svelte';
  import Tile from './Tile.svelte';
  import Toggle from './Toggle.svelte';

  type Props = {
    app: Pick<
      App,
      | 'identity'
      | 'profile'
      | 'unsent'
      | 'store'
      | 'settings'
      | 'signOut'
      | 'hasNotices'
      | 'turnOnNotices'
      | 'turnOffNotices'
    >;
    /** Whether this browser and the Home Screen may be signed in together. */
    isShared?: boolean;
  };
  const { app, isShared }: Props = $props();

  type ChoiceOf<T> = { value: T; label: string; isRaw?: boolean };

  const isGuest = $derived(app.identity?.account === null);
  const settings = $derived.by(() => {
    const { settings: all } = app;
    return live(() => all.all(), DEFAULTS);
  });

  /** The other ways into the account, as far as the phone knows: the server says of no passkey that it is there. */
  const passkeys = $derived.by(() => {
    const { store } = app;
    const added = async (): Promise<number> =>
      (await store.events({ limit: Infinity })).filter(({ kind }) => kind === 'passkey.added')
        .length;
    return live(added, 0);
  });
  const hasOneWay = $derived(
    app.profile !== null && app.profile.email === null && passkeys.ready && passkeys.value === 0,
  );

  // i18n-lint words: the kinds of look
  const looksOf = (): ChoiceOf<Settings['theme']>[] => [
    { value: 'system', label: t('you.look.system') },
    { value: 'light', label: t('you.look.light') },
    { value: 'dark', label: t('you.look.dark') },
  ];
  // i18n-lint words: the kind that is no language
  const languagesOf = (): ChoiceOf<Settings['language']>[] => [
    { value: 'auto', label: t('you.language.auto') },
    ...LOCALES.map((value) => ({ value, label: nameOfLanguage(value), isRaw: true })),
  ];

  /** What was chosen here: it counts at once, also when the phone has no room to remember it. */
  let look = $state<Settings['theme'] | null>(null);
  let language = $state<Settings['language'] | null>(null);
  let isUnsaved = $state(false);

  /** Remembers a choice. */
  async function keep(choice: Partial<Settings>): Promise<void> {
    isUnsaved = false;
    try {
      await app.settings.set(choice);
    } catch {
      isUnsaved = true;
    }
  }
  function chooseLook(next: Settings['theme']): void {
    look = next;
    useTheme(next);
    void keep({ theme: next });
  }
  function chooseLanguage(next: Settings['language']): void {
    language = next;
    void i18n.use(next);
    void keep({ language: next });
  }

  /** What there is to say after each answer. Nothing where the switch says it all. */
  const ANSWERS: Record<NoticesAnswer, MessageKey | null> = {
    on: null,
    dismissed: null,
    offline: 'you.notices.offline',
    not_yet: 'you.notices.not_yet',
    denied: 'you.notices.denied',
    unsupported: 'you.notices.unsupported',
    install_first: 'you.notices.install',
  };
  /** Where the switch is while the app is at it. */
  let wanted = $state<boolean | null>(null);
  let said: MessageKey | null = $state(null);
  // A person can take the permission back in the settings of the phone, which tells nobody.
  let looks = $state(0);
  $effect(() =>
    watchPage((what) => {
      if (what === 'seen') looks += 1;
    }),
  );
  const hasNotices = $derived.by(() => {
    void looks;
    return app.hasNotices(settings.value);
  });

  /** Turns the notices on or off. The browser asks the person only if nothing is waited for before that. */
  async function switchNotices(next: boolean): Promise<void> {
    wanted = next;
    said = null;
    try {
      if (next) said = ANSWERS[await app.turnOnNotices()];
      else await app.turnOffNotices();
    } catch {
      said = 'you.unsaved';
    } finally {
      wanted = null;
    }
  }

  let isLeaving = $state(false);
</script>

<Screen title={t('tab.you')} tabs>
  {#if isGuest}
    <Card title={t('you.guest_title')}
      ><p><Msg key="you.guest" /></p>
      <Button href="/signin"><Msg key="welcome.signin" /></Button></Card
    >
  {:else if app.profile !== null}
    {@const { name, email } = app.profile}
    <Card>
      <div class="me">
        <Tile seed={app.identity?.account ?? ''} {name} />
        <div class="who">
          <Name {name} />
          {#if email !== null}<small data-raw>{email}</small>{/if}
        </div>
      </div>
      {#if hasOneWay}<p><Msg key="you.one_way" /></p>{/if}
    </Card>
  {/if}

  {#if settings.ready}
    <Card title={t('you.look_title')} rows>
      <Choice
        label={t('you.look_title')}
        options={looksOf()}
        value={look ?? settings.value.theme}
        onchoose={chooseLook}
      />
    </Card>
    {#if LOCALES.length > 1}
      <Card title={t('you.language_title')} rows>
        <Choice
          label={t('you.language_title')}
          options={languagesOf()}
          value={language ?? settings.value.language}
          onchoose={chooseLanguage}
        />
      </Card>
    {/if}
    {#if isUnsaved}
      <Live role="alert"><p class="failed"><Msg key="you.unsaved" /></p></Live>
    {/if}
    <!-- For now every notice is about an account, so a guest would be asked for a permission for nothing. -->
    {#if !isGuest}
      <Card>
        <Toggle
          label={t('you.notices')}
          hint={t('you.notices.hint')}
          busy={wanted !== null}
          bind:checked={() => wanted ?? hasNotices, (next) => void switchNotices(next)}
        />
        {#if said !== null}
          <Live role="status">
            <p class="said">
              <Icon name="info" />
              <!-- i18n-lint key: one of ANSWERS or you.unsaved, and none of them takes a value -->
              <span><Msg key={said} /></span>
            </p>
          </Live>
        {/if}
      </Card>
    {/if}
  {/if}

  <Card rows>
    <ul>
      <li><Row href="/help/safety"><Msg key="you.safety" /></Row></li>
      <li><Row href="/privacy"><Msg key="you.privacy" /></Row></li>
      <li><Row href="/you/about"><Msg key="about.title" /></Row></li>
    </ul>
  </Card>

  <Button kind="quiet" onclick={() => (isLeaving = true)}>
    {#if isGuest}<Msg key="signout.guest" />{:else}<Msg key="signout.account" />{/if}
  </Button>
</Screen>

<SignOut
  {app}
  open={isLeaving}
  onclose={() => (isLeaving = false)}
  {...isShared === undefined ? {} : { isShared }}
/>

<style>
  .me {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .who {
    flex: 1 1 0;
    min-width: 0;
  }

  .who small {
    display: block;
    color: var(--text2);
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
  }

  .failed {
    color: var(--owe);
  }

  .said {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }

  .said > span {
    flex: 1 1 0;
    min-width: 0;
  }
</style>
