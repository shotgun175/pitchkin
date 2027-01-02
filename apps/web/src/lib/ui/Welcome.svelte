<script lang="ts">
  import type { Leave } from '../app/leave.svelte.ts';
  import Button from './Button.svelte';
  import Mark from './Mark.svelte';
  import Msg from './Msg.svelte';
  import PasteLink from './PasteLink.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    leave: Pick<Leave, 'open'>;
    /** Says that a guest's changes are still here, which only the link of their group brings on their way. */
    hasKept?: boolean;
  };
  const { leave, hasKept = false }: Props = $props();
</script>

{#snippet signIn()}
  <Button href="/signin" kind={hasKept ? 'quiet' : 'main'}><Msg key="welcome.signin" /></Button>
{/snippet}
{#snippet paste()}
  <PasteLink {leave} kind={hasKept ? 'main' : 'quiet'}
    >{#if hasKept}<Msg key="welcome.again" />{:else}<Msg key="welcome.paste" />{/if}</PasteLink
  >
{/snippet}

<Screen>
  <div class="hello">
    <Mark size={96} />
    <h1 tabindex="-1">Pitchkin</h1>
    <p class="line"><Msg key="welcome.line" /></p>
  </div>
  <div class="ways">
    <!-- What the person has to do comes first. -->
    {#if hasKept}{@render paste()}{@render signIn()}{:else}{@render signIn()}{@render paste()}{/if}
  </div>
  <p class="new"><Msg key="welcome.new" /></p>
  <nav>
    <a href="/privacy"><Msg key="welcome.privacy" /></a>
    <a href="/help/safety"><Msg key="welcome.safety" /></a>
  </nav>
</Screen>

<style>
  .hello {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    margin-block: auto var(--space-4);
    padding-block-start: var(--space-5);
    text-align: center;
  }

  h1 {
    margin-block-start: var(--space-3);
  }

  h1:focus-visible {
    outline: none;
  }

  p {
    margin: 0;
  }

  .line {
    max-width: 20em;
    color: var(--text2);
  }

  .ways {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .new {
    color: var(--text2);
    text-align: center;
  }

  nav {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0 var(--space-5);
    margin-block-end: auto;
  }

  a {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    text-align: center;
  }
</style>
