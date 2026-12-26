<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import { writeCopied } from '../app/clipboard.ts';
  import { installHint, type InstallHint } from '../app/install.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { groupUrl, opened, type Link } from '../app/links.ts';
  import { live } from '../app/live.svelte.ts';
  import { focusHeading, focusOn, keepFocus } from '../app/page.ts';
  import { submits } from '../app/typing.ts';
  import { problemText } from '../auth/text.ts';
  import { isWorthATry, Joining, needsAnswer } from '../groups/join.svelte.ts';
  import { countKept, keptText } from '../groups/kept.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { formatDayOf } from '../i18n/intl.ts';
  import { systemClock } from '../ports/clock.ts';
  import { systemRng } from '../ports/rng.ts';
  import { viewGroup } from '../sync';
  import Banner from './Banner.svelte';
  import Busy from './Busy.svelte';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import CopyText from './CopyText.svelte';
  import Field from './Field.svelte';
  import InstallHelp from './InstallHelp.svelte';
  import JoinQuestion from './JoinQuestion.svelte';
  import JoinTold from './JoinTold.svelte';
  import Live from './Live.svelte';
  import MaskedLink from './MaskedLink.svelte';
  import Msg from './Msg.svelte';
  import Name from './Name.svelte';
  import PasteLink from './PasteLink.svelte';
  import Row from './Row.svelte';
  import Screen from './Screen.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: Pick<
      App,
      | 'phase'
      | 'pending'
      | 'online'
      | 'asking'
      | 'identity'
      | 'store'
      | 'enter'
      | 'finishSignOut'
      | 'askWho'
    >;
    leave: Pick<Leave, 'open'>;
    /** The link of the group. The caller makes a new one of these for another link. */
    link: Link;
    /**
     * Hears the link while the screen is needed although the group is on the phone or the link is used up,
     * and else null.
     */
    onstay: (link: Link | null) => void;
    /** Where our links lead. */
    origin?: string;
    hint?: InstallHint;
  };
  const {
    app,
    leave,
    link,
    onstay,
    origin = __PK_CONFIG__.origin,
    hint = installHint(),
  }: Props = $props();

  /** With more names than this the list is cut short, so that what stands below it stays in reach. */
  const MANY = 15;
  const FEW = 12;

  const joining = new Joining(
    untrack(() => ({
      app,
      link,
      clock: systemClock,
      rng: systemRng,
      locale: () => i18n.locale,
    })),
  );
  const { peek, question, told, kept } = $derived(joining);
  const group = $derived(peek.state === 'open' ? peek.name : '');
  const isSignedIn = $derived(app.identity?.account != null);
  const isAsked = $derived(question !== null && needsAnswer(question));

  // The first look, and another one when the network is back.
  $effect(() => {
    if (app.online || untrack(() => joining.peek.state === 'loading'))
      untrack(() => void joining.look());
  });
  $effect(() => () => joining.leave());

  const isOwnTold = $derived(joining.done && joining.ownSeat !== null);
  // Before the link goes, or the screen would go with it.
  $effect(() => onstay(joining.busy || isOwnTold || peek.state === 'closed' ? link : null));

  // The secret has done its work, or it opens nothing any more.
  $effect(() => {
    if (!joining.done && peek.state !== 'closed') return;
    if (untrack(() => opened.link) === link) opened.clear();
  });
  // Another screen under the same address, so the router moves no focus.
  $effect(() => {
    if (isOwnTold || peek.state === 'closed') void tick().then(focusHeading);
  });
  const stage = $derived(peek.state);
  let before = untrack(() => stage);
  // Nor when the names come in the place of what waited for them. Whoever is elsewhere by then stays there.
  $effect(() => {
    if (stage === before) return;
    before = stage;
    return keepFocus();
  });

  /** The name that somebody with an account had here already. It comes with the first round. */
  const own = $derived.by(() => {
    const { ownSeat } = joining;
    if (ownSeat === null || app.phase !== 'ready') return { value: null };
    const { store } = app;
    return live(async () => {
      const view = await store.read((all) => viewGroup(all, link.id));
      return view?.seats.find(({ id }) => id === ownSeat)?.name ?? null;
    }, null);
  });

  /** The names in the order in which they are shown: those that this phone had here come first. */
  const seats = $derived.by(() => {
    if (peek.state !== 'open') return [];
    const mine = kept.flatMap(({ seat }) => peek.seats.filter(({ id }) => id === seat));
    return [...mine, ...peek.seats.filter((seat) => !mine.includes(seat))];
  });
  let isAll = $state(false);
  /** Shows every name, and leads on to the first that was not there: the button goes. */
  async function showAll(): Promise<void> {
    isAll = true;
    await tick();
    // i18n-lint words: a selector
    focusOn(`li:nth-child(${FEW + 1}) button`);
  }
  const shown = $derived(isAll || seats.length <= MANY ? seats : seats.slice(0, FEW));
  const nameOf = (seat: string): string | null => joining.nameOf(seat);
  /** What was made under names that nobody can pick any more. */
  const stuck = $derived(kept.filter(({ seat }) => nameOf(seat) === null));
  const stuckCount = $derived(stuck.reduce((sum, { items }) => sum + items.length, 0));

  /** Says that the form stays, also when the first name to pick comes while somebody types. */
  let isNew = $state(false);
  let name = $state('');
  function typeName(typed: string): void {
    name = typed;
    isNew = true;
  }
  /** Shows the form for a new name in the place of the button that asks for it. */
  async function askName(): Promise<void> {
    isNew = true;
    await tick();
    // i18n-lint words: a selector
    focusOn('form input');
  }
  let looked = $state.raw<{ name: string; why: 'empty' | 'long' } | null>(null);
  const error = $derived(
    looked === null || looked.name !== name
      ? undefined
      : t(looked.why === 'empty' ? 'groups.error.empty' : 'groups.error.long_person'),
  );
  /** Whether the last answer is about a new name: then it stands with the field, and else in a sheet. */
  let isOfNew = $state(false);
  /** What to say beside the field: nothing once another name stands in it, or while a question is open. */
  const toldOfNew = $derived(isOfNew && !isAsked && joining.isTyped(name) ? told : null);

  const send = submits(async () => {
    const typed = name;
    isOfNew = true;
    const why = await joining.type(typed);
    looked = why === null ? null : { name: typed, why };
    return joining.done;
  });
  function pick(id: string): void {
    const seat = seats.find((each) => each.id === id);
    if (seat === undefined) return;
    isOfNew = false;
    void joining.pick(seat);
  }

  /** What became of the tap that copies the link, for the browser that keeps the person. */
  let copied = $state<'yes' | 'no' | null>(null);
  async function copyLink(): Promise<void> {
    copied = (await writeCopied(groupUrl(origin, link.id, link.secret))) ? 'yes' : 'no';
  }

  let isHelping = $state(false);
