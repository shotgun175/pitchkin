<script lang="ts">
  import { submits } from '../../../src/lib/app/typing';

  type Props = { save?: () => Promise<unknown>; name?: string };
  const { save = () => Promise.resolve(), name = '' }: Props = $props();

  // A form keeps what it opened with.
  // svelte-ignore state_referenced_locally
  let what = $state(name);
  let isShared = $state(false);
  let kind = $state('food');

  async function send(): Promise<unknown> {
    const answer = await save();
    if (answer === 'empty') what = '';
    return answer;
  }
</script>

<input aria-label="Search" />
<form onsubmit={submits(send)}>
  <input aria-label="What" bind:value={what} />
  <textarea aria-label="Note"></textarea>
  <label><input type="checkbox" bind:checked={isShared} /> Shared</label>
  <select aria-label="Kind" bind:value={kind}>
    <option value="food">Food</option>
    <option value="rent">Rent</option>
  </select>
  <input type="hidden" value={kind} />
  <button>Save</button>
</form>
