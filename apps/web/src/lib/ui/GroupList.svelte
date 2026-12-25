<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { groupRows, type GroupRow } from '../app/groups.ts';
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
    app: Pick<App, 'store' | 'settings' | 'identity' | 'answered' | 'last'>;
    leave: Pick<Leave, 'open'>;
  };
  const { app, leave }: Props = $props();

  const groups = live(() => app.store.read(groupRows), []);
  const settings = live(() => app.settings.all(), DEFAULTS);
  const isGuest = $derived(app.identity !== null && app.identity.account === null);
  // A group may be back while the note that it went is still there.
  const gone = $derived(
    settings.value.goneGroups.filter(({ id }) => !groups.value.some((group) => group.id === id)),
  );
  const isEmpty = $derived(groups.value.length === 0);
  /** Nobody can say yet that there are none: the first answer of the server is on its way. */
  const isEarly = $derived(
    !groups.ready || !settings.ready || (isEmpty && !app.answered && app.last === null),
  );

  /** What stands below the name of a group. */
  function noteOf({ people, isAway }: GroupRow): string | undefined {
    if (isAway) return t('groups.away');
    return people === null ? undefined : t('groups.people', { n: people });
  }
</script>

{#snippet add()}<Button kind="spark" href="/new"
    ><Icon name="plus" /><Msg key="groups.new" /></Button
  >{/snippet}
{#snippet paste()}<PasteLink {leave}><Msg key="welcome.paste" /></PasteLink>{/snippet}

<Screen title={t('tab.groups')} tabs>
  {#if isEarly}
    <Busy label={t('ui.loading')} />
  {:else}
    {#if isEmpty && isGuest}
      <Empty icon="groups" title={t('groups.empty_guest')} action={paste} />
    {:else if isEmpty}
      <Empty icon="groups" title={t('groups.empty')} action={add} />
    {/if}
    {#if !isEmpty || gone.length > 0}
      <Card rows>
        <ul>
          {#each groups.value as group (group.id)}
            <li>
              <!-- ui-lint href: a path made of a group id -->
              <Row href={`/g/${group.id}`} trailing={group.mark === null ? undefined : mark}>
                {#snippet leading()}<Tile seed={group.id} name={group.name} />{/snippet}
                {#if group.name === '' && group.people === null}
                  <Msg key="ui.loading" />
                {:else}
                  <Name name={group.name} note={noteOf(group)} />
                {/if}
              </Row>
              {#snippet mark()}
                <small>
                  {#if group.mark === 'refused'}
                    <Icon name="warning" /><Msg key="groups.refused" />
                  {:else}
                    <Icon name="waiting" /><Msg key="groups.waiting" />
                  {/if}
                </small>
              {/snippet}
            </li>
          {/each}
          {#each gone as { id, name } (id)}
            <li class="gone">
              <Row>
                {#snippet leading()}<Tile seed={id} name={name ?? ''} />{/snippet}
                {#if name === null}
                  <Msg key="groups.nameless" /><small><Msg key="groups.gone" /></small>
                {:else}
                  <Name {name} note={t('groups.gone')} />
                {/if}
              </Row>
            </li>
          {/each}
        </ul>
      </Card>
    {/if}
    {#if !isEmpty && !isGuest}{@render add()}{/if}
  {/if}
</Screen>

<style>
  li > :global(.row small) {
    color: var(--text2);
  }

  .gone > :global(.row .leading) {
    filter: grayscale(1);
  }

  .gone small {
    display: block;
  }
</style>
