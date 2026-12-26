<script lang="ts">
  import { isPageSeen } from '../app/page.ts';
  import Icon from './Icon.svelte';

  type Shared = {
    label: string;
    value: string;
    hint?: string;
    error?: string | undefined;
    autocomplete?: string;
    /** What the last key of the phone's keyboard says. */
    enter?: 'next' | 'go';
  };
  // maxlength counts in another way than the engine, so a field for a name cannot have one.
  type Props = Shared &
    (
      | { kind?: 'text'; maxlength?: undefined; showLabel?: undefined; hideLabel?: undefined }
      | {
          kind: 'email' | 'code' | 'link';
          maxlength?: number;
          showLabel?: undefined;
          hideLabel?: undefined;
        }
      | {
          kind: 'password' | 'new-password';
          maxlength?: number;
          showLabel: string;
          hideLabel: string;
        }
    );
  let {
    label,
    value = $bindable(),
    kind = 'text',
    hint,
    error,
    autocomplete,
    enter,
    maxlength,
    showLabel,
    hideLabel,
  }: Props = $props();

  const id = $props.id();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  let shown = $state(false);
  /** Says that no copy of it may be kept; the forms of the app keep what was typed, to see what is unsaved. */
  const isUncopied = $derived(kind === 'code' || kind === 'password' || kind === 'new-password');
  const secret = $derived(kind === 'password' || kind === 'new-password');
  const described = $derived(
    [hint === undefined ? '' : hintId, error === undefined ? '' : errorId].join(' ').trim(),
  );
  const type = $derived(secret && !shown ? 'password' : kind === 'email' ? 'email' : 'text');
  /** What a phone and a password manager fill in, unless the caller knows better. */
  const FILL = {
    text: 'off',
    email: 'email',
    password: 'current-password',
    'new-password': 'new-password',
    code: 'off',
    link: 'off',
  } as const;

  /** Hides the password again once its form is sent, however far the event gets. */
  function sent({ target }: SubmitEvent): void {
    if (target instanceof HTMLFormElement && target.elements.namedItem(id) !== null) shown = false;
  }

  /** Hides it too when nobody sees the page any more: whoever comes back may be somebody else. */
  function left(): void {
    if (!isPageSeen()) shown = false;
  }
</script>

<svelte:window onsubmitcapture={sent} />
<svelte:document onvisibilitychange={left} />

<div class="field">
  <!-- ui-lint id: made by Svelte -->
  <label id={labelId} for={id}>{label}</label>
  <!-- ui-lint id: made by Svelte -->
  {#if hint !== undefined}<small id={hintId}>{hint}</small>{/if}
  <div class="box" class:wrong={error !== undefined}>
    <input
      {id}
      {type}
      {value}
      {maxlength}
      data-secret={isUncopied ? '' : undefined}
      autocomplete={(autocomplete ?? FILL[kind]) as 'off'}
      autocapitalize={kind === 'text' ? undefined : kind === 'code' ? 'characters' : 'none'}
      enterkeyhint={enter}
      inputmode={kind === 'link' ? 'url' : undefined}
      autocorrect={kind === 'text' ? undefined : 'off'}
      spellcheck={kind === 'text' ? undefined : false}
      aria-describedby={described || undefined}
      aria-invalid={error === undefined ? undefined : true}
      oninput={(event) => (value = event.currentTarget.value)}
    />
    {#if secret}
      <!-- Its words say what it does now. Pressing it leaves the focus in the field, so the keyboard stays. -->
      <button
        type="button"
        aria-describedby={labelId}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => (shown = !shown)}>{shown ? hideLabel : showLabel}</button
      >
    {/if}
  </div>
  <!-- Always there, so that a screen reader tells an error that comes later. -->
  <div aria-live="polite">
    {#if error !== undefined}
      <!-- ui-lint id: made by Svelte -->
      <p id={errorId}><Icon name="error" /><span>{error}</span></p>
    {/if}
  </div>
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  label {
    font-weight: 600;
  }

  small {
    color: var(--text2);
  }

  .box {
    display: flex;
    margin-block-start: 2px;
    border: 1.5px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--card);
  }

  .wrong {
    border-color: var(--owe);
    box-shadow: inset 0 0 0 1px var(--owe);
  }

  .box:has(input:focus-visible) {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  input {
    flex: 1 1 0;
    box-sizing: border-box;
    min-width: 0;
    min-height: 48px;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: var(--text);
    /* Under 16 px an iPhone zooms into the field, also when a person chose small text. */
    font-size: max(16px, var(--size-body));
    appearance: none;
  }

  /* The box around it shows the focus. */
  input:focus-visible {
    outline: none;
  }

  button {
    flex: none;
    min-width: 44px;
    min-height: 44px;
    padding: 0 var(--space-3);
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: var(--accent);
    font-weight: 600;
    cursor: pointer;
  }

  p {
    display: flex;
    gap: 6px;
    margin: 2px 0 0;
    color: var(--owe);
    font-size: var(--size-small);
  }

  p > :global(svg) {
    width: clamp(20px, 1.4em, 36px);
    height: clamp(20px, 1.4em, 36px);
  }

  p > span {
    min-width: 0;
  }
</style>
