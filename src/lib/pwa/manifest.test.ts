import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What a browser checks before it offers "install": a manifest with a name, a start URL inside its
 * scope, standalone display, and real icons at 192 and 512. These read the files as shipped, so a
 * missing icon or a manifest that drifted from the page fails here, not in somebody's browser.
 */

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

type Icon = { src: string; sizes: string; type: string; purpose?: string };
const manifest = JSON.parse(read('static/manifest.webmanifest')) as {
	id: string;
	name: string;
	short_name: string;
	start_url: string;
	scope: string;
	display: string;
	background_color: string;
	theme_color: string;
	icons: Icon[];
};

/** width and height out of a PNG's IHDR chunk */
function pngSize(path: string): { w: number; h: number } {
	const buf = readFileSync(resolve(ROOT, path));
	expect(buf.subarray(1, 4).toString('latin1'), `${path} is a PNG`).toBe('PNG');
	return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

describe('manifest', () => {
	it('has what an installable app needs', () => {
		expect(manifest.name).toBe('Mom.exe');
		expect(manifest.short_name.length).toBeLessThanOrEqual(12);
		expect(manifest.display).toBe('standalone');
		expect(manifest.id).toBe('/');
	});

	it('starts inside its own scope', () => {
		expect(manifest.scope).toBe('/');
		expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
	});

	it('matches the page it belongs to: same theme colour as the <meta>', () => {
		const html = read('src/app.html');
		expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}"`);
		expect(manifest.background_color).toBe(manifest.theme_color);
	});

	it('is linked from the page, with an opaque PNG touch icon for iOS', () => {
		const html = read('src/app.html');
		expect(html).toContain('rel="manifest" href="%sveltekit.assets%/manifest.webmanifest"');
		expect(html).toMatch(/rel="apple-touch-icon"[^>]*href="[^"]+\.png"/);
	});

	it('has a 192 and a 512 icon that exist and are the size they claim', () => {
		for (const want of ['192x192', '512x512']) {
			const icon = manifest.icons.find((i) => i.sizes === want && (i.purpose ?? 'any') === 'any');
			expect(icon, `an "any" icon at ${want}`).toBeDefined();
			expect(icon!.type).toBe('image/png');
			const file = `static${icon!.src}`;
			expect(existsSync(resolve(ROOT, file)), file).toBe(true);
			const [w, h] = want.split('x').map(Number);
			expect(pngSize(file)).toEqual({ w, h });
		}
	});

	it('has a maskable icon, kept apart from the "any" ones', () => {
		const maskable = manifest.icons.filter((i) => i.purpose === 'maskable');
		expect(maskable.length).toBeGreaterThanOrEqual(1);
		for (const icon of maskable) {
			expect(pngSize(`static${icon.src}`)).toEqual({ w: 512, h: 512 });
			// a combined "any maskable" entry is the thing the guidance says not to ship
			expect(icon.purpose).not.toContain('any');
		}
	});

	it('has an apple-touch-icon at the size iOS wants', () => {
		expect(pngSize('static/apple-touch-icon.png')).toEqual({ w: 180, h: 180 });
	});

	it('only points at files that exist', () => {
		for (const icon of manifest.icons) {
			expect(existsSync(resolve(ROOT, `static${icon.src}`)), icon.src).toBe(true);
		}
	});
});

describe('hosting', () => {
	it('never lets the service worker be cached by the HTTP cache', () => {
		const vercel = JSON.parse(read('vercel.json')) as {
			headers: { source: string; headers: { key: string; value: string }[] }[];
		};
		const rule = vercel.headers.find((h) => h.source === '/service-worker.js');
		expect(rule).toBeDefined();
		expect(rule!.headers).toContainEqual({ key: 'Cache-Control', value: 'no-cache' });
	});

	it('registers the worker by hand, so `vite dev` is never served from a cache', () => {
		expect(read('svelte.config.js')).toMatch(/serviceWorker:\s*\{\s*register:\s*false\s*\}/);
	});
});
