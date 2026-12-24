<script lang="ts">
  import 'virtual:tokens.css';
  import '../app.css';
  import type { LayoutProps } from './$types';

  const { children }: LayoutProps = $props();
</script>

{@render children()}
