<script lang="ts" generics="T extends string">
  type Props = {
    /** What is chosen, for a screen reader; the card around it says it to everybody else. */
    label: string;
    /** `isRaw` marks a label that is the same in every language, such as the name of one. */
    options: readonly { value: T; label: string; isRaw?: boolean }[];
    value: T;
    onchoose: (value: T) => void;
  };
  const { label, options, value, onchoose }: Props = $props();
  const id = $props.id();
</script>

<div class="choice" role="radiogroup" aria-label={label}>
  {#each options as option (option.value)}
    <label>
      <span data-raw={option.isRaw || undefined}>{option.label}</span>
      <!-- ui-lint name: made by Svelte -->
      <input
        type="radio"
        name={id}
        value={option.value}
        checked={option.value === value}
        onchange={() => onchoose(option.value)}
      />
    </label>
  {/each}
</div>

<style>
  label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    min-height: 52px;
    padding-inline: var(--space-4);
    line-height: 1.35;
    cursor: pointer;
    touch-action: manipulation;
  }

  label:not(:first-child) {
    border-block-start: 1px solid var(--line);
  }

  span {
    min-width: 0;
    padding-block: var(--space-1);
    overflow-wrap: anywhere;
  }

  /* The ring is drawn; the rest of the 44 px can be tapped too. */
  input {
    position: relative;
    flex: none;
    width: 44px;
    height: 44px;
    margin: 0;
    margin-inline-end: -10px;
    border-radius: 50%;
    appearance: none;
    cursor: pointer;
  }

  input::before {
    position: absolute;
    box-sizing: border-box;
    inset: 10px;
    border: 2px solid var(--control);
    border-radius: 50%;
    background: var(--card);
    content: '';
  }

  /* A border, which stays where a person chose the colors and backgrounds go. */
  input:checked::before {
    border: 7px solid var(--button);
  }

  input:focus-visible {
    outline-offset: -6px;
  }
</style>
