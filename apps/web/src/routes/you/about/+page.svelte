<script lang="ts">
  import { theApp } from '../../../lib/app/app.svelte';
  import '../../../lib/i18n/rest';
  import About from '../../../lib/ui/About.svelte';
</script>

<About app={theApp()} />
