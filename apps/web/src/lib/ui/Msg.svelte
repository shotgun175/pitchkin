<script lang="ts">
  import type { Args } from '../i18n/format.ts';
  import { parts, type MessageKey } from '../i18n/index.svelte.ts';

  const { key, args = {} }: { key: MessageKey; args?: Args } = $props();
</script>

<!-- What a person typed keeps its own direction, and is only ever text. -->
{#each parts(key, args) as part, index (index)}{#if part.raw}<bdi data-raw>{part.text}</bdi
    >{:else}{part.text}{/if}{/each}
