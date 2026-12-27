<!--
  What Pitchkin does with what people type, as it is today. Every sentence is true of the code: whoever changes
  what is stored, or who gets something, changes it here in the same step, and inventory.json.
-->
<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { backFrom } from '../app/frame.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Card from './Card.svelte';
  import Msg from './Msg.svelte';
  import Screen from './Screen.svelte';

  const { app }: { app: Pick<App, 'phase'> } = $props();
</script>

<Screen title={t('privacy.title')} back={backFrom(app.phase)}>
  <Card title={t('privacy.kept_title')}>
    <p><Msg key="privacy.kept" /></p>
    <p><Msg key="privacy.changes" /></p>
    <p><Msg key="privacy.phones" /></p>
    <p><Msg key="privacy.account" /></p>
    <p><Msg key="privacy.where" /></p>
  </Card>
  <Card title={t('privacy.seen_title')}>
    <p><Msg key="privacy.members" /></p>
    <p><Msg key="privacy.link" /></p>
    <p><Msg key="privacy.same" /></p>
    <p><Msg key="privacy.owner" /></p>
  </Card>
  <Card title={t('privacy.copies_title')}>
    <p><Msg key="privacy.copies" /></p>
    <p><Msg key="privacy.copies_made" /></p>
  </Card>
  <Card title={t('privacy.others_title')}>
    <p><Msg key="privacy.address" /></p>
    <p><Msg key="privacy.google" /></p>
    <p><Msg key="privacy.pwned" /></p>
    <p><Msg key="privacy.keeper" /></p>
    <p><Msg key="privacy.push" /></p>
    <p><Msg key="privacy.ads" /></p>
  </Card>
  <Card title={t('privacy.phone_title')}>
    <p><Msg key="privacy.unsent" /></p>
    <p><Msg key="privacy.copy" /></p>
    <p>
      <!-- i18n-lint words: the names of the two keys in localStorage -->
      <Msg
        key="privacy.marks"
        args={{ signout: { raw: 'pending_signout' }, given: { raw: 'gave_up' } }}
      />
    </p>
  </Card>
  <Card title={t('privacy.out_title')}>
    <p><Msg key="privacy.out" /></p>
    <p><Msg key="privacy.out_signup" /></p>
    <p><Msg key="privacy.both" /></p>
    <p><Msg key="signout.passkey" /></p>
    <p><Msg key="ended.history" /></p>
    <p><Msg key="privacy.stays" /></p>
  </Card>
  <p class="later"><Msg key="privacy.later" /></p>
</Screen>

<style>
  .later {
    margin: 0;
    color: var(--text2);
  }
</style>
