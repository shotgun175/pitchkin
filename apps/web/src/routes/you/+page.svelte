<script lang="ts">
  import { theApp } from '../../lib/app/app.svelte';
  import '../../lib/i18n/rest';
  import You from '../../lib/ui/You.svelte';
</script>

<You app={theApp()} />
