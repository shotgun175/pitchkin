<script lang="ts">
  import { writeCopied } from '../app/clipboard.ts';
  import { diagnosticLines, type DiagnosticApp } from '../app/diagnostics.ts';
  import { t } from '../i18n/index.svelte.ts';
  // About loads this file by itself, so it brings its texts.
  import '../i18n/rest.ts';
  import Button from './Button.svelte';
  import Card from './Card.svelte';
  import Live from './Live.svelte';
  import Msg from './Msg.svelte';

  const { app }: { app: DiagnosticApp } = $props();

  let lines = $state.raw<readonly string[]>([]);
  let isCopied = $state<boolean | null>(null);

  // Every round of the sync can change them.
  $effect(() => {
    void [app.last, app.answered, app.identity];
    let isOld = false;
    void diagnosticLines(app).then((next) => {
      if (!isOld) lines = next;
    });
    return () => (isOld = true);
  });

  async function copy(): Promise<void> {
    isCopied = null;
    isCopied = await writeCopied(lines.join('\n'));
  }
</script>

<!-- npm run check:build looks for this class: no build for people may have it. -->
<div class="pk-diagnostics">
  <Card title={t('diagnostics.title')}>
    <ul data-raw>
      {#each lines as line, index (index)}<li>{line}</li>{/each}
    </ul>
    <Button kind="quiet" onclick={() => void copy()}><Msg key="diagnostics.copy" /></Button>
    {#if isCopied !== null}
      <Live role="status">
        <p>
          {#if isCopied}<Msg key="diagnostics.copied" />{:else}<Msg key="diagnostics.failed" />{/if}
        </p>
      </Live>
    {/if}
  </Card>
</div>

<style>
  ul {
    padding: 0;
    font-family: ui-monospace, monospace;
    font-size: var(--size-small);
    list-style: none;
  }

  p {
    margin: 0;
  }
</style>
