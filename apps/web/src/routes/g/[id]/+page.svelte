<script lang="ts">
  import { page } from '$app/state';
  import { theApp } from '../../../lib/app/app.svelte';
  import { leave } from '../../../lib/app/leave.svelte';
  import '../../../lib/i18n/rest';
  import OpenedGroup from '../../../lib/ui/OpenedGroup.svelte';

  const g = $derived(page.params['id'] ?? '');
</script>

<!-- What was typed or asked in one group never shows in another. -->
{#key g}<OpenedGroup app={theApp()} {leave} {g} />{/key}
