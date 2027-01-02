<script lang="ts">
  import { beforeNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { theApp } from '../../../lib/app/app.svelte';
  import { leave } from '../../../lib/app/leave.svelte';
  import { guardCodes } from '../../../lib/app/guard';
  import '../../../lib/i18n/rest';
  import Invite from '../../../lib/ui/Invite.svelte';

  beforeNavigate((way) => guardCodes(way, leave));
  const id = $derived(page.params['id'] ?? '');
</script>

{#key id}
  <!-- ui-lint id: the id of an invite, which only its screen reads -->
  <Invite app={theApp()} {leave} {id} />
{/key}
