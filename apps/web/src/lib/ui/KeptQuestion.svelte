<script lang="ts">
  import type { Leave } from '../app/leave.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Msg from './Msg.svelte';
  import PasteLink from './PasteLink.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    /** How many changes a guest left on this phone; null while there is nothing to ask. */
    count: number | null;
    /** What becomes of them, in words. */
    body: string;
    /** The words of the button that gives them up. */
    agree: string;
    leave: Pick<Leave, 'open'>;
    onagree: () => void;
    onclose: () => void;
  };
  const { count, body, agree, leave, onagree, onclose }: Props = $props();
</script>

<!--
  Whoever comes in now may be somebody else than the guest. So this says how many changes there are and from
  when, and nothing of what is in them.
-->
<Sheet open={count !== null} title={t('kept.title', { n: count ?? 0 })} {onclose}>
  <p>{body}</p>
  {#snippet actions()}
    <PasteLink {leave} kind="main"><Msg key="kept.link" /></PasteLink>
    <Button kind="danger" onclick={onagree}>{agree}</Button>
  {/snippet}
</Sheet>
