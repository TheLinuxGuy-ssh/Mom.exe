/**
 * Registers the service worker, in a production build only.
 *
 * SvelteKit can register it itself, and that is switched off in `svelte.config.js` on purpose: in
 * `vite dev` a worker caching the app is a way to spend an afternoon wondering why an edit did not
 * show up. Here it is explicit, after the page has loaded so it never competes with the first
 * paint, and absent in development.
 */
export function registerServiceWorker(): void {
	if (!import.meta.env.PROD) return;
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

	const register = () => {
		navigator.serviceWorker.register('/service-worker.js').catch((e) => {
			// not fatal: the app is simply not installable or able to notify in the background
			console.warn('[mom-exe] service worker not registered:', e instanceof Error ? e.message : e);
		});
	};

	if (document.readyState === 'complete') register();
	else window.addEventListener('load', register, { once: true });
}
