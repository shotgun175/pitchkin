<script lang="ts">
  import { submits } from '../../../src/lib/app/typing.ts';
  import Field from '../../../src/lib/ui/Field.svelte';

  const { save }: { save: () => Promise<unknown> } = $props();
</script>

<form onsubmit={submits(save)}>
  <Field label="Name" value="Ana" />
  <Field label="Password" kind="password" value="filled" showLabel="Show" hideLabel="Hide" />
  <Field label="Code" kind="code" value="" />
  <button type="submit">Send</button>
</form>
