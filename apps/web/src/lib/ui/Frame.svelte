<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import { tabOf, viewOf } from '../app/frame.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { focusHeading } from '../app/page.ts';
  import { askToKeep } from '../app/persist.ts';
  import type { Updates } from '../app/update.svelte.ts';
  import { Unseen } from '../auth/unseen.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Banners from './Banners.svelte';
  import Broken from './Broken.svelte';
  import Busy from './Busy.svelte';
  import Ended from './Ended.svelte';
  import TabBar from './TabBar.svelte';
  import Welcome from './Welcome.svelte';

  type Props = {
    app: App;
    update: Pick<Updates, 'state' | 'asked' | 'isBusy' | 'isHeld' | 'apply' | 'reload'>;
    leave: Pick<Leave, 'open' | 'to'>;
    /** The path of the address, which never holds a secret. */
    path: string;
    /** The screen of the route. */
    children: Snippet;
  };
  const { app, update, leave, path, children }: Props = $props();

  /** How long the app may take to start before it says that it does. */
  const QUIET = 400;
  let isSlow = $state(false);
  $effect(() => {
    const timer = setTimeout(() => (isSlow = true), QUIET);
    return () => clearTimeout(timer);
  });
  $effect(() => app.watchTime());

  // Whoever signs in later hears it on the screen for that.
  const word = untrack(() => new Unseen({ app }));
  $effect(() => {
    if (app.phase !== 'booting') untrack(() => void word.look());
  });
  $effect(() => {
    if (app.lostCodes > 0) untrack(() => void word.look(true));
  });

  // A session can end while somebody types. What they typed is nowhere else, so its screen stays until it
  // is left. What is typed into the welcome screen itself, such as a link, does not count.
  let endedWhileTyping = $state(false);
  let before: App['phase'] = 'booting';
  $effect.pre(() => {
    const { phase } = app;
    // i18n-lint words: the name of the hold
    const isTyping = update.isHeld('typing');
    untrack(() => {
      if (phase !== 'signed_out' || !isTyping) endedWhileTyping = false;
      else if (before === 'ready') endedWhileTyping = true;
      before = phase;
    });
  });

  // i18n-lint words: the name of the hold
  const hasCodes = $derived(update.isHeld('codes'));
  const view = $derived(viewOf(app.phase, path, endedWhileTyping, hasCodes));

  const isGuest = $derived(app.identity?.account === null);
  const tabs = $derived([
    { id: '/', href: '/', label: t('tab.groups'), icon: 'groups' as const },
    ...(isGuest
      ? []
      : [{ id: '/friends', href: '/friends', label: t('tab.friends'), icon: 'friends' as const }]),
    { id: '/activity', href: '/activity', label: t('tab.activity'), icon: 'activity' as const },
    { id: '/you', href: '/you', label: t('tab.you'), icon: 'you' as const },
  ]);
  const tab = $derived(app.phase === 'ready' ? tabOf(path) : null);

  // What the browser would throw away when the phone is full is worth a question from now on.
  $effect(() => {
    if (app.phase === 'ready') void askToKeep(app.settings).catch(() => undefined);
  });

  // The router sees to the focus when the address changes; here the screen does under the same address.
  let shown: string | null = null;
  $effect(() => {
    const next = view;
    untrack(() => {
      if (shown !== null && shown !== 'booting' && shown !== next) void tick().then(focusHeading);
      shown = next;
    });
  });
</script>

<div class="frame">
  <!-- Beside the codes nothing else is worth a word, whatever becomes of the session. -->
  {#if view !== 'booting' && view !== 'ending' && view !== 'ended' && !hasCodes}
    <Banners {app} {update} {leave} {path} isKept={endedWhileTyping} {word} />
  {/if}
  <div class="under">
    {#if view === 'booting'}
      {#if isSlow}<div class="alone"><Busy label={t('ui.loading')} /></div>{/if}
    {:else if view === 'ending'}
      <div class="alone"><Busy label={t('frame.ending')} /></div>
    {:else if view === 'ended'}
      <Ended {app} />
    {:else if view === 'broken'}
      <Broken {app} reload={() => update.reload()} />
    {:else if view === 'welcome'}
      <Welcome {leave} hasKept={app.unsent.keptGuest > 0} />
    {:else}
      {@render children()}
    {/if}
  </div>
  {#if tab !== null}<TabBar items={tabs} current={tab} />{/if}
</div>

<style>
  .frame,
  .under {
    display: flex;
    flex-direction: column;
  }

  .frame {
    min-height: 100vh;
    min-height: 100dvh;
  }

  .under {
    flex: 1 0 auto;
    min-width: 0;
  }

  /* A screen below banners is not as high as the page, and the notch is not above it. */
  .frame:has(> :global(.banners)) > .under {
    --screen: 0px;
    --over: 0px;
  }

  .alone {
    display: grid;
    flex: 1 0 auto;
    place-content: center;
  }
</style>
