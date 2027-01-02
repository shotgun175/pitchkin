<script lang="ts">
  import Toggle from '../../../src/lib/ui/Toggle.svelte';

  /** What the phone answers when it is asked, now or a moment later. */
  const { answer }: { answer: (wanted: boolean) => boolean | Promise<boolean> } = $props();
  let on = $state(false);

  async function ask(wanted: boolean): Promise<void> {
    const got = answer(wanted);
    if (typeof got === 'boolean') on = got;
    else {
      on = wanted;
      on = await got;
    }
  }
</script>

<Toggle label="Notices" bind:checked={() => on, (wanted) => void ask(wanted)} />
<output>{on}</output>
