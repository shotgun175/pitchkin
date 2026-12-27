<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App, ChangeAnswer } from '../app/app.svelte.ts';
  import { writeCopied } from '../app/clipboard.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { groupUrl } from '../app/links.ts';
  import { focusOn, keepFocus } from '../app/page.ts';
  import { changeLinkOp, linkText, type LinkOp } from '../groups/links.ts';
  import { newLinkSecret } from '../groups/ops.ts';
  import { watchGroup, type GroupSource } from '../groups/watch.svelte.ts';
  import { t, type MessageKey } from '../i18n/index.svelte.ts';
  import { systemClock } from '../ports/clock.ts';
  import { systemRng } from '../ports/rng.ts';
  import { awayOf } from '../sync';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import GroupGone from './GroupGone.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import MaskedLink from './MaskedLink.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: GroupSource & Pick<App, 'canSave' | 'change' | 'forgetGroup' | 'last'>;
    leave: Pick<Leave, 'open' | 'done'>;
    /** The id of the group. The caller makes a new one of these for another group. */
    g: string;
    /** Where our links lead. */
    origin?: string;
    /** The phone's own way to send something, where it has one. */
    share?: ((data: { text: string }) => Promise<void>) | undefined;
  };
  const {
    app,
    leave,
    g,
    origin = __PK_CONFIG__.origin,
    share = (navigator.share as Navigator['share'] | undefined)?.bind(navigator),
  }: Props = $props();

  const group = watchGroup(
    untrack(() => app),
    untrack(() => g),
    () => false,
  );
  const { view } = $derived(group);
  const name = $derived(view === null ? '' : (view.group?.name ?? view.member.name));
  /** The server puts a group away by itself that nobody used, and the link of such a group brings it back. */
  const away = $derived(view === null ? null : awayOf(view));
  const isUnsent = $derived(view?.item !== undefined);

  // Somebody may have changed the link since the phone last asked, and a dead one would go into a chat.
  $effect(() => {
    // i18n-lint words: the name of the trigger
    if (app.phase === 'ready') void untrack(() => app.syncNow('visible'));
  });

  /**
   * The last change of this screen. While it is `open` nobody knows whether it was made, and so not which
   * link is the right one: then none is given away.
   */
  let last = $state.raw<{ op: LinkOp; state: 'made' | 'open'; round: App['last'] } | null>(null);
  const listed = $derived(view?.member.link_secret ?? null);
  // The phone hears of the new link a moment after the answer. The old one is dead by then.
  const secret = $derived(
    last?.state === 'made' && last.op.link.from === listed ? last.op.link.to : listed,
  );
  const isOpen = $derived(last?.state === 'open' && listed !== last.op.link.to);
  const link = $derived(secret === null || isOpen ? null : groupUrl(origin, g, secret));

  let busy = $state(false);
  let asked = $state<'change' | 'off' | null>(null);
  let said = $state<MessageKey | null>(null);

  /** A change goes to the server at once or not at all. */
  const isOff = $derived(!app.canSave || !app.online);

  type Why = Exclude<Extract<ChangeAnswer, { ok: false }>['why'], 'gone' | 'offline' | 'later'>;
  const SAYS: Record<Why, MessageKey> = {
    conflict: 'link.conflict',
    limit: 'groups.change.limit',
    refused: 'groups.change.refused',
  };

  // A round that ended well since says which link there is.
  $effect(() => {
    if (last === null || busy) return;
    const { op, state, round } = last;
    if (state === 'made') {
      // The phone has heard of it, and what it hears from now on is newer.
      if (listed !== op.link.from) last = null;
      return;
    }
    if (listed === op.link.to) tell(op);
    else if (app.last !== round && app.last?.status === 'done')
      void untrack(async () => {
        const now = await app.store.group(g).catch(() => null);
        if (last?.op !== op || now === null) return;
        if (now.member.link_secret === op.link.to) tell(op);
        else {
          last = null;
          said = 'groups.change.later';
        }
      });
  });

  /** Takes note that a change was made, and says so. */
  function tell(op: LinkOp): void {
    last = { op, state: 'made', round: null };
    said = op.link.to === null ? null : op.link.from === null ? 'link.on_now' : 'link.made';
  }

  /** Gives the group another link, or none. The same change goes out again while nobody knows of the last. */
  async function change(isOn: boolean): Promise<void> {
    if (busy || isOff) return;
    busy = true;
    said = null;
    shared = null;
    try {
      const isSame = last?.state === 'open' && (last.op.link.to !== null) === isOn;
      const to = isOn ? newLinkSecret(systemRng) : null;
      const op =
        isSame && last !== null ? last.op : changeLinkOp(g, secret, to, systemClock, systemRng);
      const answer = await app.change(op);
      asked = null;
      if (answer.ok) {
        tell(op);
        // The button that was pressed goes with what it did.
        keepFocus();
        // i18n-lint words: the selector of the one button that is there by then
        if (!isOn) void tick().then(() => focusOn('button[data-kind]'));
      } else if (answer.why === 'offline' || answer.why === 'later') {
        last = { op, state: 'open', round: app.last };
        said = 'link.unsure';
        // The next round brings the link as it is. This trigger is content with no round from before.
        void app.syncNow('change');
      } else {
        last = null;
        if (answer.why !== 'gone') said = SAYS[answer.why];
      }
    } finally {
      busy = false;
    }
  }

  /** What became of the last tap that gives the link away. */
  let shared = $state<'copied' | 'failed' | null>(null);

  // What follows a tap has to stay close to it, or the phone does not open its sheet.
  function send(text: string): void {
    shared = null;
    share?.({ text }).catch((error: unknown) => {
      // A person who closed the sheet of the phone has not failed.
      if (!(error instanceof DOMException && error.name === 'AbortError')) shared = 'failed';
    });
  }
  async function copy(what: string): Promise<void> {
    shared = null;
    shared = (await writeCopied(what)) ? 'copied' : 'failed';
  }
