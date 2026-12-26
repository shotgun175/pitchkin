<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { sharesSignIn } from '../app/device.ts';
  import type { Loss } from '../app/exits.ts';
  import { live } from '../app/live.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: Pick<App, 'identity' | 'unsent' | 'store' | 'signOut'>;
    open: boolean;
    onclose: () => void;
    /** Whether this browser and the Home Screen may be signed in together. */
    isShared?: boolean;
  };
  const { app, open, onclose, isShared = sharesSignIn() }: Props = $props();

  /** How long a question that has just changed takes no answer, as when somebody taps twice. */
  const DEAF = 400;

  const isGuest = $derived(app.identity?.account === null);
  const groups = $derived.by(() => {
    const { store } = app;
    return live(() => store.groups(), []);
  });
  // An account that joined by a link has its place there on this phone alone. A group that was deleted is
  // none to come back to, so nothing is said of it.
  const byLink = $derived(
    groups.value.filter(
      ({ member }) => isGuest || (member.via === 'guest' && member.deleted_at === null),
    ),
  );
  const hasOwn = $derived(groups.value.some(({ member }) => member.via === 'account'));
  const alive = $derived(byLink.filter(({ member }) => member.deleted_at === null));
  const canOpen = $derived(alive.filter(({ member }) => member.link_secret !== null).length);
  const shut = $derived(alive.length - canOpen);
  // i18n-lint words: the choices of signout.open and signout.shut
  const isAll = (part: number): string => (part === byLink.length ? 'yes' : 'other');

  /** What would go, as far as the app shows it. */
  const seen = $derived.by((): Loss => {
    const { waiting, blocked, kept, nobodys } = app.unsent;
    return { waiting, blocked: blocked + kept + nobodys.count };
  });
  /** What would go as the app said when it was asked to sign out, and what was seen then. */
  let told = $state.raw<{ loss: Loss; seen: Loss } | null>(null);
  const loss = $derived(
    told !== null && told.seen.waiting === seen.waiting && told.seen.blocked === seen.blocked
      ? told.loss
      : seen,
  );
  const n = $derived(loss.waiting + loss.blocked);

  let isBusy = $state(false);
  let hasFailed = $state(false);

  /** Signs out with the loss that stands on the sheet. When more would go by now, the sheet asks again. */
  async function go(): Promise<void> {
    isBusy = true;
    hasFailed = false;
    try {
      const answer = await app.signOut(loss);
      // It stays busy: this page is over, and the start is on its way.
      if (!('ask' in answer)) return;
      told = { loss: answer.ask, seen };
      await new Promise((done) => setTimeout(done, DEAF));
    } catch {
      hasFailed = true;
    }
    isBusy = false;
  }

  /** Closes the sheet, unless the phone is being signed out by now. */
  function close(): void {
    if (isBusy) return;
    hasFailed = false;
    onclose();
  }
</script>

<Sheet {open} title={t(isGuest ? 'signout.guest_title' : 'signout.title')} onclose={close}>
  {#if n > 0}
    <Live role="status">
      <p>
        <strong>
          {#if loss.waiting > 0}<Msg key="signout.waiting" args={{ n }} />
          {:else}<Msg key="signout.refused" args={{ n }} />{/if}
        </strong>
      </p>
      {#if loss.waiting > 0}<p class="lost"><Msg key="signout.lost" /></p>{/if}
    </Live>
  {/if}
  <!-- The number of the groups is not known at once, and a wrong one would be read. -->
  {#if groups.ready}
    <p>
      {#if isGuest && byLink.length > 0}<Msg key="signout.groups" args={{ n: byLink.length }} />
      {:else}<Msg key="signout.removes" />{/if}
      {#if !isGuest}
        {#if hasOwn}<Msg key="signout.yours" args={{ joined: byLink.length }} />
        {:else if byLink.length > 0}<Msg key="signout.joined" args={{ n: byLink.length }} />{/if}
      {/if}
      {#if canOpen > 0}
        <Msg key="signout.open" args={{ all: isAll(canOpen), n: canOpen }} />
      {/if}
      {#if shut > 0}<Msg key="signout.shut" args={{ all: isAll(shut), n: shut }} />{/if}
    </p>
  {/if}
  {#if isShared}<p><Msg key="signout.shared" /></p>{/if}
  {#if !isGuest}<p><Msg key="signout.passkey" /></p>{/if}
  <p class="aside"><Msg key="ended.history" /></p>
  {#if hasFailed}<Live role="alert"><p class="failed"><Msg key="signout.failed" /></p></Live>{/if}
  {#snippet actions()}
    {#if n > 0}
      <Button onclick={close}>
        {#if loss.waiting > 0}<Msg key="signout.wait" />{:else}<Msg key="signout.back" />{/if}
      </Button>
      <Button kind="danger" busy={isBusy} onclick={() => void go()}
        ><Msg key="signout.anyway" /></Button
      >
    {:else}
      <Button kind={isGuest ? 'danger' : 'main'} busy={isBusy} onclick={() => void go()}>
        {#if isGuest}<Msg key="signout.guest" />{:else}<Msg key="signout.account" />{/if}
      </Button>
      <Button kind="quiet" onclick={close}><Msg key="signout.back" /></Button>
    {/if}
  {/snippet}
</Sheet>

<style>
  p {
    margin: 0;
  }

  .lost {
    margin-block-start: var(--space-3);
  }

  .aside {
    color: var(--text2);
  }

  .failed {
    color: var(--owe);
  }
</style>
