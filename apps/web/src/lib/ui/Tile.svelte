<script lang="ts">
  import { withoutTurns } from '../i18n/format.ts';

  type Props = {
    /** Decides how the tile looks, such as the id of the group: the same on every phone. */
    seed: string;
    name: string;
  };
  const { seed, name }: Props = $props();

  const signs = new Intl.Segmenter();
  const [first] = $derived([...signs.segment(withoutTurns(name).trim().slice(0, 100))]);
  const turn = $derived([...seed].reduce((sum, sign) => sum + (sign.codePointAt(0) ?? 0), 0) % 4);
</script>

<!-- The name stands beside it. -->
<span class="tile" data-turn={turn} aria-hidden="true"
  ><bdi data-raw>{first?.segment ?? ''}</bdi></span
>

<style>
  .tile {
    --x: 100%;
    --y: 0%;

    position: relative;
    display: block;
    flex: none;
    box-sizing: border-box;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-control);
    background: var(--spark);
    /* The edge, which the slice covers: a border would shine through it. */
    box-shadow: inset 0 0 0 1.5px var(--sparkEdge);
    color: var(--onSpark);
    font-family: var(--font-head);
    font-size: 22px;
    font-weight: 700;
    line-height: 1;
  }

  /* A slice of the pie in one of the corners. */
  .tile::before {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: radial-gradient(
      circle at var(--x) var(--y),
      color-mix(in srgb, var(--onSpark) 9%, transparent) 25px,
      transparent 25.5px
    );
    content: '';
  }

  bdi {
    position: relative;
    display: grid;
    place-items: center;
    height: 100%;
    overflow: hidden;
    border-radius: inherit;
  }

  [data-turn='1'] {
    --y: 100%;
  }

  [data-turn='2'] {
    --x: 0%;
    --y: 100%;
  }

  [data-turn='3'] {
    --x: 0%;
  }
</style>
