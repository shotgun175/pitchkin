<script lang="ts">
  import { watchPage } from '../app/page.ts';
  import Button from './Button.svelte';
  import Msg from './Msg.svelte';

  /** The whole link, which opens the group for whoever sees it. */
  const { link }: { link: string } = $props();

  /** What stands in its place. */
  const COVER = '.../g/...';
  /** How long it stays to be seen. */
  const SEEN = 60_000;
  /** The link that the person wanted to see; another one is covered again. */
  let shown = $state<string | null>(null);
  const isShown = $derived(shown === link);

  function cover(): void {
    shown = null;
  }

  // Whoever takes the phone later, or sees the apps that were open, finds it covered.
  $effect(() => {
    if (!isShown) return;
    const timer = setTimeout(cover, SEEN);
    const stop = watchPage((what) => {
      if (what === 'seen') cover();
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  });
</script>

<div>
  {#if isShown}
    <p class="whole" data-raw>{link}</p>
  {:else}
    <!-- Not a word of it is on the page, so nothing can read it out or copy it. -->
    <p aria-hidden="true" data-raw>{COVER}</p>
  {/if}
  <Button kind="quiet" onclick={() => (shown = isShown ? null : link)}
    >{#if isShown}<Msg key="link.hide" />{:else}<Msg key="link.show" />{/if}</Button
  >
</div>

<style>
  div {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  p {
    margin: 0;
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--sunk);
    color: var(--text2);
    overflow-wrap: anywhere;
    /* An address reads from left to right in every language. */
    direction: ltr;
    text-align: start;
  }

  .whole {
    color: var(--text);
    -webkit-user-select: all;
    user-select: all;
  }
</style>
