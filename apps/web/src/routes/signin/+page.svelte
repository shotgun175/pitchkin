<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import { theApp } from '../../lib/app/app.svelte';
  import { leave } from '../../lib/app/leave.svelte';
  import SignIn from '../../lib/ui/SignIn.svelte';

  /** Where the person was before. An invite has done its work by the time somebody signs in instead. */
  let from = $state('/');
  afterNavigate((way) => {
    const id = way.from?.route.id ?? null;
    if (id !== null && id !== '/signin' && !id.startsWith('/i/'))
      from = way.from?.url.pathname ?? '/';
  });
</script>

<SignIn app={theApp()} {leave} {from} />
