<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import type { InstallHint } from '../app/install.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { opened, type Link } from '../app/links.ts';
  import { live } from '../app/live.svelte.ts';
  import { focusHeading } from '../app/page.ts';
  import type { GroupSource } from '../groups/watch.svelte.ts';
  import type { LocalGroup } from '../sync';
  import Busy from './Busy.svelte';
  import Group from './Group.svelte';
  import Join from './Join.svelte';
  import Screen from './Screen.svelte';
  import { t } from '../i18n/index.svelte.ts';

  type Props = {
    app: GroupSource &
      Pick<
        App,
        | 'create'
        | 'canSave'
        | 'full'
        | 'remove'
        | 'sendAgain'
        | 'forgetGroup'
        | 'tried'
        | 'last'
        | 'asking'
        | 'enter'
        | 'finishSignOut'
        | 'askWho'
      >;
    leave: Pick<Leave, 'open' | 'done'>;
    /** The id of the group. The caller makes a new one of these for another group. */
    g: string;
    hint?: InstallHint;
  };
  const { app, leave, g, hint }: Props = $props();

  /** The link that was opened for this group, while its secret is needed. */
  const link = $derived(
    opened.link !== null && opened.link.kind === 'group' && opened.link.id === g
      ? opened.link
      : null,
  );
  const here = $derived.by((): { value: LocalGroup | null; ready: boolean } => {
    if (app.phase !== 'ready') return { value: null, ready: true };
    const { store } = app;
    return live(() => store.group(g), null);
  });
  /** Whether whoever is here is in the group; `wait` while the server may still say so. */
  const where = $derived.by(() => {
    // i18n-lint words: the name of the answer
    if (here.value !== null) return 'in';
    return here.ready && (app.phase !== 'ready' || app.tried) ? 'out' : 'wait';
  });

  /** The link whose screen stays, also when the group is on the phone by now or the link is used up. */
  let kept = $state.raw<Link | null>(null);
  const joins = $derived.by(() => {
    if (kept !== null && (link === null || link === kept)) return kept;
    return where === 'out' ? link : null;
  });

  // Whoever is in the group already has no use for the link. When it is not the one that the phone knows,
  // their place may have ended with the old one, and only a round can say so.
  let asked: Link | null = null;
  let before: App['last'] = null;
  // The group comes in the place of the screen for joining, and the router knows nothing of it.
  let hasJoined = false;
  $effect(() => {
    if (joins === null && hasJoined) void tick().then(focusHeading);
    hasJoined = joins !== null;
  });
  $effect(() => {
    const now = link;
    // Read each time, or a round that changes nothing on the phone would go unheard.
    const { last } = app;
    if (now === null || kept !== null || here.value === null) return;
    if (now.secret === here.value.member.link_secret) {
      opened.clear();
      return;
    }
    if (asked !== now) {
      asked = now;
      before = last;
      // i18n-lint words: the name of the trigger, the one that is content with no round from before this
      void untrack(() => app.syncNow('change'));
    } else if (last !== before && last?.status === 'done')
      void untrack(async () => {
        // What the screen reads comes a moment after the end of the round.
        const isIn = (await app.store.group(g).catch(() => null)) !== null;
        if (isIn && opened.link === now) opened.clear();
      });
  });
</script>

{#if joins !== null}
  {#key joins}
    <Join
      {app}
      {leave}
      link={joins}
      {...hint === undefined ? {} : { hint }}
      onstay={(stays) => (kept = stays)}
    />
  {/key}
{:else if link !== null && where === 'wait'}
  <Screen title={t('ui.loading')} back="/" tabs><Busy label={t('ui.loading')} /></Screen>
{:else}
  <Group {app} {leave} {g} />
{/if}