</script>

{#snippet inside()}
  {#if hint === 'safari' || hint === 'chrome'}
    <Banner tone="warn" action={{ label: t('join.copy_link'), run: () => void copyLink() }}>
      <p>
        {#if copied === 'yes'}<Msg key="join.inside_copied" />
        {:else}<Msg key={hint === 'safari' ? 'join.inside_safari' : 'join.inside_chrome'} />{/if}
      </p>
    </Banner>
    {#if copied === 'no'}
      <p><Msg key="link.failed" /></p>
      <MaskedLink link={groupUrl(origin, link.id, link.secret)} />
    {/if}
  {/if}
{/snippet}

{#snippet form()}
  <Card>
    <form onsubmit={send}>
      <Field label={t('join.name')} {error} bind:value={() => name, typeName} />
      <JoinTold told={toldOfNew} {isSignedIn} />
      <Button type="submit" busy={joining.busy && !isAsked}>
        {#if isWorthATry(toldOfNew)}<Msg key="join.again" />{:else}<Msg key="join.go" />{/if}
      </Button>
    </form>
  </Card>
{/snippet}

{#if isOwnTold}
  <Screen title={group} raw tabs>
    <p>
      {#if own.value === null}<Msg key="join.already_unknown" />
      {:else}<Msg key="join.already" args={{ name: { raw: own.value } }} />{/if}
    </p>
    <Button onclick={() => onstay(null)}><Msg key="join.already_go" /></Button>
  </Screen>
{:else if peek.state === 'closed'}
  <Screen title={t('join.closed_title')} back="/" tabs={app.phase === 'ready'}>
    <p><Msg key="join.closed" /></p>
    {#if kept.length > 0}
      <p>
        <Msg
          key="groups.gone.kept"
          args={{ n: kept.reduce((sum, { items }) => sum + items.length, 0) }}
        />
      </p>
    {/if}
    <PasteLink {leave} kind="main"><Msg key="groups.gone.open" /></PasteLink>
  </Screen>
{:else if peek.state !== 'open'}
  <Screen title={t('join.title')} back="/" tabs={app.phase === 'ready'}>
    {@render inside()}
    {#if peek.state === 'loading'}
      <Busy label={t('ui.loading')} />
    {:else}
      <Live role="status">
        <p>
          {#if peek.state === 'failed'}{problemText(peek.problem)}
          {:else}<Msg key="join.offline" />{/if}
        </p>
      </Live>
      <Button onclick={() => void joining.look()}><Msg key="join.again" /></Button>
    {/if}
  </Screen>
{:else}
  <Screen title={peek.name} raw back="/" tabs={app.phase === 'ready'}>
    {@render inside()}
    {#if peek.until !== null}
      <Banner tone="warn">
        <p>
          <Msg
            key="join.away"
            args={{ group: { raw: peek.name }, day: formatDayOf(peek.until, i18n.region) }}
          />
        </p>
      </Banner>
    {/if}
    <p><Msg key={seats.length > 0 ? 'join.what' : 'join.what_empty'} /></p>
    {#if stuckCount > 0}
      <Card>
        <p><Msg key="join.kept_gone" args={{ n: stuckCount }} /></p>
        <CopyText text={stuck.map((each) => keptText(each, nameOf, peek.name)).join('\n\n')} />
      </Card>
    {/if}

    {#if seats.length > 0}
      <h2><Msg key="join.who" /></h2>
      <Card rows>
        <ul>
          {#each shown as seat (seat.id)}
            {@const { waiting, refused } = countKept(kept.find((each) => each.seat === seat.id))}
            <li>
              <Row onclick={() => pick(seat.id)}>
                <Name name={seat.name} note={waiting + refused > 0 ? t('join.last') : undefined} />
                {#if waiting > 0}
                  <small><Msg key="join.waiting" args={{ n: waiting }} /></small>
                {/if}
                {#if refused > 0}
                  <small><Msg key="join.refused" args={{ n: refused }} /></small>
                {/if}
              </Row>
            </li>
          {/each}
        </ul>
      </Card>
      {#if shown.length < seats.length}
        <Button kind="quiet" onclick={() => void showAll()}
          ><Msg key="join.show_all" args={{ n: seats.length }} /></Button
        >
      {/if}
    {:else}
      <h2><Msg key="join.who_new" /></h2>
    {/if}
    {#if isNew || seats.length === 0}{@render form()}
    {:else}
      <Button kind="quiet" onclick={() => void askName()}><Msg key="join.other" /></Button>
    {/if}

    <p class="more"><Msg key="join.open" /></p>
    {#if hint === 'ios' && app.phase !== 'ready'}
      <p class="more">
        <Msg key="join.install" />
        <button type="button" onclick={() => (isHelping = true)}
          ><Msg key="banner.install_go" /></button
        >
      </p>
    {/if}
    <nav>
      {#if !isSignedIn}<a href="/signin"><Msg key="join.signin" /></a>{/if}
      <a href="/privacy"><Msg key="join.privacy" /></a>
    </nav>
  </Screen>
{/if}

<!-- Another question is another sheet, which does not hear a second tap that was meant for the last one. -->
{#key question}
  {#if question !== null && isAsked}
    <JoinQuestion {joining} {question} {group} {isSignedIn} />
  {/if}
{/key}
<Sheet
  open={question === null && !isOfNew && told !== null && told.why !== 'closed'}
  title={t('join.not_yet')}
  onclose={() => joining.cancel()}
>
  <JoinTold {told} {isSignedIn} />
  {#snippet actions()}
    <Button onclick={() => joining.cancel()}><Msg key="join.ask.back" /></Button>
  {/snippet}
</Sheet>
<InstallHelp
  open={isHelping}
  {hint}
  isWaiting={false}
  isGuest
  onclose={() => (isHelping = false)}
/>

<style>
  p {
    margin: 0;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  small {
    position: relative;
    display: block;
    color: var(--text2);
  }

  .more {
    color: var(--text2);
  }

  button {
    display: inline-flex;
    align-items: center;
    min-width: 44px;
    min-height: 44px;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--accent);
    font-weight: 600;
    text-align: start;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }

  nav {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-5);
  }

  a {
    display: inline-flex;
    align-items: center;
    min-width: 44px;
    min-height: 44px;
  }
</style>
