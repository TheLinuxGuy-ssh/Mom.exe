<script lang="ts">
	import '../app.css';
	import Toast from '$lib/components/Toast.svelte';
	import { onMount } from 'svelte';
	import { touchCatDay } from '$lib/engine/cat-visit';
	import { registerServiceWorker } from '$lib/pwa/register';
	import { watchInstall } from '$lib/pwa/install';
	import { startNudges } from '$lib/nudges/browser';
	import { pushCoversNudges, reconcilePush } from '$lib/pwa/push-browser';

	let { children } = $props();

	/**
	 * The cat counts time spent anywhere in the app, not time on the dashboard, so the day's
	 * first sighting is stamped here rather than in the component that eventually shows it.
	 *
	 * Nudges and the install prompt start here for the same reason: she speaks up wherever in the
	 * app you happen to be, and the browser offers the install once, early, to a page that is
	 * already listening for it.
	 *
	 * Background push is checked here too, and the page keeps quiet for as long as the server says
	 * the nudges for this device, so each one is said once, by one of them.
	 */
	onMount(() => {
		touchCatDay();
		registerServiceWorker();
		const stopInstall = watchInstall();
		const stopNudges = startNudges(pushCoversNudges);
		void reconcilePush();
		return () => {
			stopInstall();
			stopNudges();
		};
	});
</script>

<svg width="0" height="0" style="position: absolute" aria-hidden="true">
	<defs>
		<filter id="filter-rough">
			<feTurbulence type="fractalNoise" baseFrequency="0.08" numOctaves="4" />
			<feDisplacementMap in="SourceGraphic" scale="4" />
		</filter>
		<filter id="gooey">
			<feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
			<feColorMatrix
				in="blur"
				type="matrix"
				values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -9"
				result="goo"
			/>
			<feComposite in="SourceGraphic" in2="goo" operator="atop" result="gooey" />
		</filter>
	</defs>
</svg>

<main>{@render children()}</main>

<div class="noise" aria-hidden="true"></div>
<Toast />
