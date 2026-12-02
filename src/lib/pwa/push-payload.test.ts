import { describe, expect, it } from 'vitest';
import {
	FALLBACK_BODY,
	FALLBACK_TAG,
	FALLBACK_TITLE,
	FALLBACK_URL,
	MAX_BODY,
	MAX_TAG,
	MAX_TITLE,
	MAX_URL,
	NOTIFICATION_ICON,
	notificationFrom,
	notificationFromPush,
	safePath,
	safeTarget
} from './push-payload';
import { deScorekeep } from '../llm/dialogue';
import { validateMomProse } from '../llm/guard';

const ORIGIN = 'https://mom.example';

const good = { title: 'Mom.exe', body: 'lunch closes at 14:00. eat a real thing.', url: '/dashboard', tag: '2026-03-10:meal:l' };

describe('what a push shows', () => {
	it('shows a well-formed message as it was sent', () => {
		expect(notificationFrom(good, ORIGIN)).toEqual({
			title: 'Mom.exe',
			options: { body: good.body, tag: good.tag, icon: NOTIFICATION_ICON, data: { url: '/dashboard' } }
		});
	});

	it('always shows something: nothing, damage and strangers all get her plain line', () => {
		const plain = {
			title: FALLBACK_TITLE,
			options: { body: FALLBACK_BODY, tag: FALLBACK_TAG, icon: NOTIFICATION_ICON, data: { url: FALLBACK_URL } }
		};
		for (const raw of [null, undefined, 'a string', 42, true, [], [good], {}, { title: 'x' }, { body: '' }, { body: '   ' }, { body: 7 }]) {
			expect(notificationFrom(raw, ORIGIN), JSON.stringify(raw)).toEqual(plain);
		}
	});

	it('takes each field on its own merits', () => {
		// a bad title keeps the body, a bad tag keeps both, a bad address keeps all three
		expect(notificationFrom({ ...good, title: 5 }, ORIGIN).title).toBe(FALLBACK_TITLE);
		expect(notificationFrom({ ...good, title: 5 }, ORIGIN).options.body).toBe(good.body);
		expect(notificationFrom({ ...good, tag: {} }, ORIGIN).options.tag).toBe(FALLBACK_TAG);
		expect(notificationFrom({ ...good, tag: {} }, ORIGIN).options.body).toBe(good.body);
		const badUrl = notificationFrom({ ...good, url: 'https://evil.example/' }, ORIGIN);
		expect(badUrl.options.data.url).toBe(FALLBACK_URL);
		expect(badUrl.options.body).toBe(good.body);
		expect(badUrl.options.tag).toBe(good.tag);
	});

	it('does not trust a title when there is no body to go with it', () => {
		const shown = notificationFrom({ title: 'URGENT: act now', url: '/settings', tag: 'x' }, ORIGIN);
		expect(shown.title).toBe(FALLBACK_TITLE);
		expect(shown.options.body).toBe(FALLBACK_BODY);
		expect(shown.options.data.url).toBe(FALLBACK_URL);
		expect(shown.options.tag).toBe(FALLBACK_TAG);
	});

	it('holds every field to its length, at the edge and past it', () => {
		const at = (n: number) => 'a'.repeat(n);
		expect(notificationFrom({ ...good, title: at(MAX_TITLE) }, ORIGIN).title).toBe(at(MAX_TITLE));
		expect(notificationFrom({ ...good, title: at(MAX_TITLE + 1) }, ORIGIN).title).toBe(FALLBACK_TITLE);
		expect(notificationFrom({ ...good, body: at(MAX_BODY) }, ORIGIN).options.body).toBe(at(MAX_BODY));
		expect(notificationFrom({ ...good, body: at(MAX_BODY + 1) }, ORIGIN).options.body).toBe(FALLBACK_BODY);
		expect(notificationFrom({ ...good, tag: at(MAX_TAG) }, ORIGIN).options.tag).toBe(at(MAX_TAG));
		expect(notificationFrom({ ...good, tag: at(MAX_TAG + 1) }, ORIGIN).options.tag).toBe(FALLBACK_TAG);
		expect(notificationFrom({ ...good, url: '/' + at(MAX_URL - 1) }, ORIGIN).options.data.url).toBe('/' + at(MAX_URL - 1));
		expect(notificationFrom({ ...good, url: '/' + at(MAX_URL) }, ORIGIN).options.data.url).toBe(FALLBACK_URL);
	});

	it('trims what it keeps, and refuses control characters anywhere', () => {
		expect(notificationFrom({ ...good, body: '  hello  ' }, ORIGIN).options.body).toBe('hello');
		for (const bad of ['a\u0000b', 'a\nb', 'a\u0007b', 'a\u007fb', 'a\tb']) {
			expect(notificationFrom({ ...good, body: bad }, ORIGIN).options.body, JSON.stringify(bad)).toBe(FALLBACK_BODY);
			expect(notificationFrom({ ...good, title: bad }, ORIGIN).title, JSON.stringify(bad)).toBe(FALLBACK_TITLE);
			expect(notificationFrom({ ...good, tag: bad }, ORIGIN).options.tag, JSON.stringify(bad)).toBe(FALLBACK_TAG);
			expect(notificationFrom({ ...good, url: `/dashboard${bad}` }, ORIGIN).options.data.url, JSON.stringify(bad)).toBe(FALLBACK_URL);
		}
	});

	it('never lets extra fields through, whatever they are called', () => {
		const shown = notificationFrom({ ...good, actions: [{ action: 'x', title: 'y' }], requireInteraction: true, silent: true, vibrate: [1], icon: 'https://evil.example/i.png', image: 'https://evil.example/big.png' }, ORIGIN);
		expect(Object.keys(shown.options).sort()).toEqual(['body', 'data', 'icon', 'tag']);
		expect(shown.options.icon).toBe(NOTIFICATION_ICON);
		expect(Object.keys(shown.options.data)).toEqual(['url']);
	});

	it('is the same for a hostile object as for a plain one', () => {
		// a payload cannot make the module read through the prototype chain
		const sneaky = JSON.parse('{"__proto__":{"body":"hello"},"constructor":{"prototype":{"body":"hello"}}}');
		expect(notificationFrom(sneaky, ORIGIN).options.body).toBe(FALLBACK_BODY);
	});
});

