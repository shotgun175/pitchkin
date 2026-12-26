<script lang="ts">
  import { CURRENCY_EXPONENTS } from '@pitchkin/engine';
  import type { App } from '../app/app.svelte.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { submits } from '../app/typing.ts';
  import { groupNameProblem } from '../groups/names.ts';
  import { createGroupOp, type GroupKind } from '../groups/ops.ts';
  import { currencyOf, FIRST_KIND, KINDS } from '../groups/view.ts';
  import { i18n, t } from '../i18n/index.svelte.ts';
  import { currencyNames } from '../i18n/intl.ts';
  import { systemClock } from '../ports/clock.ts';
  import { systemRng } from '../ports/rng.ts';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    app: Pick<App, 'create' | 'canSave' | 'full' | 'identity' | 'profile'>;
    leave: Pick<Leave, 'done'>;
  };
  const { app, leave }: Props = $props();
  const id = $props.id();

  const kinds = Object.entries(KINDS) as [GroupKind, (typeof KINDS)[GroupKind]][];

  let name = $state('');
  let kind = $state<GroupKind>(FIRST_KIND);
  /** What the person picked; until then it is the currency of their account. */
  let picked = $state<string | null>(null);
  const isGuest = $derived(app.identity !== null && app.identity.account === null);
  const own = $derived(currencyOf(app.profile));
  const cur = $derived(picked ?? own);
  const currencies = $derived.by(() => {
    const all = currencyNames(CURRENCY_EXPONENTS.keys(), i18n.region);
    return [...all.filter(({ code }) => code === own), ...all.filter(({ code }) => code !== own)];
  });

  let looked = $state.raw<{ name: string; why: 'empty' | 'long' } | null>(null);
  let isFailed = $state(false);
  let isSaving = $state(false);
  const error = $derived(
    looked === null || looked.name !== name
      ? undefined
      : t(looked.why === 'empty' ? 'groups.error.empty' : 'groups.error.long_group'),
  );

  /** The id of the group once it is on the phone. */
  let made: string | null = null;
  const send = submits(async () => {
    const { profile } = app;
    if (isSaving || made !== null || !app.canSave || profile === null) return false;
    const why = groupNameProblem(name);
    if (why !== null) {
      looked = { name, why };
      return false;
    }
    isSaving = true;
    isFailed = false;
    try {
      const op = createGroupOp({ name, type: kind, cur, me: profile.name }, systemClock, systemRng);
      await app.create(op);
      made = op.g;
      return true;
    } catch {
      isFailed = true;
      return false;
    } finally {
      isSaving = false;
    }
  });
  async function submit(event: SubmitEvent): Promise<void> {
    await send(event);
    // Only now nothing in the form is unsaved any more, so nobody is asked whether to leave it.
    if (made !== null) leave.done(`/g/${made}`);
  }
</script>

<Screen title={t('groups.new')} back="/">
  {#if isGuest}
    <p><Msg key="groups.make.guest" /></p>
  {:else}
    <form onsubmit={submit}>
      <Field label={t('groups.name')} {error} bind:value={name} />

      <fieldset>
        <legend><Msg key="groups.kind" /></legend>
        <div class="kinds">
          {#each kinds as [value, label] (value)}
            <label>
              <!-- ui-lint name: made by Svelte -->
              <input type="radio" name={`${id}-kind`} {value} bind:group={kind} />
              <span class="sign"><Icon name="check" /></span>
              <!-- i18n-lint key: none of them has an argument -->
              <span><Msg key={label} /></span>
            </label>
          {/each}
        </div>
      </fieldset>

      <div class="currency">
        <label for={`${id}-currency`}><Msg key="groups.currency" /></label>
        <span class="box">
          <!-- The browser has the names of the currencies, so they are no texts of the app. -->
          <!-- ui-lint id: made by Svelte -->
          <select
            id={`${id}-currency`}
            data-raw
            value={cur}
            onchange={(event) => (picked = event.currentTarget.value)}
          >
            <!-- The code comes first, since large text cuts off the end. -->
            {#each currencies as { code, name: words } (code)}
              <option value={code}>{code}, {words}</option>
            {/each}
          </select>
          <Icon name="forward" />
        </span>
      </div>

      <div class="end">
        <Live role="status">
          {#if !app.canSave}<p><Msg key="groups.error.off" /></p>
          {:else if app.profile === null}<p><Msg key="groups.make.wait" /></p>
          {:else if isFailed}
            <p class="wrong"><Msg key={app.full ? 'groups.error.full' : 'groups.error.save'} /></p>
          {/if}
        </Live>
        <Button type="submit" busy={isSaving} disabled={!app.canSave || app.profile === null}
          ><Msg key="groups.make" /></Button
        >
      </div>
    </form>
  {/if}
</Screen>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }

  p {
    margin: 0;
  }

  .end {
    display: flex;
    flex-direction: column;
  }

  .end p {
    margin-block-end: var(--space-3);
  }

  .wrong {
    color: var(--owe);
  }

  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend,
  .currency > label {
    margin-block-end: var(--space-2);
    padding: 0;
    font-weight: 600;
  }

  .kinds {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr));
    gap: var(--space-2);
  }

  .kinds label {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    box-sizing: border-box;
    min-height: 48px;
    padding: var(--space-2) var(--space-3);
    border: 1.5px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--card);
    line-height: 1.3;
    text-align: center;
    cursor: pointer;
    touch-action: manipulation;
  }

  /* The whole box can be tapped, and is what a screen reader points at. */
  .kinds input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    border-radius: inherit;
    appearance: none;
    cursor: pointer;
  }

  /* Above the box that takes the tap, so that nothing lies over the words. */
  .kinds span {
    position: relative;
  }

  .sign {
    display: none;
  }

  .kinds label:has(input:checked) {
    border-color: var(--accent);
    background: var(--tint);
    box-shadow: inset 0 0 0 1px var(--accent);
    color: var(--accent);
    font-weight: 600;
  }

  label:has(input:checked) .sign {
    display: flex;
  }

  .currency {
    display: flex;
    flex-direction: column;
  }

  .box {
    position: relative;
    display: flex;
    align-items: center;
  }

  .box > :global(svg) {
    position: absolute;
    inset-inline-end: var(--space-3);
    color: var(--text2);
    pointer-events: none;
    transform: rotate(90deg);
  }

  select {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    min-height: 48px;
    margin: 0;
    padding: var(--space-2) calc(var(--space-3) + 32px) var(--space-2) var(--space-3);
    border: 1.5px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--card);
    color: var(--text);
    font-size: max(16px, var(--size-body));
    text-overflow: ellipsis;
    appearance: none;
  }
</style>
