<script lang="ts">
  import { FILLED, ICONS, type IconName } from './icons.ts';

  const { name, filled = false }: { name: IconName; filled?: boolean } = $props();
  const shape = $derived(filled ? FILLED[name] : undefined);
</script>

<!-- An icon never stands alone: words beside it, or the label of its button, say the same. -->
<svg viewBox="0 0 24 24" aria-hidden="true">
  <path class:filled={shape !== undefined} d={shape ?? ICONS[name]} />
</svg>

<style>
  svg {
    display: block;
    flex: none;
    /* 24 px beside text of the usual size, and larger with larger text, up to what a button holds. */
    width: clamp(24px, 1.4em, 36px);
    height: clamp(24px, 1.4em, 36px);
  }

  path {
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .filled {
    fill: currentcolor;
    fill-rule: evenodd;
    stroke: none;
  }
</style>
