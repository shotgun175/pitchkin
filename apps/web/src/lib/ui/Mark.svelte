<script lang="ts">
  import source from '../../../../../assets/icon/pitchkin-mark.svg?raw';

  const { size }: { size: number } = $props();
  /** The shapes of the one file, in its order: the P, its edge, then the slices with a light and a dark edge. */
  const [p, edge, slices, light, dark] = [...source.matchAll(/ d="([^"]+)"/g)].map(([, d]) => d);
</script>

<!-- The file has room around the mark; this shows the mark alone, as high as it is asked to be. -->
<svg viewBox="264 242 522 522" width={size} height={size} role="img" aria-label="Pitchkin">
  <path class="p" d={p} />
  <path class="edge" d={edge} />
  <path class="slices" d={slices} />
  <path class="light" d={light} />
  <path class="dark" d={dark} />
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }

  .p {
    fill: var(--mark);
  }

  .edge {
    fill: var(--markEdge);
  }

  .slices {
    fill: var(--slice);
  }

  .light {
    fill: var(--sliceLight);
  }

  .dark {
    fill: var(--sliceDark);
  }
</style>
