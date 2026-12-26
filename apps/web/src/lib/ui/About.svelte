<script lang="ts">
  import type { App } from '../app/app.svelte.ts';
  import { backFrom } from '../app/frame.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Card from './Card.svelte';
  import Mark from './Mark.svelte';
  import Msg from './Msg.svelte';
  import Row from './Row.svelte';
  import Screen from './Screen.svelte';

  type Props = {
    app: Pick<App, 'phase' | 'identity' | 'answered' | 'last' | 'pushState'>;
    version?: string;
    build?: string;
  };
  const { app, version = __PK_CONFIG__.version, build = __PK_CONFIG__.build }: Props = $props();

  /** A build for people does not have it: the constant takes this out of the code, and the file with it. */
  const diagnostics = __PK_DIAG__ ? import('./Diagnostics.svelte') : null;
</script>

<Screen title={t('about.title')} back={backFrom(app.phase)}>
  <div class="app">
    <Mark size={72} />
    <p><Msg key="about.version" args={{ version: { raw: version }, build: { raw: build } }} /></p>
  </div>
  <Card title={t('about.open')} rows>
    <ul>
      <li>
        <!-- i18n-lint words: an address -->
        <Row href="https://github.com/shotgun175/pitchkin" isOutside><Msg key="about.source" /></Row
        >
      </li>
      <li><Row href="/licenses.txt" isOutside><Msg key="about.licenses" /></Row></li>
    </ul>
  </Card>
  <p class="brand"><Msg key="about.brand" /></p>
  {#if diagnostics !== null}
    {#await diagnostics then { default: Diagnostics }}<Diagnostics {app} />{/await}
  {/if}
</Screen>

<style>
  .app {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    padding-block: var(--space-4);
    text-align: center;
  }

  p {
    margin: 0;
  }

  .app p,
  .brand {
    color: var(--text2);
  }
</style>
