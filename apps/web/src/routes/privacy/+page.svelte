<script lang="ts">
  import { theApp } from '../../lib/app/app.svelte';
  import '../../lib/i18n/rest';
  import Privacy from '../../lib/ui/Privacy.svelte';
</script>

<Privacy app={theApp()} />
