<script lang="ts">
  import { page } from '$app/state';
  import { theApp } from '../../../../lib/app/app.svelte';
  import { leave } from '../../../../lib/app/leave.svelte';
  import '../../../../lib/i18n/rest';
  import ShareGroup from '../../../../lib/ui/ShareGroup.svelte';

  const g = $derived(page.params['id'] ?? '');
</script>

{#key g}<ShareGroup app={theApp()} {leave} {g} />{/key}
