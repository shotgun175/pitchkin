<script lang="ts">
  import { theApp } from '../../lib/app/app.svelte';
  import '../../lib/i18n/rest';
  import ActivityList from '../../lib/ui/ActivityList.svelte';
</script>

<ActivityList app={theApp()} />