describe('where a tap goes', () => {
	it('keeps a page of this app, with its query and hash', () => {
		expect(safePath('/dashboard', ORIGIN)).toBe('/dashboard');
		expect(safePath('/settings', ORIGIN)).toBe('/settings');
		expect(safePath('/dashboard?home=1', ORIGIN)).toBe('/dashboard?home=1');
		expect(safePath('/dashboard?home=1#cat', ORIGIN)).toBe('/dashboard?home=1#cat');
		expect(safePath('/', ORIGIN)).toBe('/');
	});

	it('reads our own address as a path', () => {
		expect(safePath(`${ORIGIN}/settings`, ORIGIN)).toBe('/settings');
	});

	it('goes to the dashboard for every way of pointing somewhere else', () => {
		const elsewhere = [
			'https://evil.example/',
			'http://mom.example/dashboard', // same host, wrong scheme: a different origin
			'https://mom.example.evil.example/',
			'//evil.example/dashboard',
			'///evil.example/dashboard',
			'/\\evil.example',
			'\\\\evil.example',
			'\\/evil.example',
			'javascript:alert(1)',
			'JaVaScRiPt:alert(1)',
			'data:text/html,<script>alert(1)</script>',
			'blob:https://mom.example/abc',
			'file:///etc/passwd',
			'mailto:a@b.c',
			'tel:123',
			' //evil.example',
			'https://mom.example:8443/dashboard',
			// the odd one: a blob address takes the origin of the address inside it, so it claims to be ours
			'blob:https://mom.example/abc'
		];
		for (const url of elsewhere) expect(safePath(url, ORIGIN), url).toBe(FALLBACK_URL);
	});

	it('reads an address with a name in front of the host for what it is: our own host', () => {
		// the "evil.example" here is a username, and the host after the @ is ours. Only the path survives
		expect(safePath('https://evil.example@mom.example/settings', ORIGIN)).toBe('/settings');
		// and the other way round, where the host really is somebody else's, it is refused
		expect(safePath('https://mom.example@evil.example/settings', ORIGIN)).toBe(FALLBACK_URL);
	});

	it('does not return an absolute address in place of a path', () => {
		// whatever it returns must be something `new URL(x, origin)` keeps on our origin
		for (const url of ['/a', '/a?b=1', '/a#c', 'b', './b', '../b', `${ORIGIN}/a?b=1#c`]) {
			const path = safePath(url, ORIGIN);
			expect(path, url).toMatch(/^\/(?![/\\])/);
			expect(new URL(path, ORIGIN).origin, url).toBe(ORIGIN);
		}
	});

	it('falls back for anything that is not an address at all', () => {
		for (const url of [undefined, null, 5, {}, [], true, '', '   ', '/dash\u0000board']) {
			expect(safePath(url, ORIGIN), String(url)).toBe(FALLBACK_URL);
		}
	});

	it('still works when the origin has a port, and refuses another one', () => {
		expect(safePath('/settings', 'http://localhost:5173')).toBe('/settings');
		expect(safePath('http://localhost:5173/settings', 'http://localhost:5173')).toBe('/settings');
		expect(safePath('http://localhost:4000/settings', 'http://localhost:5173')).toBe(FALLBACK_URL);
	});

	it('does not throw for an origin it cannot parse, or an address that will not parse', () => {
		expect(() => safePath('/dashboard', 'not an origin')).not.toThrow();
		expect(safePath('/dashboard', 'not an origin')).toBe(FALLBACK_URL);
		expect(() => safePath('http://[', ORIGIN)).not.toThrow();
		expect(safePath('http://[', ORIGIN)).toBe(FALLBACK_URL);
	});

	it('gives an absolute address on our origin, for every shape of data a notification can hold', () => {
		expect(safeTarget({ url: '/settings' }, ORIGIN)).toBe(`${ORIGIN}/settings`);
		expect(safeTarget({ url: 'https://evil.example/x' }, ORIGIN)).toBe(`${ORIGIN}${FALLBACK_URL}`);
		for (const data of [null, undefined, 'x', 3, [], {}, { url: 7 }, { url: null }]) {
			expect(safeTarget(data, ORIGIN), JSON.stringify(data)).toBe(`${ORIGIN}${FALLBACK_URL}`);
		}
		expect(() => safeTarget({ url: 'http://[' }, ORIGIN)).not.toThrow();
	});
});

