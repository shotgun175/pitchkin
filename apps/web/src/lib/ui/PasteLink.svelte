<script lang="ts">
  import type { Snippet } from 'svelte';
  import { readCopied } from '../app/clipboard.ts';
  import type { Leave } from '../app/leave.svelte.ts';
  import { parseLink } from '../app/links.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Button from './Button.svelte';
  import Field from './Field.svelte';
  import Msg from './Msg.svelte';
  import Sheet from './Sheet.svelte';

  type Props = {
    leave: Pick<Leave, 'open'>;
    kind?: 'main' | 'quiet';
    /** Where our links lead. */
    origins?: readonly string[];
    /** The words of the button. */
    children: Snippet;
  };
  const { leave, kind = 'quiet', origins = [__PK_CONFIG__.origin], children }: Props = $props();

  let isOpen = $state(false);
  let isAsking = $state(false);
  let text = $state('');
  let isWrong = $state(false);

  /** Opens the link in a text; false when there is none. */
  function openLink(source: string): boolean {
    const link = parseLink(source, origins);
    if (link === null) return false;
    isOpen = false;
    leave.open(link);
    return true;
  }

  /** Takes what was copied, or asks for it. Only a link of ours is used, and nothing else is ever shown. */
  async function paste(): Promise<void> {
    isAsking = true;
    const copied = await readCopied();
    isAsking = false;
    if (openLink(copied)) return;
    text = '';
    isWrong = copied.trim() !== '';
    isOpen = true;
  }

  function send(event: SubmitEvent): void {
    event.preventDefault();
    isWrong = !openLink(text);
  }
</script>

<Button {kind} busy={isAsking} onclick={() => void paste()}>{@render children()}</Button>

<Sheet open={isOpen} title={t('paste.title')} onclose={() => (isOpen = false)}>
  <form onsubmit={send}>
    <Field
      kind="link"
      label={t('paste.label')}
      hint={t('paste.hint')}
      error={isWrong ? t('paste.wrong') : undefined}
      bind:value={text}
    />
    <Button type="submit"><Msg key="paste.go" /></Button>
  </form>
</Sheet>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
</style>
