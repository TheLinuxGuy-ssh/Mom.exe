<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import ArrowLeft from 'lucide-svelte/icons/arrow-left';
	import ArrowRight from 'lucide-svelte/icons/arrow-right';
	import LoaderCircle from 'lucide-svelte/icons/loader-circle';
	import { getSession, isHosted } from '$lib/auth/session';
	import { DEMO_PERSONAS, startDemo } from '$lib/demo';
	import { toast } from '$lib/stores/toast';

	/** the persona being set up, so its card can show progress while the others sit still */
	let starting = $state<string | null>(null);
	/** why the last attempt failed. Shown on the page too, because the likeliest cause is setup */
	let failure = $state<string | null>(null);

	onMount(() => {
		// Anyone who already has a session, demo or real, has no use for another one: send them back to
		// what they were doing. "Another persona" on the dashboard signs the demo out first.
		if (getSession()) void goto('/dashboard');
	});

	async function pick(key: string): Promise<void> {
		if (starting) return;
		starting = key;
		failure = null;
		try {
			await startDemo(key);
			await goto('/dashboard');
		} catch (err) {
			console.error(err);
			failure = err instanceof Error ? err.message : 'something went wrong';
			toast('could not start the demo. try again, or sign in with your email.', 'warn');
			starting = null;
		}
	}
</script>

<svelte:head>
	<title>Try the demo — Mom.exe</title>
	<meta
		name="description"
		content="Try Mom.exe without an account: pick a made-up week of someone's life and see how the coach plans around it."
	/>
</svelte:head>

<div class="min-h-[80dvh] grid place-items-center px-4 py-10">
	<div class="w-full max-w-3xl space-y-8">
		<div class="text-center">
			<h1
				class="font-display text-4xl sm:text-5xl tracking-tighter uppercase"
				style="text-shadow: 4px 4px 0 var(--color-pink), 8px 8px 0 var(--color-blue)"
			>
				Be someone else
			</h1>
			<p class="text-sm font-semibold text-mute mt-3 sm:text-base max-w-xl mx-auto leading-relaxed">
				{#if isHosted()}
					pick a made-up week and mom reads it, then plans around it. the history is invented, her
					replies are real. no email, nothing tied to you.
				{:else}
					pick a made-up week and mom reads it, then plans around it. everything stays in this browser.
				{/if}
			</p>
		</div>

		<div class="grid gap-4 sm:grid-cols-2">
			{#each DEMO_PERSONAS as p, i (p.key)}
				<button
					type="button"
					class="btn !rounded-2xl p-5 text-left flex flex-col gap-2 {i === 0 ? '!bg-lime' : ''} {DEMO_PERSONAS.length % 2 === 1 && i === DEMO_PERSONAS.length - 1 ? 'sm:col-span-2' : ''}"
					disabled={starting !== null}
					aria-busy={starting === p.key}
					onclick={() => void pick(p.key)}
				>
					<span class="flex items-center justify-between gap-3">
						<span class="font-display text-xl uppercase tracking-tight">{p.title}</span>
						{#if starting === p.key}
							<LoaderCircle class="w-4 h-4 animate-spin shrink-0" />
						{:else}
							<ArrowRight class="w-4 h-4 shrink-0" />
						{/if}
					</span>
					<span class="text-sm font-semibold leading-snug {i === 0 ? 'text-ink/80' : 'text-mute'}">{p.blurb}</span>
					<span class="text-[11px] font-bold text-brown">then try: “{p.tryNote}”</span>
				</button>
			{/each}
		</div>

		{#if failure}
			<p class="text-center text-xs font-bold text-mute leading-relaxed max-w-md mx-auto" role="alert">
				{failure}
			</p>
		{/if}

		<div class="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs font-bold text-mute">
			<a href="/" class="underline flex items-center gap-1.5"><ArrowLeft class="w-3.5 h-3.5" /> back</a>
			<a href="/login" class="underline">rather use your own email?</a>
		</div>

		<p class="text-center text-[11px] font-semibold text-mute leading-relaxed max-w-sm mx-auto">
			Mom.exe is a wellness coach, not medical advice. a demo account is throwaway: it cannot be signed
			back into and is cleared out after a few days.
		</p>
	</div>
</div>
