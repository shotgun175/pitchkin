<script lang="ts">
  import type { PhoneOp } from '@pitchkin/engine';
  import { untrack } from 'svelte';
  import type { App, ChangeAnswer } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { keepFocus } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { groupNameProblem } from '../groups/names.ts';
  import { groupBase, groupLifeOp, setGroupOp, type Base } from '../groups/ops.ts';
  import { refusalKey } from '../groups/view.ts';
  import { watchGroup, type GroupSource } from '../groups/watch.svelte.ts';
  import { i18n, t, type MessageKey } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { systemClock } from '../ports/clock.ts';
  import { systemRng } from '../ports/rng.ts';
  import { viewGroup, type GroupView } from '../sync';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Field from './Field.svelte';
  import GroupGone from './GroupGone.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: GroupSource & Pick<App, 'canSave' | 'change' | 'forgetGroup'>;
    leave: Pick<Leave, 'open' | 'done'>;
    /** The id of the group. The caller makes a new one of these for another group. */
    g: string;
  };
  const { app, leave, g }: Props = $props();

  /** The name and the state of the group that the field was filled from. */
  let start = $state.raw<{ name: string; base: Base } | null>(null);
  let name = $state('');
  const isChanged = $derived(start !== null && name !== start.name);
  const group = watchGroup(
    untrack(() => app),
    untrack(() => g),
    () => isChanged,
  );
  const { view } = $derived(group);
  const saysDeleted = (group: GroupView['group']): boolean => group?.del === 1;
  const isDeleted = $derived(
    view !== null && (view.member.deleted_at !== null || saysDeleted(view.group)),
  );

  /** The latest state that this screen has heard of. */
  let heard: Base | null = null;
  /** Takes note of a state, and says whether something happened to the group since the last one. */
  function hear(now: GroupView): boolean {
    const base = groupBase(now);
    if (base === null) return false;
    const before = heard;
    if (before !== null && base.epoch === before.epoch && base.rev <= before.rev) return false;
    heard = base;
    return before !== null;
  }

  /** Fills the field from a state of the group. */
  function take(from: GroupView): void {
    const base = groupBase(from);
    if (base === null || from.group === null) return;
    start = { name: from.group.name, base };
    ({ name } = from.group);
  }
  /** Moves on to the state after a change. What was typed beyond that stays, to be saved next. */
  function moveOn(now: GroupView, hasMore: boolean): void {
    const base = groupBase(now);
    if (!hasMore) take(now);
    else if (now.group !== null && base !== null) start = { name: now.group.name, base };
  }
  // A newer state is taken over only while nothing is typed. Else a change on it would go over what
  // somebody else did meanwhile, and the person would never hear of that.
  $effect.pre(() => {
    const now = view;
    untrack(() => {
      if (now === null || group.isLeft) return;
      // The answer to the last change may have been lost, and then this says what came of it.
      if (hear(now) && busy === null) said = null;
      if (isDeleted) isAsking = false;
      if (start === null || name === start.name || name === now.group?.name) take(now);
    });
  });

  const off = $derived.by((): MessageKey | null => {
    if (group.isLeft) return 'groups.gone.unknown';
    if (!app.canSave) return 'groups.error.off';
    if (view?.reason !== undefined) return refusalKey(view.reason, app.identity?.account != null);
    if (view?.item !== undefined) return 'groups.off.unsent';
    if (!app.online) return 'groups.off.offline';
    return group.isWhole && view !== null && view.epoch !== null && groupBase(view) !== null
      ? null
      : 'groups.off.loading';
  });

  let looked = $state.raw<{ name: string; why: 'empty' | 'long' } | null>(null);
  const error = $derived(
    !isChanged || looked === null || looked.name !== name
      ? undefined
      : t(looked.why === 'empty' ? 'groups.error.empty' : 'groups.error.long_group'),
  );
  let busy = $state<'name' | 'life' | null>(null);
  /** What came of the last change, and which part of the screen says so. */
  let said = $state.raw<{ of: 'name' | 'life'; key: MessageKey; now?: string } | null>(null);

  /** The last change, to be sent as the same one again when nobody knows whether it arrived. */
  let last: { what: string; op: PhoneOp } | null = null;
  function sameAgain(what: unknown, make: () => PhoneOp): PhoneOp {
    const words = JSON.stringify(what);
    if (last?.what !== words) last = { what: words, op: make() };
    return last.op;
  }

  type Why = Exclude<Extract<ChangeAnswer, { ok: false }>['why'], 'gone'>;
  const SAYS: Record<Why | 'saved', MessageKey> = {
    saved: 'groups.saved',
    // Without a network nothing can be tapped here, so this is an answer that was lost.
    offline: 'groups.change.later',
    later: 'groups.change.later',
    conflict: 'groups.conflict',
    limit: 'groups.change.limit',
    refused: 'groups.change.refused',
  };

  /**
   * Makes a change and says what came of it; true when the group is now as the person wanted it.
   *
   * @param isSo Says whether a group is that already, so that nobody has to hear that somebody else was first.
   */
  async function change(
    of: 'name' | 'life',
    op: PhoneOp,
    isSo: (now: GroupView) => boolean = () => false,
  ): Promise<boolean> {
    busy = of;
    said = null;
    const sent = name;
    try {
      const answer = await app.change(op);
      if (!answer.ok && (answer.why === 'offline' || answer.why === 'later')) {
        said = { of, key: SAYS[answer.why] };
        return false;
      }
      last = null;
      // The screen hears of the new state a moment later than this.
      const now = await app.store.read((all) => viewGroup(all, g)).catch(() => null);
      if (now !== null) hear(now);
      if (answer.ok || (answer.why === 'conflict' && now !== null && isSo(now))) {
        // The field stays on meanwhile, so the person may have gone on typing.
        if (now !== null) moveOn(now, of === 'name' ? name !== sent : isChanged);
        if (of === 'name') said = { of, key: SAYS.saved };
        return true;
      }
      if (answer.why === 'gone') return false;
      said = { of, key: SAYS[answer.why] };
      if (answer.why !== 'conflict' || now?.group == null) return false;
      if (of === 'name' && now.group.name !== start?.name) said = { ...said, now: now.group.name };
      // The person has been told what is so now, and may choose to go over it.
      moveOn(now, isChanged);
      return false;
    } finally {
      busy = null;
    }
  }

  const rename = submits(async () => {
    if (busy !== null || off !== null || start === null || !isChanged) return false;
    const why = groupNameProblem(name);
    if (why !== null) {
      looked = { name, why };
      return false;
    }
    const { base } = start;
    const patch = { name };
    const op = sameAgain([patch, base], () => setGroupOp(g, base, patch, systemClock, systemRng));
    return change('name', op);
  });

  let isAsking = $state(false);
  /** The state that the person saw when they were asked. */
  let asked: Base | null = null;

  function ask(): void {
    asked = view === null ? null : groupBase(view);
    said = null;
    isAsking = asked !== null;
  }

  async function changeLife(k: 'group.delete' | 'group.restore', base: Base | null): Promise<void> {
    if (busy !== null || base === null) return;
    const op = sameAgain([k, base], () => groupLifeOp(k, g, base, systemClock, systemRng));
    const isDone = await change(
      'life',
      op,
      ({ group: now }) => now !== null && saysDeleted(now) === (k === 'group.delete'),
    );
    // After a conflict the question was about something that is no longer so.
    if (isDone || said?.key === SAYS.conflict || view === null) isAsking = false;
    // The button that brings a group back goes with the banner. For the other one the sheet sees to this.
    if (isDone && k === 'group.restore') keepFocus();
  }
