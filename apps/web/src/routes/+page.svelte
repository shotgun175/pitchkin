<script lang="ts">
  import { theApp } from '../lib/app/app.svelte';
  import { leave } from '../lib/app/leave.svelte';
  import GroupList from '../lib/ui/GroupList.svelte';
</script>

<GroupList app={theApp()} {leave} />