describe('the push event itself', () => {
	const data = (json: () => unknown) => ({ json });

	it('reads json out of the event', () => {
		expect(notificationFromPush(data(() => good), ORIGIN).options.body).toBe(good.body);
	});

	it('shows her plain line when there is no data, or the data is not json', () => {
		for (const d of [null, undefined, data(() => { throw new SyntaxError('Unexpected token'); }), data(() => null)]) {
			const shown = notificationFromPush(d, ORIGIN);
			expect(shown.options.body).toBe(FALLBACK_BODY);
			expect(shown.title).toBe(FALLBACK_TITLE);
		}
	});

	it('does not depend on this being a real event', () => {
		let calls = 0;
		const once = data(() => (calls++, good));
		notificationFromPush(once, ORIGIN);
		expect(calls).toBe(1);
	});
});

describe('her plain line', () => {
	it('is in her register, like every other line she has', () => {
		expect(FALLBACK_BODY).toBe(FALLBACK_BODY.toLowerCase());
		expect(FALLBACK_BODY.length).toBeGreaterThan(20);
		expect(FALLBACK_BODY.length).toBeLessThanOrEqual(90);
		expect(deScorekeep(FALLBACK_BODY)).toBe(FALLBACK_BODY);
		expect(validateMomProse(FALLBACK_BODY).ok).toBe(true);
		expect(FALLBACK_BODY).not.toMatch(/streak|missed|miss\b|failed|behind|overdue|late\b|again|still|haven'?t|didn'?t|forgot|should have|only|\bscore|\d/i);
	});

	it('fits inside its own limits', () => {
		expect(FALLBACK_BODY.length).toBeLessThanOrEqual(MAX_BODY);
		expect(FALLBACK_TITLE.length).toBeLessThanOrEqual(MAX_TITLE);
		expect(FALLBACK_TAG.length).toBeLessThanOrEqual(MAX_TAG);
		expect(FALLBACK_URL.length).toBeLessThanOrEqual(MAX_URL);
	});
});
