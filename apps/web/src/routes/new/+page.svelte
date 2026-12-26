<script lang="ts">
  import { theApp } from '../../lib/app/app.svelte';
  import { leave } from '../../lib/app/leave.svelte';
  import '../../lib/i18n/rest';
  import NewGroup from '../../lib/ui/NewGroup.svelte';
</script>

<NewGroup app={theApp()} {leave} />
