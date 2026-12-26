<script lang="ts">
  import { untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { opened } from '../app/links.ts';
  import { keepFocus } from '../app/page.ts';
  import { peopleOf, refusalKey, type Person, type Refusal } from '../groups/view.ts';
  import { watchGroup, type GroupSource } from '../groups/watch.svelte.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { canPass } from '../sync';
  import AddPerson from './AddPerson.svelte';
  import Banner from './Banner.svelte';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import GroupGone from './GroupGone.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import PendingMark from './PendingMark.svelte';
  import PersonRow from './PersonRow.svelte';
  import Screen from './Screen.svelte';
  import Sheet from './Sheet.svelte';
  import Tile from './Tile.svelte';

  type Props = {
    app: GroupSource &
      Pick<App, 'create' | 'canSave' | 'full' | 'remove' | 'sendAgain' | 'forgetGroup'>;
    leave: Pick<Leave, 'open' | 'done'>;
    /** The id of the group. The caller makes a new one of these for another group. */
    g: string;
  };
  const { app, leave, g }: Props = $props();

  /** With more people than this the list is cut short, so that the buttons below it stay in reach. */
  const MANY = 15;
  const FEW = 12;

  let newName = $state('');
  let isAdding = $state(false);
  const group = watchGroup(
    untrack(() => app),
    untrack(() => g),
    () => newName.trim() !== '',
  );
  const { view, read } = $derived(group);
  const name = $derived(view === null ? '' : (view.group?.name ?? view.member.name));
  /** The title without a name. */
  const title = $derived(view === null && group.isTried ? t('groups.gone.title') : t('ui.loading'));
  const isDeleted = $derived(
    view !== null && (view.member.deleted_at !== null || view.group?.del === 1),
  );
  const isAccount = $derived(app.identity?.account != null);
  const people = $derived(peopleOf(read, i18n.region));
  let isAll = $state(false);
  // Whoever has a mark is always there to be seen.
  const shown = $derived(
    isAll || people.length <= MANY
      ? people
      : people.filter(({ item }, index) => index < FEW || item !== undefined),
  );

  // The link that led here has done its work once the group is on the phone.
  $effect(() => {
    if (view !== null && opened.link?.id === g) opened.clear();
  });
  // A link that was opened since belongs to the screen that comes next.
  $effect(() => () => {
    if (untrack(() => opened.link)?.id === g) opened.clear();
  });

  /** What is asked about: a person, or the group itself. */
  type Asked = { item: string; name: string; more: number; isGroup: boolean };
  let asked = $state.raw<Asked | null>(null);
  let isAsking = $state(false);
  let busyItem = $state<string | null>(null);
  let note = $state<'groups.removed_unsure' | 'groups.removed_none' | 'groups.failed' | null>(null);
  /** Says that the person removed the group itself, so that its screen ends without a word about where it is. */
  let isRemoved = $state(false);

  function ask(item: string, who: string, isGroup: boolean): void {
    asked = { item, name: who, more: read.goWith.get(item) ?? 0, isGroup };
    note = null;
    isAsking = true;
  }

  async function remove(): Promise<void> {
    if (asked === null || busyItem !== null) return;
    const { item, isGroup } = asked;
    busyItem = item;
    note = null;
    isRemoved = isGroup;
    try {
      const { dropped, unsure } = await app.remove(item);
      if (dropped === 0) {
        // Another tab was first, so the group may well be there now.
        isRemoved = false;
        note = 'groups.removed_none';
      } else if (unsure > 0) note = 'groups.removed_unsure';
      if (!isGroup || dropped === 0) isAsking = false;
      else if (unsure === 0) goHome();
    } catch {
      isRemoved = false;
      note = 'groups.failed';
    } finally {
      busyItem = null;
    }
  }

  async function sendAgain(item: string): Promise<void> {
    if (busyItem !== null) return;
    busyItem = item;
    note = null;
    try {
      await app.sendAgain(item);
      // The words of the refusal go now, and the button with them.
      keepFocus();
    } catch {
      note = 'groups.failed';
    } finally {
      busyItem = null;
    }
  }

  function showAll(): void {
    isAll = true;
    keepFocus();
  }

  function goHome(): void {
    isAsking = false;
    leave.done('/');
  }

  /** The day a person was added, where their name needs it. */
  const dayOf = ({ added }: Person): string | undefined =>
    added == null ? undefined : formatDayOf(added, i18n.region);
</script>

{#snippet refusal(item: string, who: string, reason: Refusal, isGroup: boolean)}
  <div class="refusal">
    <!-- i18n-lint key: none of them has an argument -->
    <p><Msg key={refusalKey(reason, isAccount)} /></p>
    <div class="buttons">
      {#if canPass(reason)}
        <Button
          kind="quiet"
          busy={busyItem === item && !isAsking}
          onclick={() => void sendAgain(item)}><Msg key="groups.again" /></Button
        >
      {/if}
      <Button kind="quiet" onclick={() => ask(item, who, isGroup)}
        ><Msg key="groups.remove" /></Button
      >
    </div>
  </div>
{/snippet}

{#if isRemoved && view === null}
  <Screen title={asked?.name ?? ''} raw tabs><span></span></Screen>
{:else if group.state === 'gone'}
  <GroupGone {app} {leave} {g} entry={group.entry} kept={read.kept} />
{:else}
  <Screen title={name === '' ? title : name} raw={name !== ''} back="/" tabs>
    {#if view === null}
      {#if group.isTried}<Live role="status"><p><Msg key="groups.loading.later" /></p></Live>
      {:else}<Busy label={t('ui.loading')} />{/if}
    {:else}
      <div class="about">
        <Tile seed={view.id} {name} />
        <div class="facts">
          {#if view.group !== null && !view.loading}
            <span><Msg key="groups.people" args={{ n: people.length }} /></span>
          {/if}
          {#if read.mark !== null}<PendingMark mark={read.mark} told />{/if}
        </div>
      </div>

      {#if view.item !== undefined && view.reason !== undefined}
        <Card>{@render refusal(view.item, name, view.reason, true)}</Card>
      {/if}
      {#if group.isLeft}
        <Banner tone="warn"><Msg key="groups.gone.unknown" /></Banner>
      {:else if isDeleted}
        <Banner tone="warn">
          {#if view.member.purge_after === null}<Msg key="groups.deleted" />
          {:else}<Msg
              key="groups.deleted.until"
              args={{ day: formatDayOf(view.member.purge_after, i18n.region) }}
            />{/if}
          <Msg key="groups.deleted.where" />
        </Banner>
      {/if}
      {#if note !== null && !isAsking}
        <Banner tone="warn" ondismiss={() => (note = null)} dismissLabel={t('banner.dismiss')}>
          <!-- i18n-lint key: none of them has an argument -->
          <Msg key={note} />
        </Banner>
      {/if}

      {#if view.group === null || view.loading}
        {#if !app.online}<Live role="status"><p><Msg key="groups.loading.offline" /></p></Live>
        {:else if group.isTried}<Live role="status"><p><Msg key="groups.loading.later" /></p></Live>
        {:else}<Busy label={t('ui.loading')} />{/if}
      {/if}
      {#if people.length > 0}
        <Card rows>
          <ul>
            {#each shown as person (person.id)}
              <li>
                <PersonRow
                  name={person.name}
                  isYou={person.isYou}
                  hasAccount={person.hasAccount}
                  added={dayOf(person)}
                  mark={person.mark}
                />
                {#if person.item !== undefined && person.reason != null}
                  {@render refusal(person.item, person.name, person.reason, false)}
                {/if}
              </li>
            {/each}
          </ul>
        </Card>
        {#if shown.length < people.length}
          <Button kind="quiet" onclick={showAll}
            ><Msg key="groups.show_all" args={{ n: people.length }} /></Button
          >
        {/if}
        {#if group.isWhole && !isDeleted}<p class="later"><Msg key="groups.bills" /></p>{/if}
      {/if}

      {#if !isDeleted}
        <Button
          kind="spark"
          disabled={!app.canSave || view.group === null}
          onclick={() => (isAdding = true)}><Icon name="plus" /><Msg key="groups.add" /></Button
        >
        <!-- ui-lint href: a path made of a group id -->
        <Button
          kind="quiet"
          disabled={view.item !== undefined || view.group === null}
          href={`/g/${view.id}/share`}><Icon name="share" /><Msg key="groups.share" /></Button
        >
      {/if}
      <!-- ui-lint href: a path made of a group id -->
      <Button kind="quiet" href={`/g/${view.id}/settings`}
        ><Icon name="settings" /><Msg key="groups.settings" /></Button
      >
      <AddPerson
        {app}
        g={view.id}
        taken={people.map((person) => person.name)}
        open={isAdding}
        isLeft={group.isLeft}
        bind:name={newName}
        onclose={() => (isAdding = false)}
      />
    {/if}
  </Screen>
{/if}

<!-- It outlasts the group that it removes. -->
<Sheet
  open={isAsking}
  title={t('groups.remove.title', { name: { raw: asked?.name ?? '' } })}
  onclose={() => {
    if (isRemoved && view === null) goHome();
    else if (busyItem === null) isAsking = false;
  }}
>
  {#if note === 'groups.removed_unsure'}
    <Live role="status"><p><Msg key="groups.removed_unsure" /></p></Live>
  {:else}
    <p><Msg key="groups.remove.body" /></p>
    {#if asked !== null && asked.more > 0}
      <p><Msg key="groups.remove.more" args={{ n: asked.more }} /></p>
    {/if}
    {#if note === 'groups.failed'}<Live role="alert"><p><Msg key="groups.failed" /></p></Live>{/if}
  {/if}
  {#snippet actions()}
    {#if note === 'groups.removed_unsure'}
      <Button onclick={goHome}><Msg key="banner.removed_ok" /></Button>
    {:else}
      <Button kind="danger" busy={busyItem !== null} onclick={() => void remove()}
        ><Msg key="groups.remove" /></Button
      >
      <Button kind="quiet" onclick={() => (isAsking = false)}
        ><Msg key="groups.remove.keep" /></Button
      >
    {/if}
  {/snippet}
</Sheet>

<style>
  p {
    margin: 0;
  }

  .about {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .facts {
    display: flex;
    flex: 1 1 0;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px var(--space-3);
    min-width: 0;
    color: var(--text2);
  }

  .later {
    color: var(--text2);
  }

  .refusal {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  li > .refusal {
    padding: 0 var(--space-4) var(--space-4);
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
</style>
