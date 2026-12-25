<script lang="ts">
  import { page } from '$app/state';
  import { askForFiles } from '../lib/app/page';
  import { update } from '../lib/app/update.svelte';
  import Failed from '../lib/ui/Failed.svelte';

  async function reload(): Promise<void> {
    await askForFiles();
    update.reload();
  }
</script>

<Failed why={page.error?.why} {reload} />
