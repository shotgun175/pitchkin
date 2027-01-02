<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import { readGroups, type GroupRow, type GroupsRead } from '../app/groups.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { live } from '../app/live.svelte.ts';
  import { DEFAULTS } from '../db/defaults.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Empty from './Empty.svelte';
  import Icon from './Icon.svelte';
  import Msg from './Msg.svelte';
  import Name from './Name.svelte';
  import PasteLink from './PasteLink.svelte';
  import Row from './Row.svelte';
  import Screen from './Screen.svelte';
  import Tile from './Tile.svelte';

  type Props = {
    app: Pick<App, 'store' | 'settings' | 'identity' | 'tried'>;
    leave: Pick<Leave, 'open'>;
  };
  const { app, leave }: Props = $props();

  const NOTHING: GroupsRead = { rows: [], isListed: false, unsent: new Map() };
  const read = live(() => app.store.read(readGroups), NOTHING);
  const groups = $derived(read.value.rows);
  const settings = live(() => app.settings.all(), DEFAULTS);
  const isGuest = $derived(app.identity !== null && app.identity.account === null);
  // A group may be back while the note that it went is still there.
  const gone = $derived(
    settings.value.goneGroups.filter(({ id }) => !groups.some((group) => group.id === id)),
  );
  const isEmpty = $derived(groups.length === 0);
  const isRead = $derived(read.ready && settings.ready);
  /** Only the server can say that there are none. Until it has, an answer may be on its way, or not. */
  const isUnknown = $derived(isEmpty && !read.value.isListed);

  /** Says that the browser took note of when the groups were first there. */
  let isMarked = false;
  $effect(() => {
    if (!isRead || isEmpty || isMarked) return;
    isMarked = true;
    // Nothing in the app reads it: the end-to-end tests measure with it how long a slow phone takes.
    // i18n-lint words: the name of the mark
    performance.mark('pk-groups');
  });

  /** What stands below the name of a group. */
  function noteOf({ people, away }: GroupRow): string | undefined {
    if (away !== null) return t(away === 'deleted' ? 'groups.away' : 'groups.away_unused');
    return people === null ? undefined : t('groups.people', { n: people });
  }

  /** What stands at the end of the row of a group. */
  const markOf = ({ mark }: GroupRow): Snippet | undefined =>
    mark === null ? undefined : mark === 'refused' ? refused : waiting;
</script>

{#snippet add()}<Button kind="spark" href="/new"
    ><Icon name="plus" /><Msg key="groups.new" /></Button
  >{/snippet}
{#snippet paste()}<PasteLink {leave}><Msg key="welcome.paste" /></PasteLink>{/snippet}
<!-- What works also while nobody can say which groups there are. -->
{#snippet way()}{#if isGuest}{@render paste()}{:else}{@render add()}{/if}{/snippet}
{#snippet refused()}
  <small class="refused"><Icon name="warning" /><Msg key="groups.refused" /></small>
{/snippet}
{#snippet waiting()}
  <small><Icon name="waiting" /><Msg key="groups.waiting" /></small>
{/snippet}

<Screen title={t('tab.groups')} tabs>
  {#if !isRead}
    <Busy label={t('ui.loading')} />
  {:else}
    {#if isUnknown && !app.tried}
      <Busy label={t('ui.loading')} />
      {@render way()}
    {:else if isUnknown}
      <Empty icon="groups" title={t('groups.not_loaded')} action={way}
        ><Msg key="groups.keeps_trying" /></Empty
      >
    {:else if isEmpty && isGuest}
      <Empty icon="groups" title={t('groups.empty_guest')} action={way} />
    {:else if isEmpty}
      <Empty icon="groups" title={t('groups.empty')} action={way}
        ><Msg key="groups.what_for" /></Empty
      >
    {/if}
    {#if !isEmpty || gone.length > 0}
      <Card rows>
        <ul>
          {#each groups as group (group.id)}
            <li>
              <!-- ui-lint href: a path made of a group id -->
              <Row href={`/g/${group.id}`} trailing={markOf(group)}>
                {#snippet leading()}<Tile seed={group.id} name={group.name} />{/snippet}
                {#if group.name === '' && group.people === null}
                  <Msg key="ui.loading" />
                {:else}
                  <Name name={group.name} note={noteOf(group)} />
                {/if}
              </Row>
            </li>
          {/each}
          {#each gone as { id, name, why } (id)}
            {@const n = read.value.unsent.get(id) ?? 0}
            {@const note =
              n === 0
                ? t('groups.gone')
                : t(why === 'purged' ? 'groups.left_purged' : 'groups.left_unsent', { n })}
            <li class="gone">
              <!-- ui-lint href: a path made of a group id -->
              <Row href={n > 0 ? `/g/${id}` : undefined} trailing={n > 0 ? refused : undefined}>
                {#snippet leading()}<Tile seed={id} name={name ?? ''} />{/snippet}
                {#if name === null}
                  <Msg key="groups.nameless" /><small>{note}</small>
                {:else}
                  <Name {name} {note} />
                {/if}
              </Row>
            </li>
          {/each}
        </ul>
      </Card>
    {/if}
    {#if !isEmpty}
      {#if !isGuest}{@render add()}{/if}
      <!-- A link that is tapped somewhere else opens the browser, not the app on the Home Screen. -->
      {@render paste()}
    {/if}
  {/if}
</Screen>

<style>
  li > :global(.row small) {
    color: var(--text2);
  }

  /* It asks something of the person, as its banner does. */
  li > :global(.row small.refused) {
    color: var(--owe);
  }

  .gone > :global(.row .leading) {
    filter: grayscale(1);
  }

  .gone small {
    display: block;
  }
</style>