</script>

{#snippet answer(of: 'name' | 'life')}
  <Live role="status">
    {#if said?.of === of && (said.key !== SAYS.saved || !isChanged)}
      <!-- i18n-lint key: none of them has an argument -->
      <p class:wrong={said.key !== SAYS.saved}><Msg key={said.key} /></p>
      {#if said.now !== undefined}
        <p><Msg key="groups.conflict.name" args={{ name: { raw: said.now } }} /></p>
      {/if}
    {/if}
  </Live>
{/snippet}

{#if group.state === 'gone'}
  <GroupGone {app} {leave} {g} entry={group.entry} kept={group.read.kept} />
{:else}
  <Screen title={t('groups.settings')} back={`/g/${view?.id ?? g}`}>
    {#if view === null}
      {#if group.isTried}<Live role="status"><p><Msg key="groups.loading.later" /></p></Live>
      {:else}<Busy label={t('ui.loading')} />{/if}
    {:else}
      <!-- i18n-lint key: none of them has an argument -->
      {#if off !== null}<Live role="status"><p class="off"><Msg key={off} /></p></Live>{/if}
      {#if isDeleted}
        <Card>
          <p>
            {#if view.member.purge_after === null}<Msg key="groups.deleted" />
            {:else}<Msg
                key="groups.deleted.until"
                args={{ day: formatDayOf(view.member.purge_after, i18n.region) }}
              />{/if}
          </p>
          {@render answer('life')}
          <Button
            busy={busy === 'life'}
            disabled={off !== null}
            onclick={() => void changeLife('group.restore', view === null ? null : groupBase(view))}
            ><Msg key="groups.restore" /></Button
          >
        </Card>
      {:else}
        <Card>
          <form onsubmit={rename}>
            <Field label={t('groups.name')} {error} bind:value={name} />
            {@render answer('name')}
            <Button type="submit" busy={busy === 'name'} disabled={off !== null || !isChanged}
              ><Msg key="groups.save" /></Button
            >
          </form>
        </Card>
        <Card>
          <p><Msg key="groups.delete.about" /></p>
          {#if !isAsking}{@render answer('life')}{/if}
          <Button kind="danger" disabled={off !== null} onclick={ask}
            ><Msg key="groups.delete" /></Button
          >
        </Card>
      {/if}
    {/if}
  </Screen>
{/if}

<Sheet
  open={isAsking}
  title={t('groups.delete.title', { name: { raw: view?.group?.name ?? '' } })}
  onclose={() => {
    if (busy === null) isAsking = false;
  }}
>
  <p><Msg key="groups.delete.body" /></p>
  {@render answer('life')}
  {#snippet actions()}
    <Button
      kind="danger"
      busy={busy === 'life'}
      onclick={() => void changeLife('group.delete', asked)}><Msg key="groups.delete" /></Button
    >
    <Button kind="quiet" onclick={() => (isAsking = false)}><Msg key="groups.remove.keep" /></Button
    >
  {/snippet}
</Sheet>

<style>
  p {
    margin: 0;
  }

  .off {
    color: var(--text2);
  }

  .wrong {
    color: var(--owe);
  }

  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
</style>
