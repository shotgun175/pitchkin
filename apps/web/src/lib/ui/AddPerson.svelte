<script lang="ts">
  import { tick } from 'svelte';
  import type { App } from '../app/app.svelte.ts';
  import { submits } from '../app/typing.ts';
  import { nameWarning, personNameProblem, sameName } from '../groups/names.ts';
  import { addSeatOp } from '../groups/ops.ts';
  import { t } from '../i18n/index.svelte.ts';
  import { systemClock } from '../ports/clock.ts';
  import { systemRng } from '../ports/rng.ts';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    app: Pick<App, 'create' | 'canSave' | 'full'>;
    /** The id of the group. */
    g: string;
    /** The names in it, also those that wait to be sent. */
    taken: string[];
    open: boolean;
    /** Says that the group left the phone while somebody typed. */
    isLeft: boolean;
    /** What is typed. It outlasts the sheet, which may be closed by a tap beside it. */
    name: string;
    onclose: () => void;
  };
  let { app, g, taken, open, isLeft, name = $bindable(), onclose }: Props = $props();

  /** The second of two taps in a row is not a second person, nor an answer to what was just asked. */
  const TWICE = 700;

  /** What was wrong with a name, or to be said of it; another name has not been looked at. */
  let looked = $state.raw<{ name: string; why: 'empty' | 'long' | 'same' | 'mixed' } | null>(null);
  let lookedAt = 0;
  let isFailed = $state(false);
  let isSaving = $state(false);
  let added = $state<string | null>(null);
  let addedAt = Number.NEGATIVE_INFINITY;

  const said = $derived(looked !== null && looked.name === name ? looked.why : null);
  const warning = $derived(said === 'same' || said === 'mixed' ? said : null);
  const isOff = $derived(!app.canSave || isLeft);
  const error = $derived(
    said === 'empty'
      ? t('groups.error.empty')
      : said === 'long'
        ? t('groups.error.long_person')
        : undefined,
  );

  /** Adds the person, or says why not; false when nobody was added. */
  async function add({ timeStamp }: SubmitEvent): Promise<boolean> {
    if (isSaving || isOff) return false;
    const typed = name;
    const problem = personNameProblem(typed);
    if (problem === 'empty' && timeStamp - addedAt < TWICE) return false;
    const why = problem ?? nameWarning(typed, taken);
    if (why !== null && (problem !== null || warning === null)) {
      looked = { name: typed, why };
      lookedAt = timeStamp;
      return false;
    }
    if (warning !== null && timeStamp - lookedAt < TWICE) return false;
    isSaving = true;
    isFailed = false;
    try {
      await app.create(addSeatOp(g, typed, systemClock, systemRng));
      added = typed.trim();
      addedAt = timeStamp;
      looked = null;
      if (name === typed) name = '';
      return true;
    } catch {
      isFailed = true;
      return false;
    } finally {
      isSaving = false;
    }
  }

  const send = submits(add);
  async function submit(event: SubmitEvent): Promise<void> {
    const form = event.currentTarget as HTMLFormElement;
    const before = added;
    added = null;
    await send(event);
    // The next name can be typed at once.
    if (added !== null) {
      await tick();
      form.querySelector('input')?.focus();
    } else if (name === '' && looked === null) added = before;
  }

  function close(): void {
    added = null;
    looked = null;
    isFailed = false;
    onclose();
  }
</script>

<Sheet {open} title={t('groups.add')} onclose={close}>
  <!-- A form that is not on the page holds nothing. -->
  {#if open}
    <form onsubmit={submit}>
      <Field label={t('groups.add.name')} {error} bind:value={name} />
      <Live role="status">
        {#if isOff}<p><Msg key="groups.error.off" /></p>
        {:else if warning === 'same'}
          <p>
            <Msg key="groups.add.same" args={{ name: { raw: sameName(name, taken) ?? name } }} />
          </p>
        {:else if warning === 'mixed'}<p><Msg key="groups.add.mixed" /></p>
        {:else if isFailed}
          <p class="wrong"><Msg key={app.full ? 'groups.error.full' : 'groups.error.save'} /></p>
        {:else if added !== null && name === ''}
          <p><Msg key="groups.add.done" args={{ name: { raw: added } }} /></p>
        {/if}
      </Live>
      <Button type="submit" busy={isSaving} disabled={isOff}>
        {#if warning === 'same'}<Msg key="groups.add.another" />
        {:else if warning === 'mixed'}<Msg key="groups.add.anyway" />
        {:else}<Msg key="groups.add.go" />{/if}
      </Button>
    </form>
  {/if}
</Sheet>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  p {
    margin: 0;
  }

  .wrong {
    color: var(--owe);
  }
</style>
