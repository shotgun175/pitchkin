<script lang="ts">
  type Props = { label: string; checked: boolean; hint?: string };
  let { label, checked = $bindable(), hint }: Props = $props();
  const id = $props.id();
  const name = `${id}-label`;
  const more = `${id}-hint`;
</script>

<label>
  <span class="words">
    <!-- ui-lint id: made by Svelte -->
    <span id={name}>{label}</span>
    {#if hint !== undefined}
      <!-- ui-lint id: made by Svelte -->
      <small id={more}>{hint}</small>
    {/if}
  </span>
  <input
    type="checkbox"
    role="switch"
    aria-labelledby={name}
    aria-describedby={hint === undefined ? undefined : more}
    bind:checked
  />
</label>

<style>
  label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    min-height: 44px;
    line-height: 1.35;
    cursor: pointer;
    touch-action: manipulation;
  }

  .words {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  small {
    display: block;
    color: var(--text2);
  }

  /* The track and the knob are drawn; the rest of the 44 px can be tapped too. */
  input {
    position: relative;
    flex: none;
    width: 52px;
    height: 44px;
    margin: 0;
    border-radius: var(--radius-control);
    appearance: none;
    cursor: pointer;
  }

  input::before,
  input::after {
    position: absolute;
    box-sizing: border-box;
    border-radius: 999px;
    content: '';
    transition: 0.15s ease-out;
    transition-property: background-color, border-color, inset-inline-start;
  }

  input::before {
    inset: 6px 0;
    border: 2px solid var(--control);
    background: var(--card);
  }

  input::after {
    inset-block-start: 12px;
    inset-inline-start: 6px;
    width: 20px;
    height: 20px;
    background: var(--control);
  }

  input:checked::before {
    border-color: var(--button);
    background: var(--button);
  }

  input:checked::after {
    inset-inline-start: 26px;
    background: var(--onButton);
  }
</style>
