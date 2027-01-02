<script lang="ts">
  import { afterNavigate, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import { theApp } from '../../lib/app/app.svelte';
  import { goBack } from '../../lib/app/page';
  import { leave } from '../../lib/app/leave.svelte';
  import '../../lib/i18n/rest';
  import SignIn from '../../lib/ui/SignIn.svelte';

  /** Where the person was before. An invite has done its work by the time somebody signs in instead. */
  let from = $state('/');
  afterNavigate((way) => {
    const id = way.from?.route.id ?? null;
    if (id !== null && id !== '/signin' && !id.startsWith('/i/'))
      from = way.from?.url.pathname ?? '/';
  });
  // Each step gets an entry of its own, so that the phone's Back leads out of it and not out of the screen.
  const steps = {
    get at() {
      return page.state.signin ?? null;
    },
    open: (signin: 'forgot' | 'code' | 'unfinished') => pushState('', { signin }),
    back: goBack,
  };
</script>

<SignIn app={theApp()} {leave} {from} {steps} />
