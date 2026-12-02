<script lang="ts">
	import { toastStore } from '$lib/stores/toast';
	import CircleCheck from 'lucide-svelte/icons/circle-check';
	import CircleAlert from 'lucide-svelte/icons/circle-alert';
	import Bell from 'lucide-svelte/icons/bell';

	const tone = { ok: 'bg-lime', warn: 'bg-yellow', nudge: 'bg-blue' } as const;
</script>

{#if $toastStore.show}
	<div
		class="fixed left-1/2 bottom-6 z-60 -translate-x-1/2 w-max max-w-[calc(100vw-2rem)] px-5 py-3 border-[3px] border-ink rounded-[1.75rem] shadow-hard-lg font-extrabold text-sm flex items-center gap-2
		{tone[$toastStore.kind]}"
		role="status"
	>
		{#if $toastStore.kind === 'ok'}
			<CircleCheck class="w-4 h-4 shrink-0" />
		{:else if $toastStore.kind === 'nudge'}
			<Bell class="w-4 h-4 shrink-0" />
		{:else}
			<CircleAlert class="w-4 h-4 shrink-0" />
		{/if}
		{$toastStore.msg}
	</div>
{/if}
