<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n/index.svelte.ts';
  import Icon from './Icon.svelte';

  type Props = {
    open: boolean;
    title: string;
    /** Called once when a person closes it; the caller then sets open to false. */
    onclose: () => void;
    children: Snippet;
    actions?: Snippet;
  };
  const { open, title, onclose, children, actions }: Props = $props();
  const id = $props.id();
  let dialog: HTMLDialogElement | undefined = $state();
  /** Whether a tap began on the page behind, so that marking a text and letting go outside closes nothing. */
  let outside = false;

  $effect(() => {
    if (open && dialog?.open === false) dialog.showModal();
    else if (!open && dialog?.open) dialog.close();
  });
</script>

<!-- The browser closes it on Escape and gives the focus back; every way out ends in the close event. -->
<dialog
  bind:this={dialog}
  aria-labelledby={id}
  onclose={() => {
    if (open) onclose();
  }}
  onpointerdown={(event) => (outside = event.target === dialog)}
  onclick={(event) => {
    if (outside && event.target === dialog) dialog?.close();
  }}
>
  <div class="inside">
    <header>
      <!-- The focus starts here, so that a screen reader reads what this is before what can be done. -->
      <!-- svelte-ignore a11y_autofocus -->
      <h2 {id} tabindex="-1" autofocus>{title}</h2>
      <button type="button" aria-label={t('ui.close')} onclick={() => dialog?.close()}
        ><Icon name="close" /></button
      >
    </header>
    <div class="content">{@render children()}</div>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: 100%;
    max-width: 560px;
    max-height: calc(100vh - var(--sai-top) - 24px);
    max-height: calc(100dvh - var(--sai-top) - 24px);
    margin: auto auto 0;
    padding: 0;
    border: 0;
    border-block-start: 1px solid var(--line);
    border-radius: var(--radius-card) var(--radius-card) 0 0;
    background: var(--card);
    /* Dims the page behind. ::backdrop cannot read the colors on every phone. */
    box-shadow: 0 0 0 200vmax color-mix(in srgb, var(--onSpark) 55%, transparent);
    color: var(--text);
    overflow: hidden auto;
    overscroll-behavior: contain;
  }

  dialog[open] {
    animation: rise 0.22s ease-out;
  }

  dialog::backdrop {
    background: transparent;
  }

  :global(html:has(dialog[open])) {
    overflow: hidden;
  }

  @keyframes rise {
    from {
      transform: translateY(48px);
    }
  }

  .inside {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 0 max(var(--space-4), var(--sai-right)) calc(var(--space-4) + var(--sai-bottom))
      max(var(--space-4), var(--sai-left));
  }

  header {
    position: sticky;
    z-index: 1;
    inset-block-start: 0;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-3);
    /* The cross stands at the edge of the text, and its place never goes under the notch. */
    margin-inline-end: calc(-1 * max(0px, 12px - var(--sai-right)));
    padding-block: var(--space-3) 0;
    background: var(--card);
  }

  h2 {
    min-width: 0;
    padding-block: 7px;
    overflow-wrap: anywhere;
  }

  h2:focus-visible {
    outline: none;
  }

  header button {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text2);
    cursor: pointer;
  }

  header button:active {
    background: var(--tint);
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .content > :global(p) {
    margin: 0;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-block-start: var(--space-2);
  }
</style>
