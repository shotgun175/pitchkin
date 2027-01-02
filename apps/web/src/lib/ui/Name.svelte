<script lang="ts">
  import { withoutTurns } from '../i18n/format.ts';

  type Props = {
    name: string;
    /** Something about the person or the group, below the name. */
    note?: string | undefined;
    lines?: 1 | 2;
  };
  const { name, note, lines = 2 }: Props = $props();
</script>

<!-- Two people may differ only at the end of a long name, so it gets two lines unless there is no room. -->
<span class="name" class:one={lines === 1}><bdi data-raw>{withoutTurns(name)}</bdi></span>
{#if note !== undefined}<small>{note}</small>{/if}

<style>
  .name {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .one {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }

  /*
   * In a row with large text two lines hold too little of a name. Text of the usual size, 17 px, is never
   * both: 9em are 153 px then, and a place of fewer px is narrow for another reason.
   */
  @container (max-width: 9em) and (min-width: 154px) {
    .name {
      -webkit-line-clamp: 4;
      line-clamp: 4;
    }
  }

  small {
    /* Above the lines of a long name that are cut off, which axe takes for something that covers the note. */
    position: relative;
    display: block;
    color: var(--text2);
    font-weight: 400;
  }
</style>
