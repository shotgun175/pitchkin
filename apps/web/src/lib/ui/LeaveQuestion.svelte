<script lang="ts">
  import type { Leave } from '../app/leave.svelte.ts';
  import { isHeld } from '../app/update.svelte.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = { leave: Leave };
  const { leave }: Props = $props();
  // i18n-lint words: the name of the hold
  const hasCodes = $derived(isHeld('codes'));
</script>

<Sheet open={leave.asks} title={t('app.leave.title')} onclose={() => leave.stay()}>
  <p><Msg key={hasCodes ? 'app.leave.codes' : 'app.leave.body'} /></p>
  {#snippet actions()}
    <Button onclick={() => leave.stay()}><Msg key="app.leave.stay" /></Button>
    <Button kind="danger" onclick={() => leave.agree()}><Msg key="app.leave.go" /></Button>
  {/snippet}
</Sheet>
