<!-- What somebody can do today who is harassed in a group. It names no tool that the app does not have. -->
<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { backFrom } from '../app/frame.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Card from './Card.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  const { app }: { app: Pick<App, 'phase'> } = $props();
</script>

<Screen title={t('safety.title')} back={backFrom(app.phase)}>
  <!-- Whoever is in danger must not have to scroll. -->
  <Card title={t('safety.help_title')}><p><Msg key="safety.help" /></p></Card>
  <!-- The pictures come before the way out: whoever has left can take none any more. -->
  <Card title={t('safety.save_title')}><p><Msg key="safety.save" /></p></Card>
  <Card title={t('safety.link_title')}><p><Msg key="safety.link" /></p></Card>
  <Card title={t('safety.leave_title')}>
    <p><Msg key="safety.leave" /></p>
    <p><Msg key="privacy.both" /></p>
    <p><Msg key="signout.passkey" /></p>
  </Card>
</Screen>
