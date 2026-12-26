<script lang="ts">
  import { t } from '../i18n/index.svelte.ts';
  import Empty from './Empty.svelte';
  import Screen from './Screen.svelte';
</script>

<Screen title={t('tab.friends')} tabs>
  <Empty icon="friends" title={t('friends.empty')} />
</Screen>
