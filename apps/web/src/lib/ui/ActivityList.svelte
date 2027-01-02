<script lang="ts">
  import { Activity } from '../activity/activity.svelte.ts';
  import type { App } from '../app/app.svelte.ts';
  import { opened } from '../app/links.ts';
  import { keepFocus } from '../app/page.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { formatWhen } from '../i18n/intl.ts';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Empty from './Empty.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Row from './Row.svelte';
  import Screen from './Screen.svelte';
  import Tile from './Tile.svelte';

  const { app }: { app: Pick<App, 'store' | 'history' | 'tried' | 'time'> } = $props();

  const activity = $derived(new Activity(app));
  $effect(() => activity.watch());
  const page = $derived(activity.page);
  /** Shows more. With the last of it the button goes. */
  async function more(): Promise<void> {
    await activity.more();
    keepFocus();
  }
  const isEmpty = $derived(page !== null && page.lines.length === 0 && !page.hasMore);

  // Every notice about the account leads here. A link that was open is given up with its screen, or it would
  // keep new versions away for good.
  $effect(() => opened.clear());
</script>

<Screen title={t('tab.activity')} tabs>
  {#if page === null || (isEmpty && !page.isListed && !app.tried)}
    <Busy label={t('ui.loading')} />
  {:else if isEmpty && !page.isListed}
    <!-- Only the server can say that nothing has happened, and it could not be asked. -->
    <Empty icon="activity" title={t('groups.not_loaded')}><Msg key="groups.keeps_trying" /></Empty>
  {:else if isEmpty}
    <Empty icon="activity" title={t('feed.empty_title')}><Msg key="feed.empty" /></Empty>
  {:else}
    {#if page.lines.length > 0}
      <Card rows>
        <ul>
          {#each page.lines as { id, at, key, args, g } (id)}
            <li>
              <Row>
                {#snippet leading()}
                  {#if g === null}<span class="sign"><Icon name="you" /></span>
                  {:else}<Tile seed={g} name={page.titles.get(g) ?? ''} />{/if}
                {/snippet}
                <!-- i18n-lint key: feed.ts gives each line what its text takes, and feed.test.ts tries all of them -->
                <Msg {key} {args} />
                <small data-raw>{formatWhen(at, app.time, i18n.region)}</small>
              </Row>
            </li>
          {/each}
        </ul>
      </Card>
    {/if}
    {#if activity.problem !== null}
      <Live role="status"
        ><p>
          {#if activity.problem === 'offline'}<Msg key="feed.offline" />
          {:else}<Msg key="feed.trouble" />{/if}
        </p></Live
      >
    {/if}
    {#if page.hasMore}
      <Button kind="quiet" busy={activity.isBusy} onclick={more}><Msg key="feed.more" /></Button>
    {/if}
  {/if}
</Screen>

<style>
  li {
    padding-block: var(--space-1);
  }

  small {
    display: block;
    color: var(--text2);
  }

  .sign {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-control);
    background: var(--tint);
    color: var(--accent);
  }

  p {
    margin: 0;
    color: var(--text2);
    text-align: center;
  }
</style>
