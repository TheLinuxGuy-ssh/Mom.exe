<script lang="ts">
	import StickyNote from './StickyNote.svelte';
	import type { WeeklyNote as Note } from '$lib/engine/weekly';

	/**
	 * The Sunday note: up to two good things from the week, one to a row, on the same yellow note as her
	 * plan. What it may say is decided in `engine/weekly.ts`; this only shows it, and lets it be put away.
	 */
	let { note, ondismiss }: { note: Note; ondismiss: () => void } = $props();
</script>

<section class="space-y-3" aria-label="a note about your week">
	<p class="text-[11px] font-black uppercase tracking-widest text-brown">i looked back over your week</p>
	<StickyNote text={note.text} rotate={-1} class="whitespace-pre-line" />
	<button
		type="button"
		class="cursor-pointer text-[11px] font-black uppercase tracking-widest text-ink/50 underline hover:text-ink"
		onclick={ondismiss}
	>
		put it away
	</button>
</section>
