<script lang="ts">
  import { isWorthATry, type Joining, type Question } from '../groups/join.svelte.ts';
  import { keptText } from '../groups/kept.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import CopyText from './CopyText.svelte';
  import JoinTold from './JoinTold.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    joining: Joining;
    question: Question;
    /** The name of the group. */
    group: string;
    isSignedIn: boolean;
  };
  const { joining, question, group, isSignedIn }: Props = $props();

  const { choice, doubt, lost, waiting, refused, until } = $derived(question);
  const name = $derived(choice.seat.name);
  const count = $derived(lost.reduce((sum, { items }) => sum + items.length, 0));
  const keeper = $derived(joining.keeper);
  const title = $derived.by(() => {
    if (doubt !== null && doubt !== 'mixed')
      return t('join.same', { name: { raw: doubt.same.name } });
    return until === null
      ? t('join.ask.title', { name: { raw: name } })
      : t('join.back.title', { group: { raw: group }, name: { raw: name } });
  });
  /** The text of the button that joins and removes what would be lost, for the sentence that names it. */
  const go = $derived(t('join.kept_go', { n: count, name: { raw: name } }));
  const isAgain = $derived(isWorthATry(joining.told));
</script>

<Sheet open {title} onclose={() => joining.cancel()}>
  {#if doubt === 'mixed'}
    <p><Msg key="groups.add.mixed" /></p>
  {:else if doubt === null}
    {#if waiting > 0}
      <p><Msg key="join.waiting" args={{ n: waiting }} /></p>
    {/if}
    {#if refused > 0}
      <p><Msg key="join.refused" args={{ n: refused }} /></p>
    {/if}
    {#each lost as { seat, items } (seat)}
      {@const from = joining.nameOf(seat)}
      <p>
        {#if from === null}
          <Msg key="join.kept_nameless" args={{ n: items.length, name: { raw: name } }} />
        {:else}
          <Msg
            key="join.kept"
            args={{ n: items.length, from: { raw: from }, name: { raw: name } }}
          />
        {/if}
      </p>
    {/each}
    {#if until !== null}
      <p><Msg key="join.back.body" args={{ name: { raw: name } }} /></p>
    {:else if lost.length === 0}
      <p><Msg key="join.ask.body" args={{ name: { raw: name } }} /></p>
    {/if}
  {/if}
  <JoinTold
    told={joining.told}
    {isSignedIn}
    button={doubt === null && lost.length > 0 ? go : undefined}
  />
  <!-- A button lays its parts side by side, so words with a name between them are one part. -->
  {#snippet actions()}
    {#if doubt === 'mixed'}
      <Button onclick={() => void joining.isAnother()}
        ><span><Msg key="join.ask.go" args={{ name: { raw: name } }} /></span></Button
      >
    {:else if doubt !== null}
      <Button onclick={() => void joining.isSame()}><Msg key="join.mine" /></Button>
      <Button kind="quiet" onclick={() => void joining.isAnother()}
        ><span><Msg key="join.new_same" args={{ name: { raw: name } }} /></span></Button
      >
    {:else if lost.length > 0}
      {#if keeper !== null}
        <Button disabled={joining.busy} onclick={() => void joining.keep()}
          ><span><Msg key="join.ask.go" args={{ name: { raw: keeper.name } }} /></span></Button
        >
      {/if}
      <CopyText
        text={lost
          .map((each) => keptText(each, (seat) => joining.nameOf(seat), group))
          .join('\n\n')}
      />
      <Button kind="danger" busy={joining.busy} onclick={() => void joining.join()}
        ><span><Msg key="join.kept_go" args={{ n: count, name: { raw: name } }} /></span></Button
      >
    {:else}
      <Button busy={joining.busy} onclick={() => void joining.join()}>
        {#if isAgain}<Msg key="join.again" />
        {:else if until !== null}<Msg key="join.back.go" />
        {:else}<span><Msg key="join.ask.go" args={{ name: { raw: name } }} /></span>{/if}
      </Button>
      <Button kind="quiet" disabled={joining.busy} onclick={() => joining.cancel()}
        ><Msg key="join.ask.back" /></Button
      >
    {/if}
  {/snippet}
</Sheet>

<style>
  p {
    margin: 0;
  }
</style>
