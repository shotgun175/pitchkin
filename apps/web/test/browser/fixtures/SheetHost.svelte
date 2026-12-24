<script lang="ts">
  import Button from '../../../src/lib/ui/Button.svelte';
  import Field from '../../../src/lib/ui/Field.svelte';
  import Sheet from '../../../src/lib/ui/Sheet.svelte';

  type Props = {
    onclose: (which: 'outer' | 'inner') => void;
    /** Whether the caller lets the sheet close. */
    allow?: boolean;
    /** Whether the caller of the inner one does. */
    allowInner?: boolean;
    /** Whether the caller takes the closed sheet off the page. */
    drops?: boolean;
    long?: boolean;
    title?: string;
  };
  const {
    onclose,
    allow = true,
    allowInner = true,
    drops = false,
    long = false,
    title = 'Join as Ana?',
  }: Props = $props();
  let open = $state(false);
  let inner = $state(false);
</script>

<p>Before</p>
<Button onclick={() => (open = true)}>Open</Button>
<output>{open} {inner}</output>
{#snippet sheet()}
  <Sheet
    open={drops || open}
    {title}
    onclose={() => {
      onclose('outer');
      if (allow) open = false;
    }}
  >
    <p>Everybody in the group sees it.</p>
    {#if long}
      {#each Array.from({ length: 12 }, (_, index) => index) as line (line)}
        <Field label="Line {line}" value="" />
      {/each}
    {/if}
    <Button kind="danger" onclick={() => (inner = true)}>Remove</Button>
    <Sheet
      open={inner}
      title="Remove Ana?"
      onclose={() => {
        onclose('inner');
        if (allowInner) inner = false;
      }}
    >
      {#snippet actions()}<Button onclick={() => (open = false)}>Yes</Button>{/snippet}
      <p>This cannot be undone.</p>
    </Sheet>
    {#snippet actions()}
      <Button>Join</Button>
      <Button kind="quiet" onclick={() => (open = false)}>Cancel</Button>
    {/snippet}
  </Sheet>
{/snippet}
{#if open || !drops}{@render sheet()}{/if}
{#if long}
  {#each Array.from({ length: 60 }, (_, index) => index) as line (line)}<p>Below {line}</p>{/each}
{/if}
