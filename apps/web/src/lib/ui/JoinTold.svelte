<script lang="ts">
  import { problemText } from '../auth/text.ts';
  import type { Told } from '../groups/join.svelte.ts';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';

  type Props = {
    told: Told | null;
    /** Says that whoever is here has an account, and cannot sign in to be somebody else. */
    isSignedIn: boolean;
    /** The text of the button that sends the same again, where that is not "Try again". */
    button?: string | undefined;
  };
  const { told, isSignedIn, button }: Props = $props();
</script>

<!-- What went wrong with joining, in one place for the question and the form. -->
<Live role="alert">
  {#if told !== null}
    <p>
      {#if told.why === 'offline'}<Msg key="join.offline" />
      {:else if told.why === 'lost' && button !== undefined}
        <Msg key="join.lost_tap" args={{ button: { raw: button } }} />
      {:else if told.why === 'lost'}<Msg key="join.lost" />
      {:else if told.why === 'busy'}<Msg key="auth.error.again" />
      {:else if told.why === 'full'}<Msg key="join.full" />
      {:else if told.why === 'taken'}<Msg key={isSignedIn ? 'join.taken_in' : 'join.taken'} />
      {:else if told.why === 'removed'}<Msg key="join.gone" />
      {:else if told.why === 'name'}<Msg key="auth.error.name_invalid" />
      {:else if told.why === 'today'}<Msg key="join.too_many" />
      {:else if told.why === 'other'}{problemText(told.problem)}{/if}
    </p>
  {/if}
</Live>

<style>
  p {
    margin: 0;
    color: var(--owe);
  }
</style>
