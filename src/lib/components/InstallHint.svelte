<script lang="ts">
	import Download from 'lucide-svelte/icons/download';
	import Share from 'lucide-svelte/icons/share';
	import SquarePlus from 'lucide-svelte/icons/square-plus';
	import Smartphone from 'lucide-svelte/icons/smartphone';
	import { installState, promptInstall } from '$lib/pwa/install';
	import { toast } from '$lib/stores/toast';

	/**
	 * How to put Mom.exe on a home screen, said the way this device needs it said. On an iPhone or
	 * iPad that is not a nicety: the browser only lets a web page notify once it is installed.
	 */
	let installing = $state(false);

	async function install(): Promise<void> {
		if (installing) return;
		installing = true;
		try {
			const outcome = await promptInstall();
			if (outcome === 'accepted') toast('installed. you can open it from your home screen.');
		} finally {
			installing = false;
		}
	}
</script>

<div class="rounded-2xl border-2 border-ink bg-cream/70 p-3 text-xs font-semibold leading-relaxed text-ink">
	{#if $installState.mode === 'installed'}
		<p class="flex items-start gap-2">
			<Smartphone class="mt-0.5 h-4 w-4 shrink-0" />
			<span>Installed. She opens from your home screen like any other app, and works with no signal.</span>
		</p>
	{:else if $installState.mode === 'prompt'}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="flex items-start gap-2">
				<Smartphone class="mt-0.5 h-4 w-4 shrink-0" />
				<span>Put her on your home screen. She opens faster, and works with no signal.</span>
			</p>
			<button type="button" class="btn !rounded-xl !bg-lime px-4 py-2 text-xs flex items-center gap-1.5" disabled={installing} onclick={() => void install()}>
				<Download class="h-3.5 w-3.5" /> install
			</button>
		</div>
	{:else if $installState.mode === 'ios'}
		<p class="flex items-start gap-2">
			<Smartphone class="mt-0.5 h-4 w-4 shrink-0" />
			<span>
				On iPhone and iPad she can only send notifications once she is on your home screen. Tap
				<Share class="mx-0.5 inline h-3.5 w-3.5 align-text-bottom" /> <strong>Share</strong>, then
				<SquarePlus class="mx-0.5 inline h-3.5 w-3.5 align-text-bottom" /> <strong>Add to Home Screen</strong>,
				and open her from there.
			</span>
		</p>
	{:else}
		<p class="flex items-start gap-2">
			<Smartphone class="mt-0.5 h-4 w-4 shrink-0" />
			<span>
				You can install her as an app: look for <strong>Install Mom.exe</strong> or
				<strong>Add to Home Screen</strong> in your browser's menu.
			</span>
		</p>
	{/if}
</div>