</script>

{#if group.state === 'gone'}
  <GroupGone {app} {leave} {g} entry={group.entry} kept={group.read.kept} />
{:else}
  <Screen title={t('groups.share')} back={`/g/${view?.id ?? g}`}>
    {#if view === null}
      {#if group.isTried}<Live role="status"><p><Msg key="groups.loading.later" /></p></Live>
      {:else}<Busy label={t('ui.loading')} />{/if}
    {:else if away === 'deleted'}
      <p><Msg key="link.deleted" /></p>
    {:else if away !== null && secret === null && !isOpen}
      <p><Msg key="link.away_off" /></p>
    {:else if isUnsent}
      <p><Msg key="link.unsent" /></p>
    {:else}
      <div>
        <Live role="status">
          {#if said !== null && asked === null}
            <!-- i18n-lint key: none of them has an argument -->
            <p class="said"><Msg key={said} /></p>
          {/if}
          {#if isOff && !isOpen}
            <p class="more"><Msg key={app.online ? 'groups.off.loading' : 'link.offline'} /></p>
          {/if}
        </Live>
        {#if link !== null}
          <p><Msg key="link.open" args={{ group: { raw: name } }} /></p>
        {/if}
      </div>
      {#if link !== null}
        <Card>
          {#if share !== undefined}
            <Button onclick={() => send(linkText(name, link))}
              ><Icon name="share" /><Msg key="link.share" /></Button
            >
          {/if}
          <Button
            kind={share === undefined ? 'main' : 'quiet'}
            onclick={() => void copy(linkText(name, link))}
            ><Icon name="copy" /><Msg key="link.copy" /></Button
          >
          <div>
            <Live role="status">
              {#if shared === 'copied'}<p><Msg key="link.copied" /></p>
              {:else if shared === 'failed'}<p class="wrong"><Msg key="link.failed" /></p>{/if}
            </Live>
            <small><Msg key="link.copy_note" /></small>
          </div>
          <MaskedLink {link} />
        </Card>
        <Card title={t('link.change.why')}>
          <!-- The server gives no new link to a group that is not in use. -->
          {#if away === null}
            <p><Msg key="link.change.body" /></p>
            <Button kind="quiet" disabled={isOff} onclick={() => (asked = 'change')}
              ><Msg key="link.change" /></Button
            >
          {/if}
          <p><Msg key="link.off.about" /></p>
          <Button kind="quiet" disabled={isOff} onclick={() => (asked = 'off')}
            ><Msg key="link.off" /></Button
          >
          <small><Msg key="link.change.later" /></small>
        </Card>
      {:else if isOpen}
        <!-- The same change as the one that nobody can say of whether it was made. -->
        <Button {busy} disabled={isOff} onclick={() => void change(last?.op.link.to != null)}
          ><Msg key="join.again" /></Button
        >
      {:else}
        <Card>
          <p><Msg key="link.is_off" /></p>
          <Button {busy} disabled={isOff} onclick={() => void change(true)}
            ><Msg key="link.on" /></Button
          >
        </Card>
      {/if}
    {/if}
  </Screen>
{/if}

<Sheet
  open={asked !== null}
  title={t(asked === 'off' ? 'link.off.title' : 'link.change.title')}
  onclose={() => {
    if (!busy) asked = null;
  }}
>
  {#if asked === 'off'}
    <p><Msg key="link.off.body" /></p>
    <!-- The server gives no new link to a group that is not in use. -->
    <p>
      {#if away === null}<Msg key="link.off.more" />{:else}<Msg key="link.off.away" />{/if}
    </p>
  {:else}
    <p><Msg key="link.change.body" /></p>
  {/if}
  {#snippet actions()}
    {#if asked === 'off'}
      <Button kind="danger" {busy} onclick={() => void change(false)}><Msg key="link.off" /></Button
      >
      <Button kind="quiet" disabled={busy} onclick={() => (asked = null)}
        ><Msg key="link.off.keep" /></Button
      >
    {:else}
      <Button {busy} onclick={() => void change(true)}><Msg key="link.change" /></Button>
      <Button kind="quiet" disabled={busy} onclick={() => (asked = null)}
        ><Msg key="link.change.keep" /></Button
      >
    {/if}
  {/snippet}
</Sheet>

<style>
  p {
    margin: 0;
  }

  small,
  .more {
    color: var(--text2);
  }

  small {
    display: block;
  }

  .said,
  .more {
    margin-bottom: var(--space-3);
  }

  .said {
    font-weight: 600;
  }

  .wrong {
    color: var(--owe);
  }
</style>
