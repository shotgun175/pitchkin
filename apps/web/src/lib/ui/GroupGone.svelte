<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import type { GoneGroup } from '../db/defaults.ts';
  import { goneKey, type GroupRead } from '../groups/view.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import PasteLink from './PasteLink.svelte';
  import Screen from './Screen.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: Pick<App, 'identity' | 'forgetGroup'>;
    leave: Pick<Leave, 'open' | 'done'>;
    g: string;
    /** What the list of groups that left says of it. */
    entry: GoneGroup | undefined;
    kept: GroupRead['kept'];
  };
  const { app, leave, g, entry, kept }: Props = $props();

  // An older entry may know less than the changes that were refused since.
  const why = $derived(
    entry === undefined || entry.why === 'unknown' ? (kept.why ?? 'unknown') : entry.why,
  );
  const name = $derived(entry?.name ?? null);
  const count = $derived(kept.ids.length);
  const isListed = $derived(app.identity !== null && (entry !== undefined || count > 0));

  let isAsking = $state(false);
  /** The changes that the question was about: later ones stay. */
  let asked = $state.raw<string[]>([]);
  let isUnsure = $state(false);
  let isBusy = $state(false);
  let isFailed = $state(false);

  async function forget(ids: readonly string[]): Promise<void> {
    if (isBusy) return;
    isBusy = true;
    isFailed = false;
    try {
      await app.forgetGroup(g, ids);
      isAsking = false;
      leave.done('/');
    } catch {
      isFailed = true;
    } finally {
      isBusy = false;
    }
  }

  function ask(): void {
    asked = kept.ids;
    isUnsure = kept.unsure > 0;
    if (asked.length === 0) void forget([]);
    else isAsking = true;
  }
</script>

<Screen title={name ?? t('groups.gone.title')} raw={name !== null} back="/" tabs>
  <p>
    <!-- i18n-lint key: each takes the name of the group, or nothing -->
    <Msg
      key={goneKey(why)}
      args={{ name: name === null ? t('groups.some_group') : { raw: name } }}
    />
  </p>
  {#if count > 0}
    <p>
      <Msg
        key={why === 'purged' ? 'groups.gone.kept_purged' : 'groups.gone.kept'}
        args={{ n: count }}
      />
    </p>
  {:else if why === 'unknown'}<p><Msg key="groups.gone.whole_link" /></p>{/if}
  <!-- No link brings a group back that was deleted for good. -->
  {#if why !== 'purged'}
    <PasteLink {leave} kind="main">
      {#if why !== 'unknown'}<Msg key="groups.gone.open" />
      {:else if count > 0}<Msg key="welcome.again" />
      {:else}<Msg key="welcome.paste" />{/if}
    </PasteLink>
  {/if}
  {#if isListed}
    <Button kind="quiet" busy={isBusy && !isAsking} onclick={ask}
      ><Msg key="groups.forget" /></Button
    >
  {/if}
  {#if isFailed && !isAsking}<Live role="alert"><p><Msg key="groups.failed" /></p></Live>{/if}
</Screen>

<Sheet
  open={isAsking}
  title={t('groups.forget.title', { n: asked.length })}
  onclose={() => {
    if (!isBusy) isAsking = false;
  }}
>
  <p>
    {#if isUnsure}<Msg key="groups.removed_unsure" />{:else}<Msg key="groups.forget.body" />{/if}
  </p>
  {#if isFailed}<Live role="alert"><p><Msg key="groups.failed" /></p></Live>{/if}
  {#snippet actions()}
    <Button kind="danger" busy={isBusy} onclick={() => void forget(asked)}
      ><Msg key="groups.remove" /></Button
    >
    <Button kind="quiet" onclick={() => (isAsking = false)}><Msg key="banner.remove_keep" /></Button
    >
  {/snippet}
</Sheet>
