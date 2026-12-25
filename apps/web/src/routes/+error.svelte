<script lang="ts">
  import { page } from '$app/state';
  import { update } from '../lib/app/update.svelte';
  import Failed from '../lib/ui/Failed.svelte';
</script>

<Failed why={page.error?.why} reload={() => update.reload()} />
