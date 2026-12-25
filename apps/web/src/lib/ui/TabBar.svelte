<script lang="ts">
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  type Props = {
    items: { id: string; href: string; label: string; icon: IconName }[];
    /** The id of the open tab. */
    current: string;
  };
  const { items, current }: Props = $props();
</script>

<nav>
  {#each items as { id, href, label, icon } (id)}
    <!-- ui-lint href: the caller holds it to the same rule -->
    <a {href} aria-current={id === current ? 'page' : undefined}>
      <span class="sign"><Icon name={icon} filled={id === current} /></span>
      {label}
    </a>
  {/each}
</nav>

<style>
  nav {
    position: fixed;
    z-index: 1;
    inset: auto 0 0;
    display: flex;
    justify-content: center;
    padding: 0 var(--sai-right) var(--sai-bottom) var(--sai-left);
    border-block-start: 1px solid var(--line);
    background: var(--card);
  }

  /* The keyboard of a phone leaves little room, and a slip of the finger would lose what is typed. */
  @media (pointer: coarse) {
    :global(html:has(:is(input:not([type='checkbox'], [type='radio']), textarea):focus)) nav {
      display: none;
    }
  }

  a {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    box-sizing: border-box;
    min-width: 0;
    max-width: 140px;
    min-height: var(--tabs);
    padding: 6px 2px;
    color: var(--text2);
    font-size: var(--size-tab);
    font-weight: 500;
    line-height: 1.3;
    text-align: center;
    text-decoration: none;
    overflow-wrap: anywhere;
    touch-action: manipulation;
  }

  a:focus-visible {
    outline-offset: -3px;
    border-radius: var(--radius-control);
  }

  .sign {
    padding: 3px 18px;
    border-radius: 999px;
  }

  [aria-current] {
    color: var(--accent);
    font-weight: 700;
  }

  [aria-current] .sign,
  a:active .sign {
    background: var(--tint);
  }
</style>
