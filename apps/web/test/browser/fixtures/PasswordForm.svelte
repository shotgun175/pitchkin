<script lang="ts">
  import Field from '../../../src/lib/ui/Field.svelte';

  const labels = { kind: 'password', showLabel: 'Show', hideLabel: 'Hide' } as const;
</script>

<form
  onsubmit={(event) => {
    event.preventDefault();
    event.stopPropagation();
  }}
>
  <Field label="Password" value="a" {...labels} />
  <button type="submit">Send</button>
</form>
<Field label="Another one" value="b" {...labels} />
