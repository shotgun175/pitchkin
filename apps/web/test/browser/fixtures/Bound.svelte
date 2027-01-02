<script lang="ts">
  import Field from '../../../src/lib/ui/Field.svelte';
  import Toggle from '../../../src/lib/ui/Toggle.svelte';

  let name = $state('A');
  let on = $state(false);
</script>

<Field label="Name" bind:value={name} />
<Toggle label="Notices" hint="On this phone" bind:checked={on} />
<output>{name} {on}</output>
<button onclick={() => (name = '')}>Empty it</button>
