<script lang="ts">
  const { label }: { label?: string } = $props();
</script>

{#snippet dots()}
  <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
{/snippet}

{#if label === undefined}
  {@render dots()}
{:else}
  <p role="status">{@render dots()}{label}</p>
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

  i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentcolor;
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
