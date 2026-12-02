/**
 * The service worker's decisions, kept apart from the worker so they can be tested without one.
 *
 * What the worker is for, in order of how much it matters:
 *
 *   1. Being installable. Browsers only offer "install" to a site with a manifest and a worker that
 *      handles fetches.
 *   2. Showing notifications. `registration.showNotification` and, later, push both need one.
 *   3. Opening with no signal. The shell and the compiled app are cached, so a student in a lift
 *      still gets the app. In local mode it then works fully; hosted, the pages load and the data
 *      calls fail the way they would have anyway.
 *
 * And what it must never do is be the reason somebody sees an old app. So it is deliberately
 * conservative: pages are fetched from the network first and the cached shell is only the fallback,
 * only files fetched at install are served from cache first (and a new deploy replaces that whole
 * cache, so none of it can outlive the build it came from), and everything cross-origin (Supabase,
 * the model) and everything that is not a plain GET goes straight past it.
 */

export const CACHE_PREFIX = 'momexe-';

/**
 * The SPA shell: the page every route is client-rendered from. It is `/` rather than `/index.html`
 * because `/` is what every host serves it at. SvelteKit's own preview server answers 404 for
 * `/index.html`, and a precache that cannot fetch one of its files fails the worker's install, which
 * leaves the app with no worker at all and nothing on the screen to say so.
 */
export const APP_SHELL = '/';

export function cacheName(version: string): string {
	return `${CACHE_PREFIX}${version}`;
}

/**
 * Files from `static/` that the app does not need in order to run, or that are too heavy to fetch
 * up front for something most visitors will never open: the TTF originals the WOFF2 fonts were made
 * from, the 3 MB README animation, and the files that only crawlers read.
 */
const NOT_PRECACHED: RegExp[] = [/\.ttf$/i, /\.gif$/i, /^\/og-image\./, /^\/robots\.txt$/, /^\/sitemap\.xml$/];

export function wantedStatic(path: string): boolean {
	return !NOT_PRECACHED.some((re) => re.test(path));
}

/** Everything fetched at install: the compiled app, the static files the UI uses, and the shell. */
export function precacheList(build: readonly string[], files: readonly string[]): string[] {
	return [...new Set([...build, ...files.filter(wantedStatic), APP_SHELL])];
}

export type Handling =
	/** a page load: network first, the cached shell if there is no network */
	| 'navigate'
	/** a file that was precached at install: cache first */
	| 'asset'
	/** not ours to touch */
	| 'pass';

export function handlingFor(
	req: { method: string; mode: string; url: string },
	origin: string,
	precached: ReadonlySet<string>
): Handling {
	if (req.method !== 'GET') return 'pass';
	let url: URL;
	try {
		url = new URL(req.url);
	} catch {
		return 'pass';
	}
	// Supabase, the model, anything on another origin: the worker has no business in the way
	if (url.origin !== origin) return 'pass';
	// the worker must always come from the network, or an update could never arrive
	if (url.pathname === '/service-worker.js') return 'pass';
	if (req.mode === 'navigate') return 'navigate';
	return precached.has(url.pathname) ? 'asset' : 'pass';
}
