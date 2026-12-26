<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { bannersFor, LONG, type Shown } from '../app/banners.ts';
  import { isApplePhone, isInstalled } from '../app/device.ts';
  import { installHint, type InstallHint } from '../app/install.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { live } from '../app/live.svelte.ts';
  import type { Updates } from '../app/update.svelte.ts';
  import type { Unseen } from '../auth/unseen.svelte.ts';
  import { problemText } from '../auth/text.ts';
  import type { Settings } from '../db/defaults.ts';
  import type { SignupState } from '../db/settings.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import Banner from './Banner.svelte';
  import Button from './Button.svelte';
  import InstallHelp from './InstallHelp.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: Pick<
      App,
      | 'phase'
      | 'reason'
      | 'pending'
      | 'online'
      | 'last'
      | 'unsent'
      | 'discarded'
      | 'undropped'
      | 'full'
      | 'canSave'
      | 'config'
      | 'time'
      | 'identity'
      | 'refusedIn'
      | 'settings'
      | 'signup'
      | 'nextTry'
      | 'syncNow'
      | 'watchTime'
      | 'dismissDiscarded'
      | 'removeNobodys'
    >;
    update: Pick<Updates, 'state' | 'asked' | 'isBusy' | 'apply'>;
    leave: Pick<Leave, 'to'>;
    /** The path of the address. */
    path: string;
    /** Says that a form stays on the screen although nobody is here any more. */
    isKept?: boolean;
    /** The word for a person who may not have their recovery codes. */
    word?: Pick<Unseen, 'codes' | 'dismiss'> | undefined;
    /** The phone that this runs on. */
    device?: { hint: InstallHint; isInstalled: boolean; isApple: boolean };
  };
  const { app, update, leave, path, isKept = false, word, device }: Props = $props();

  /** While a sign-out waits, the app has no database to read. */
  const canRead = $derived(app.phase === 'ready' || (app.phase === 'signed_out' && !app.pending));
  const settings = $derived(
    canRead ? live<Settings | null>(() => app.settings.all(), null) : { value: null },
  );
  const begun = $derived(
    canRead ? live<SignupState | null>(() => app.signup.peek(app.time), null) : { value: null },
  );
  /** The screen on which a sign-up goes on, for who has no account here and is somewhere else. */
  const signup = $derived.by(() => {
    if (begun.value === null || (app.identity?.account ?? null) !== null) return null;
    const there = `/i/${begun.value.invite.id}`;
    return path === there ? null : there;
  });
  // Worked out anew once the app was installed from this tab.
  const {
    hint,
    isInstalled: isOnHomeScreen,
    isApple,
  } = $derived(
    device ?? { hint: installHint(), isInstalled: isInstalled(), isApple: isApplePhone() },
  );
  const banners = $derived(
    bannersFor({
      app,
      update: update.state,
      isKept,
      isInstalled: isOnHomeScreen,
      hint,
      isHome: path === '/',
      hasSignup: signup !== null,
      lacksCodes: (word?.codes ?? null) !== null,
      settings: settings.value,
    }),
  );
  const day = $derived(
    app.unsent.nobodys.oldest === null ? '' : formatDayOf(app.unsent.nobodys.oldest, i18n.region),
  );

  /** Says that what is added now is kept, to be sent later. */
  const isKeeping = $derived(app.canSave && !app.full);
  /** Says that somebody was here, and that only the server can say whether they still are. */
  const isUnsure = $derived(app.phase === 'ready' && !app.canSave);
  /** Says that the server takes nothing from this version. No tap changes that, and no wait. */
  const isTooOld = $derived(app.last?.status === 'refresh');
  /** How long nothing is sent, because the server or the last failure says so. A tap changes nothing then. */
  const wait = $derived(app.nextTry === 0 ? 0 : app.nextTry - app.time);
  $effect(() => (app.nextTry === 0 ? undefined : app.watchTime(app.nextTry - app.time)));

  /** The sheet that is open: the steps to the Home Screen, or what becomes of what is nobody's. */
  let sheet = $state<'install' | 'remove' | 'removed' | null>(null);
  /** How many changes the question was about, and then how many are gone. */
  let removing = $state(0);
  let isRemoving = $state(false);
  let hasFailed = $state(false);
  let isSending = $state(false);
  let isUpdating = $state(false);

  async function send(): Promise<void> {
    isSending = true;
    try {
      // i18n-lint words: the name of the trigger
      await app.syncNow('visible');
    } finally {
      isSending = false;
    }
  }

  async function bring(): Promise<void> {
    isUpdating = true;
    try {
      await update.apply();
    } finally {
      isUpdating = false;
    }
  }

  async function remove(): Promise<void> {
    isRemoving = true;
    hasFailed = false;
    try {
      removing = await app.removeNobodys();
      sheet = 'removed';
    } catch {
      hasFailed = true;
    } finally {
      isRemoving = false;
    }
  }

  /** Remembers a notice that the person has read. */
  const hideNotice = (id: string): Promise<void> =>
    app.settings.update(({ hiddenNotices }) => ({
      hiddenNotices: [...hiddenNotices.filter((each) => each !== id), id],
    }));

  const TONE: Record<Shown['kind'], 'info' | 'warn' | 'danger'> = {
    signing_out: 'warn',
    typed: 'danger',
    unsure: 'warn',
    expired: 'warn',
    signup: 'info',
    codes: 'warn',
    full: 'danger',
    undropped: 'warn',
    discarded: 'warn',
    nobodys: 'warn',
    later: 'info',
    refused: 'danger',
    unsent: 'warn',
    only_here: 'warn',
    install: 'info',
    notice: 'info',
    update: 'info',
    maintenance: 'info',
    offline: 'info',
  };

  /** What a banner can be put away with. */
  function dismissOf(shown: Shown): (() => void) | undefined {
    if (shown.kind === 'discarded') return () => void app.dismissDiscarded();
    if (shown.kind === 'codes') return () => word?.dismiss();
    if (shown.kind === 'install') return () => void app.settings.set({ installHiddenAt: app.time });
    if (shown.kind === 'notice') return () => void hideNotice(shown.notice.id);
    return undefined;
  }

  /** The button of a banner. */
  function actionOf({
    kind,
  }: Shown): { label: string; run: () => void; busy?: boolean; isLink?: boolean } | undefined {
    if (kind === 'signup' && signup !== null)
      return { label: t('banner.signup_go'), run: () => leave.to(signup) };
    if (kind === 'nobodys')
      return {
        label: t('banner.remove'),
        run: () => {
          removing = app.unsent.nobodys.count;
          hasFailed = false;
          sheet = 'remove';
        },
      };
    if (kind === 'refused') {
      // From one of the groups it leads on to the next, and from the last to the first, so that all are in reach.
      const all = app.refusedIn.map((g) => `/g/${g}`);
      const next = all[(all.indexOf(path) + 1) % all.length];
      // A button that leads to where the person is would do nothing.
      if (next === undefined || next === path) return undefined;
      return { label: t('banner.refused_go'), run: () => leave.to(next) };
    }
    if (kind === 'only_here' && app.online && !isTooOld && wait === 0)
      return { label: t('banner.send_now'), run: () => void send(), busy: isSending };
    if (kind === 'install' && (hint === 'ios' || hint === 'android'))
      return { label: t('banner.install_go'), run: () => (sheet = 'install'), isLink: true };
    if (kind === 'update' && update.state === 'ready' && !(update.asked && update.isBusy))
      return {
        label: t('banner.update_go'),
        run: () => void bring(),
        busy: isUpdating || update.asked,
      };
    return undefined;
  }
