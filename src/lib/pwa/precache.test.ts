import { describe, expect, it } from 'vitest';
import { APP_SHELL, CACHE_PREFIX, cacheName, handlingFor, precacheList, wantedStatic } from './precache';

const ORIGIN = 'https://momexe.vercel.app';

describe('wantedStatic', () => {
	it('keeps what the UI needs: fonts, animations, icons', () => {
		for (const p of [
			'/fonts/inter-var.woff2',
			'/fonts/caveat-var.woff2',
			'/catsleeping.lottie',
			'/favicon.svg',
			'/icons/icon-192.png',
			'/apple-touch-icon.png',
			'/manifest.webmanifest'
		]) {
			expect(wantedStatic(p), p).toBe(true);
		}
	});

	it('leaves out what is heavy or only for crawlers', () => {
		for (const p of [
			'/fonts/caveat-700.ttf',
			'/fonts/archivo-black.ttf',
			'/showcase.gif',
			'/og-image.png',
			'/og-image.svg',
			'/robots.txt',
			'/sitemap.xml'
		]) {
			expect(wantedStatic(p), p).toBe(false);
		}
	});
});

describe('precacheList', () => {
	it('is the compiled app, the wanted static files and the shell, once each', () => {
		const list = precacheList(
			['/_app/immutable/entry/start.abc.js', '/_app/version.json'],
			['/favicon.svg', '/showcase.gif', '/fonts/x.ttf', '/_app/version.json']
		);
		expect(list).toEqual(['/_app/immutable/entry/start.abc.js', '/_app/version.json', '/favicon.svg', APP_SHELL]);
	});

	it('always has the shell, even for an empty build', () => {
		expect(precacheList([], [])).toEqual([APP_SHELL]);
	});
});

describe('cacheName', () => {
	it('is per build, under the prefix the activate step cleans up by', () => {
		expect(cacheName('1764000000')).toBe(`${CACHE_PREFIX}1764000000`);
		expect(cacheName('a')).not.toBe(cacheName('b'));
	});
});

describe('handlingFor', () => {
	const precached = new Set(['/_app/immutable/chunks/a.js', '/favicon.svg', APP_SHELL]);
	const get = (url: string, mode = 'cors', method = 'GET') => handlingFor({ method, mode, url }, ORIGIN, precached);

	it('serves a page load from the network first', () => {
		expect(get(`${ORIGIN}/dashboard`, 'navigate')).toBe('navigate');
		expect(get(`${ORIGIN}/login?token_hash=abc&type=email`, 'navigate')).toBe('navigate');
	});

	it('serves what was fetched at install from the cache', () => {
		expect(get(`${ORIGIN}/_app/immutable/chunks/a.js`)).toBe('asset');
		expect(get(`${ORIGIN}/favicon.svg`)).toBe('asset');
	});

	it('leaves everything else alone', () => {
		// not fetched at install: an uncached chunk, an API-ish path, a file nobody precached
		expect(get(`${ORIGIN}/_app/immutable/chunks/not-listed.js`)).toBe('pass');
		expect(get(`${ORIGIN}/showcase.gif`)).toBe('pass');
	});

	it('never touches another origin: Supabase and the model go straight through', () => {
		expect(get('https://abc.supabase.co/functions/v1/plan')).toBe('pass');
		expect(get('https://abc.supabase.co/auth/v1/user')).toBe('pass');
		// even a navigation to somewhere else
		expect(get('https://example.com/', 'navigate')).toBe('pass');
	});

	it('never touches a request that is not a plain GET', () => {
		expect(get(`${ORIGIN}/dashboard`, 'navigate', 'POST')).toBe('pass');
		expect(get(`${ORIGIN}/favicon.svg`, 'cors', 'PUT')).toBe('pass');
	});

	it('never intercepts the worker itself, or an update could never arrive', () => {
		expect(get(`${ORIGIN}/service-worker.js`)).toBe('pass');
		expect(get(`${ORIGIN}/service-worker.js`, 'navigate')).toBe('pass');
	});

	it('does not throw on a URL it cannot read', () => {
		expect(get('not a url')).toBe('pass');
	});
});
