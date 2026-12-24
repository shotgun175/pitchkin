<script lang="ts">
  type Props = {
    /** Decides how the tile looks, such as the id of the group: the same on every phone. */
    seed: string;
    name: string;
  };
  const { seed, name }: Props = $props();

  const signs = new Intl.Segmenter();
  const [first] = $derived([...signs.segment(name.trim().slice(0, 100))]);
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

    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 44px;
    height: 44px;
    overflow: hidden;
    border: 1.5px solid var(--sparkEdge);
    border-radius: var(--radius-control);
    /* A slice of the pie in one of the corners. */
    background: radial-gradient(
        circle at var(--x) var(--y),
        var(--sparkPress) 24px,
        transparent 24.5px
      )
      var(--spark);
    color: var(--onSpark);
    font-family: var(--font-head);
    font-size: 22px;
    font-weight: 700;
    line-height: 1;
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