</script>

{#snippet expired()}
  {@const { kept, keptGuest } = app.unsent}
  {#if kept === 0}<Msg key="banner.expired" />
  {:else if keptGuest === kept}<Msg key="banner.expired_guest" args={{ n: kept }} />
  {:else if keptGuest === 0}<Msg key="banner.expired_account" args={{ n: kept }} />
  {:else}<Msg key="banner.expired_both" args={{ n: kept }} />{/if}
{/snippet}

{#snippet newer()}
  {#if update.state === 'held'}<Msg key="banner.update_held" />
  {:else if update.state === 'stuck'}<Msg key="banner.update_stuck" />
  {:else if update.asked && update.isBusy}<Msg key="banner.update_heard" />
  {:else if app.unsent.waiting > 0}<Msg key="banner.update_waiting" />
  {:else}<Msg key="banner.update" />{/if}
{/snippet}

{#snippet words(shown: Shown)}
  {#if shown.kind === 'signing_out'}
    <Msg key={app.reason === 'other_tab' ? 'banner.signing_out_tab' : 'banner.signing_out'} />
  {:else if shown.kind === 'typed'}<Msg key="banner.typed" />
  {:else if shown.kind === 'unsure'}<Msg key="banner.unsure" />
  {:else if shown.kind === 'expired'}{@render expired()}
  {:else if shown.kind === 'signup'}<Msg key="banner.signup" />
  {:else if shown.kind === 'codes'}{#if word?.codes}{problemText(word.codes)}{/if}
  {:else if shown.kind === 'full'}<Msg key="banner.full" />
  {:else if shown.kind === 'undropped'}
    <Msg key="banner.undropped" args={{ n: app.undropped }} />
  {:else if shown.kind === 'discarded'}
    <Msg key="banner.discarded" args={{ n: app.discarded }} />
  {:else if shown.kind === 'nobodys'}
    <Msg key="banner.nobodys" args={{ n: app.unsent.nobodys.count, day: { raw: day } }} />
  {:else if shown.kind === 'later'}
    <Msg key={app.unsent.over24h ? 'banner.later_long' : 'banner.later'} />
  {:else if shown.kind === 'refused'}
    <Msg key="banner.refused" args={{ n: app.unsent.blocked }} />
  {:else if shown.kind === 'unsent'}<Msg key="banner.unsent" />
  {:else if shown.kind === 'only_here'}
    <Msg
      key={isApple ? 'banner.only_here_apple' : 'banner.only_here'}
      args={{ n: app.unsent.waiting }}
    />
    {#if app.online && !isTooOld && wait > LONG}<Msg key="banner.again_later" />
    {:else if app.online && !isTooOld && wait > 0}<Msg key="banner.again_soon" />{/if}
  {:else if shown.kind === 'install'}
    {#if hint === 'safari'}<Msg key="banner.install_safari" />
    {:else if hint === 'chrome'}<Msg key="banner.install_chrome" />
    {:else}<Msg key="banner.install" />{/if}
  {:else if shown.kind === 'notice'}<bdi data-raw>{shown.notice.text}</bdi>
  {:else if shown.kind === 'update'}{@render newer()}
  {:else if shown.kind === 'maintenance'}
    <Msg key="banner.maintenance" />
    {#if isKeeping}<Msg key="banner.maintenance_kept" />{/if}
  {:else}
    <Msg key="banner.offline" />
    {#if isKeeping}<Msg key="banner.offline_kept" />
    {:else if isUnsure}<Msg key="banner.offline_off" />{/if}
  {/if}
{/snippet}

{#if banners.length > 0}
  <div class="banners">
    {#each banners as shown (shown.kind === 'notice' ? shown.notice.id : shown.kind)}
      {@const dismiss = dismissOf(shown)}
      {@const more = dismiss && { ondismiss: dismiss, dismissLabel: t('banner.dismiss') }}
      <!-- The name is for the tests, which read no words in the languages that they do not know. -->
      <div data-banner={shown.kind}>
        <Banner tone={TONE[shown.kind]} action={actionOf(shown)} {...more}>
          <p>{@render words(shown)}</p>
        </Banner>
      </div>
    {/each}
  </div>
{/if}

<InstallHelp
  open={sheet === 'install'}
  {hint}
  isWaiting={app.unsent.waiting > 0}
  isGuest={app.identity?.account === null}
  onclose={() => (sheet = null)}
/>
<Sheet
  open={sheet === 'remove'}
  title={t('banner.remove_title', { n: removing })}
  onclose={() => (sheet = null)}
>
  <p><Msg key="banner.remove_body" /></p>
  <Live role="alert"
    >{#if hasFailed}<p><Msg key="banner.remove_failed" /></p>{/if}</Live
  >
  {#snippet actions()}
    <Button kind="quiet" onclick={() => (sheet = null)}><Msg key="banner.remove_keep" /></Button>
    <Button kind="danger" busy={isRemoving} onclick={() => void remove()}
      ><Msg key="banner.remove" /></Button
    >
  {/snippet}
</Sheet>
<Sheet
  open={sheet === 'removed'}
  title={t('banner.removed', { n: removing })}
  onclose={() => (sheet = null)}
>
  <Button onclick={() => (sheet = null)}><Msg key="banner.removed_ok" /></Button>
</Sheet>

<style>
  .banners {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    box-sizing: border-box;
    width: 100%;
    max-width: calc(560px + var(--sai-left) + var(--sai-right));
    margin: 0 auto;
    padding: calc(var(--space-3) + var(--sai-top)) max(var(--space-4), var(--sai-right)) 0
      max(var(--space-4), var(--sai-left));
  }
</style>
