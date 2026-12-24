<script lang="ts">
  import Live from './Live.svelte';

  const { label }: { label?: string } = $props();
</script>

{#snippet dots()}
  <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
{/snippet}

{#if label === undefined}
  {@render dots()}
{:else}
  <Live role="status"><p>{@render dots()}{label}</p></Live>
{/if}

<style>
  p {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    margin: 0;
    padding: var(--space-5);
    color: var(--text2);
    text-align: center;
  }

  /* Three dots say "working" also while they stand still, for a person who asks for less movement. */
  .dots {
    display: inline-flex;
    gap: 6px;
  }

  /* Borders, which stay where a person chose the colors and backgrounds go. */
  i {
    border: 4px solid currentcolor;
    border-radius: 50%;
    animation: beat 1.2s ease-in-out infinite;
  }

  i:nth-child(2) {
    animation-delay: 0.15s;
  }

  i:nth-child(3) {
    animation-delay: 0.3s;
  }

  @keyframes beat {
    0%,
    60%,
    100% {
      transform: none;
    }

    30% {
      transform: translateY(-5px);
    }
  }
</style>
