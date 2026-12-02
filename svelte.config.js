import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter({
			fallback: 'index.html'
		}),
		// The worker is still built from src/service-worker.ts. It is registered by hand, in
		// production only (src/lib/pwa/register.ts), so `vite dev` is never served from a cache.
		serviceWorker: { register: false }
	}
};

export default config;
