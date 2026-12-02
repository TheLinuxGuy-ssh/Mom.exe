import { describe, expect, it, vi } from 'vitest';
import {
	MAX_PLAINTEXT,
	RECORD_SIZE,
	checkVapid,
	deriveContentKeys,
	encryptPayload,
	fromBase64Url,
	isPushEndpoint,
	isVapidSubject,
	sendWebPush,
	toBase64Url,
	vapidAuthorization,
	type Bytes
} from '../../../supabase/functions/_shared/webpush';
import { b64, ecdhPrivate, newReceiver, newVapid, open, same, utf8 } from './support';

/**
 * The Web Push module, against the standard's own worked example and against an independent reader.
 *
 * Nothing here talks to a push service. What can be checked is that the bytes are the bytes RFC 8291
 * says they are, that something that does not share this code's key derivation can open them, and
 * that every answer a push service can give is read the way it should be.
 */

// ---- RFC 8291, section 5 and appendix A ----------------------------------------------------------
// Copied from the RFC. The line wrapping in the document is removed; the characters are not changed.

const RFC = {
	plaintext: 'When I grow up, I want to be a watermelon',
	authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
	uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
	uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
	asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
	asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
	salt: 'DGv6ra1nlYgDCS1FRnbzlw',
	ecdhSecret: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
	ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
	cek: 'oIhVW04MRdy2XN9CiKLxTg',
	nonce: '4h_95klXJ5E_qnoN',
	// the 86 byte header, and the ciphertext with its tag, as the appendix gives them
	header:
		'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
	ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
	// the whole body, as section 5 prints it
	body:
		'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
};

/** a P-256 private key as a JWK, from the raw scalar and the raw uncompressed public key */
function jwkOf(privateScalar: string, publicRaw: string, usage = 'ECDH'): JsonWebKey & { usage?: string } {
	const pub = b64(publicRaw);
	void usage;
	return { kty: 'EC', crv: 'P-256', x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33, 65)), d: privateScalar, ext: true };
}

describe('base64url', () => {
	it('round trips every length, including the awkward ones', () => {
		for (let n = 0; n <= 70; n++) {
			const bytes = crypto.getRandomValues(new Uint8Array(n));
			expect(same(fromBase64Url(toBase64Url(bytes)), bytes), `length ${n}`).toBe(true);
		}
	});

	it('writes the url safe alphabet with no padding', () => {
		const out = toBase64Url(new Uint8Array([0xfb, 0xff, 0xfe, 0x01]));
		expect(out).toBe('-__-AQ');
		expect(out).not.toMatch(/[+/=]/);
	});

	it('reads padding if it is there, and refuses anything that is not base64url', () => {
		expect(same(fromBase64Url('AQI='), new Uint8Array([1, 2]))).toBe(true);
		for (const bad of ['a+b', 'a/b', 'a b', 'a=b', '!!!!', 'A']) {
			expect(() => fromBase64Url(bad), bad).toThrow();
		}
		expect(() => fromBase64Url(undefined as unknown as string)).toThrow();
	});
});

describe('RFC 8291: the worked example', () => {
	const ephemeral = async () => ({
		salt: b64(RFC.salt),
		asPrivate: await ecdhPrivate(jwkOf(RFC.asPrivate, RFC.asPublic)),
		asPublic: b64(RFC.asPublic)
	});

	it('derives each intermediate value the appendix lists', async () => {
		const e = await ephemeral();
		const keys = await deriveContentKeys({ uaPublic: b64(RFC.uaPublic), authSecret: b64(RFC.authSecret), ...e });
		expect(toBase64Url(keys.ecdhSecret)).toBe(RFC.ecdhSecret);
		expect(toBase64Url(keys.ikm)).toBe(RFC.ikm);
		expect(toBase64Url(keys.cek)).toBe(RFC.cek);
		expect(toBase64Url(keys.nonce)).toBe(RFC.nonce);
	});

	it('produces exactly the body the RFC prints', async () => {
		const body = await encryptPayload(
			{ p256dh: RFC.uaPublic, auth: RFC.authSecret, payload: new TextEncoder().encode(RFC.plaintext) },
			await ephemeral()
		);
		expect(toBase64Url(body)).toBe(RFC.body);
		// 86 byte header + 41 bytes of text + the delimiter + a 16 byte tag. (The RFC's example request
		// prints "Content-Length: 145", which does not match its own body: an erratum in the document.)
		expect(body.length).toBe(144);
	});

	it('is the appendix header followed by the appendix ciphertext', async () => {
		const body = await encryptPayload(
			{ p256dh: RFC.uaPublic, auth: RFC.authSecret, payload: new TextEncoder().encode(RFC.plaintext) },
			await ephemeral()
		);
		expect(same(body.slice(0, 86), b64(RFC.header))).toBe(true);
		expect(same(body.slice(86), b64(RFC.ciphertext))).toBe(true);
	});
});

describe('encryptPayload', () => {
	it('can be opened by a reader that shares none of its code', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		const message = JSON.stringify({ title: 'Mom.exe', body: 'dinner closes at 21:30. go eat, then do the rest of the night.' });
		const body = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: new TextEncoder().encode(message) });
		expect(utf8(await open(body, r))).toBe(message);
	});

	it('handles an empty message and one of exactly the largest size', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		const empty = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: new Uint8Array(0) });
		expect((await open(empty, r)).length).toBe(0);

		const biggest = crypto.getRandomValues(new Uint8Array(MAX_PLAINTEXT)).map((x) => x || 1);
		const body = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: biggest });
		// the whole body is the 4096 a push service will take, and no more
		expect(body.length).toBe(RECORD_SIZE);
		expect(same(await open(body, r), biggest)).toBe(true);
	});

	it('refuses one byte more than fits', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		await expect(encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: new Uint8Array(MAX_PLAINTEXT + 1) })).rejects.toThrow(
			'payload too large'
		);
	});

	it('uses a fresh key and salt every time, so the same message never looks the same twice', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		const input = { p256dh: sub.p256dh, auth: sub.auth, payload: new TextEncoder().encode('same') };
		const [a, b] = [await encryptPayload(input), await encryptPayload(input)];
		expect(same(a.slice(0, 16), b.slice(0, 16))).toBe(false); // salt
		expect(same(a.slice(21, 86), b.slice(21, 86))).toBe(false); // sender key
		expect(same(a, b)).toBe(false);
	});

	it('cannot be opened with somebody else\'s auth secret', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		const body = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: new TextEncoder().encode('private') });
		await expect(open(body, { ...r, auth: crypto.getRandomValues(new Uint8Array(16)) })).rejects.toThrow();
	});

	it('is rejected on any tampering, because the tag covers it', async () => {
		const r = await newReceiver();
		const sub = r.subscription();
		const body = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload: new TextEncoder().encode('hello') });
		const flipped = body.slice();
		flipped[flipped.length - 1]! ^= 1;
		await expect(open(flipped, r)).rejects.toThrow();
	});

	it('refuses a subscription key that is not a key', async () => {
		const r = await newReceiver();
		const good = r.subscription();
		const payload = new TextEncoder().encode('x');
		const compressed = toBase64Url(new Uint8Array([2, ...new Uint8Array(32)]));
		await expect(encryptPayload({ p256dh: compressed, auth: good.auth, payload })).rejects.toThrow('bad p256dh');
		await expect(encryptPayload({ p256dh: toBase64Url(new Uint8Array(65)), auth: good.auth, payload })).rejects.toThrow('bad p256dh');
		await expect(encryptPayload({ p256dh: good.p256dh, auth: toBase64Url(new Uint8Array(15)), payload })).rejects.toThrow('bad auth');
		await expect(encryptPayload({ p256dh: 'not base64url!', auth: good.auth, payload })).rejects.toThrow();
	});
});

// ---- VAPID ------------------------------------------------------------------------------------

const decodeJson = (part: string) => JSON.parse(utf8(fromBase64Url(part)));

describe('vapidAuthorization', () => {
	const NOW = 1_780_000_000; // seconds

	it('is a signed token for the push service it is addressed to', async () => {
		const vapid = await newVapid();
		const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc?x=1', vapid, NOW);
		const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(header);
		expect(m, header).not.toBeNull();
		const [head, claims, sig] = m![1]!.split('.');
		expect(decodeJson(head!)).toEqual({ typ: 'JWT', alg: 'ES256' });
		// the audience is the origin and nothing else: a path or query would not match what the service expects
		expect(decodeJson(claims!)).toEqual({ aud: 'https://fcm.googleapis.com', exp: NOW + 12 * 3600, sub: 'mailto:ops@example.com' });
		expect(m![2]).toBe(vapid.publicKey);
		expect(fromBase64Url(sig!).length).toBe(64); // raw r||s, which is what ES256 means, and not DER
		expect(await vapid.verify(m![1]!)).toBe(true);
	});

	it('names each service as its own audience', async () => {
		const vapid = await newVapid();
		for (const [endpoint, aud] of [
			['https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://updates.push.services.mozilla.com'],
			['https://web.push.apple.com/QAbc', 'https://web.push.apple.com'],
			['https://wns2-par02p.notify.windows.com/w/?token=abc', 'https://wns2-par02p.notify.windows.com']
		] as const) {
			const jwt = /t=([\w.-]+),/.exec(await vapidAuthorization(endpoint, vapid, NOW))![1]!;
			expect(decodeJson(jwt.split('.')[1]!).aud).toBe(aud);
		}
	});

	it('never lives longer than the 24 hours the RFC allows', async () => {
		const vapid = await newVapid();
		const jwt = /t=([\w.-]+),/.exec(await vapidAuthorization('https://fcm.googleapis.com/x', vapid, NOW))![1]!;
		expect(decodeJson(jwt.split('.')[1]!).exp - NOW).toBeLessThanOrEqual(24 * 3600);
	});

	it('does not verify once a claim is changed', async () => {
		const vapid = await newVapid();
		const jwt = /t=([\w.-]+),/.exec(await vapidAuthorization('https://fcm.googleapis.com/x', vapid, NOW))![1]!;
		const [h, , s] = jwt.split('.');
		const forged = toBase64Url(new TextEncoder().encode(JSON.stringify({ aud: 'https://evil.example', exp: NOW + 100, sub: 'mailto:ops@example.com' })));
		expect(await vapid.verify(`${h}.${forged}.${s}`)).toBe(false);
	});
});

describe('checkVapid', () => {
	it('accepts a matching pair', async () => {
		await expect(checkVapid(await newVapid())).resolves.toBeUndefined();
		await expect(checkVapid(await newVapid('https://mom.example/contact'))).resolves.toBeUndefined();
	});

	it('refuses a public key that belongs to a different private key, naming the problem', async () => {
		const a = await newVapid();
		const b = await newVapid();
		await expect(checkVapid({ ...a, publicKey: b.publicKey })).rejects.toThrow('do not belong together');
	});

	it('still catches a mismatched pair on a runtime that does not check when importing', async () => {
		const a = await newVapid();
		const b = await newVapid();
		const real = crypto.subtle.importKey.bind(crypto.subtle) as (...args: unknown[]) => Promise<CryptoKey>;
		// a lenient runtime: asked for a private key, it loads one without noticing it is somebody else's
		const spy = vi.spyOn(crypto.subtle, 'importKey').mockImplementation(((format: string, key: unknown, ...rest: unknown[]) =>
			format === 'jwk' ? real('jwk', b.jwk, ...rest) : real(format, key, ...rest)) as unknown as typeof crypto.subtle.importKey);
		try {
			await expect(checkVapid({ publicKey: a.publicKey, privateKey: a.privateKey, subject: a.subject })).rejects.toThrow('do not belong together');
		} finally {
			spy.mockRestore();
		}
	});

	it('refuses keys of the wrong size, and a subject a push service would not accept', async () => {
		const a = await newVapid();
		await expect(checkVapid({ ...a, privateKey: toBase64Url(new Uint8Array(31)) })).rejects.toThrow('32 bytes');
		await expect(checkVapid({ ...a, publicKey: toBase64Url(new Uint8Array(33)) })).rejects.toThrow('65 byte');
		for (const subject of ['', 'ops@example.com', 'http://example.com', 'mailto:', 'mailto:nobody', 'tel:123']) {
			await expect(checkVapid({ ...a, subject }), subject).rejects.toThrow('subject');
		}
	});
});

describe('isVapidSubject', () => {
	it('wants a mailto: address or an https: URL', () => {
		expect(isVapidSubject('mailto:ops@example.com')).toBe(true);
		expect(isVapidSubject('https://example.com/contact')).toBe(true);
		for (const bad of ['http://example.com', 'ops@example.com', 'mailto:', 'mailto:a b@c.d', undefined, 5, null]) {
			expect(isVapidSubject(bad), String(bad)).toBe(false);
		}
	});
});

// ---- where a push may go ----------------------------------------------------------------------

describe('isPushEndpoint', () => {
	it('accepts the push services browsers really use', () => {
		for (const ok of [
			'https://fcm.googleapis.com/fcm/send/abc:APA91b',
			'https://fcm.googleapis.com/wp/abc',
			'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
			'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
			'https://web.push.apple.com/QAbc123'
		]) {
			expect(isPushEndpoint(ok), ok).toBe(true);
		}
	});

	it('refuses everything else, which is the point: the client chooses this address', () => {
		for (const bad of [
			'http://fcm.googleapis.com/fcm/send/abc', // not https
			'https://example.com/push',
			'https://169.254.169.254/latest/meta-data', // a cloud metadata address
			'https://localhost/x',
			'https://fcm.googleapis.com.evil.example/x', // a lookalike
			'https://evilfcm.googleapis.com/x',
			'https://fcm.googleapis.com@evil.example/x', // the host is what is after the @
			'https://user:pass@fcm.googleapis.com/x',
			'https://fcm.googleapis.com:8443/x',
			'https://push.services.mozilla.com.evil.example/x',
			'https://evil.example/web.push.apple.com',
			'https://api.push.apple.com/3/device/abc', // apple's host, but not for the web
			'https://fcm.googleapis.com./x',
			'file:///etc/passwd',
			'javascript:alert(1)',
			'',
			'not a url',
			`https://fcm.googleapis.com/${'a'.repeat(2100)}`,
			undefined,
			null,
			42
		]) {
			expect(isPushEndpoint(bad), String(bad)).toBe(false);
		}
	});

	it('lets an operator add a host, exactly', () => {
		expect(isPushEndpoint('https://push.example.org/x')).toBe(false);
		expect(isPushEndpoint('https://push.example.org/x', ['push.example.org'])).toBe(true);
		expect(isPushEndpoint('https://other.example.org/x', ['push.example.org'])).toBe(false);
		expect(isPushEndpoint('https://sub.push.example.org/x', ['push.example.org'])).toBe(false);
	});
});

// ---- sending ----------------------------------------------------------------------------------

describe('sendWebPush', () => {
	const NOW_MS = 1_780_000_000_000;
	const OPTIONS = { ttl: 900, urgency: 'high' as const };

	function harness(answer: Response | Error = new Response(null, { status: 201 })) {
		const sent: { url: string; init: RequestInit }[] = [];
		const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
			sent.push({ url: String(url), init: init ?? {} });
			if (answer instanceof Error) throw answer;
			return answer.clone();
		}) as unknown as typeof fetch;
		return { sent, fetchFn, deps: { fetch: fetchFn, now: () => NOW_MS } };
	}

	it('posts the sealed message with the headers a push service reads', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		const sub = r.subscription('https://updates.push.services.mozilla.com/wpush/v2/abc');
		const payload = JSON.stringify({ title: 'Mom.exe', body: 'lunch shuts at 14:30. food first, then whatever is on fire.' });

		const out = await sendWebPush(sub, payload, vapid, OPTIONS, h.deps);
		expect(out).toEqual({ ok: true, status: 201 });

		expect(h.sent).toHaveLength(1);
		const { url, init } = h.sent[0]!;
		expect(url).toBe(sub.endpoint);
		expect(init.method).toBe('POST');
		expect(init.redirect).toBe('error');
		expect(init.signal).toBeInstanceOf(AbortSignal);
		const headers = init.headers as Record<string, string>;
		expect(headers['Content-Encoding']).toBe('aes128gcm');
		expect(headers['Content-Type']).toBe('application/octet-stream');
		expect(headers['TTL']).toBe('900');
		expect(headers['Urgency']).toBe('high');
		expect(headers['Authorization']).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
		// and what was posted is what was meant, once opened by the receiver
		expect(utf8(await open(init.body as Bytes, r))).toBe(payload);
	});

	it('signs for the service it is sending to, not for a fixed one', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		await sendWebPush(r.subscription('https://web.push.apple.com/abc'), 'x', vapid, OPTIONS, h.deps);
		const auth = (h.sent[0]!.init.headers as Record<string, string>)['Authorization']!;
		const claims = decodeJson(/t=[\w-]+\.([\w-]+)\./.exec(auth)![1]!);
		expect(claims.aud).toBe('https://web.push.apple.com');
		expect(claims.exp).toBe(Math.floor(NOW_MS / 1000) + 12 * 3600);
	});

	it('treats any 2xx as delivered', async () => {
		for (const status of [200, 201, 202]) {
			const [r, vapid, h] = [await newReceiver(), await newVapid(), harness(new Response(null, { status }))];
			expect(await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, h.deps)).toEqual({ ok: true, status });
		}
	});

	it('reads 404 and 410 as a subscription that is gone, so it can be deleted', async () => {
		for (const status of [404, 410]) {
			const [r, vapid, h] = [await newReceiver(), await newVapid(), harness(new Response('gone', { status }))];
			expect(await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, h.deps)).toEqual({ ok: false, reason: 'gone', status });
		}
	});

	it('does not read a refusal of the sender as a dead subscription', async () => {
		// a 403 after rotating keys, or from keys pasted wrong, must not delete everyone's subscription
		for (const status of [400, 401, 403, 413]) {
			const [r, vapid, h] = [await newReceiver(), await newVapid(), harness(new Response('nope', { status }))];
			const out = await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, h.deps);
			expect(out).toMatchObject({ ok: false, reason: 'rejected', status, detail: 'nope' });
		}
	});

	it('reads 429 as throttled, with the wait if it gave one', async () => {
		const [r, vapid] = [await newReceiver(), await newVapid()];
		const waits = harness(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
		expect(await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, waits.deps)).toEqual({ ok: false, reason: 'throttled', status: 429, retryAfter: 120 });
		const silent = harness(new Response(null, { status: 429 }));
		expect(await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, silent.deps)).toEqual({ ok: false, reason: 'throttled', status: 429, retryAfter: null });
	});

	it('reads a server error, a dropped connection and a timeout as try again later', async () => {
		const [r, vapid] = [await newReceiver(), await newVapid()];
		for (const answer of [new Response('busy', { status: 503 }), new Response(null, { status: 500 })]) {
			const out = await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, harness(answer).deps);
			expect(out).toMatchObject({ ok: false, reason: 'unavailable' });
		}
		const down = await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, harness(new TypeError('fetch failed')).deps);
		expect(down).toEqual({ ok: false, reason: 'unavailable', status: null, detail: 'fetch failed' });
		const slow = await sendWebPush(r.subscription(), 'x', vapid, OPTIONS, harness(new DOMException('timed out', 'TimeoutError')).deps);
		expect(slow).toMatchObject({ ok: false, reason: 'unavailable', status: null });
	});

	it('never contacts an address that is not a push service', async () => {
		const [r, vapid] = [await newReceiver(), await newVapid()];
		for (const endpoint of ['https://169.254.169.254/latest/meta-data/', 'http://fcm.googleapis.com/x', 'https://evil.example/x']) {
			const h = harness();
			const out = await sendWebPush(r.subscription(endpoint), 'x', vapid, OPTIONS, h.deps);
			expect(out, endpoint).toMatchObject({ ok: false, reason: 'invalid' });
			expect(h.fetchFn).not.toHaveBeenCalled();
		}
	});

	it('lets an operator allow another host', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		const sub = r.subscription('https://push.example.org/abc');
		expect((await sendWebPush(sub, 'x', vapid, OPTIONS, h.deps)).ok).toBe(false);
		expect(await sendWebPush(sub, 'x', vapid, OPTIONS, { ...h.deps, extraHosts: ['push.example.org'] })).toEqual({ ok: true, status: 201 });
	});

	it('calls a subscription with broken keys invalid, without contacting anyone', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		const out = await sendWebPush({ ...r.subscription(), p256dh: 'AAAA' }, 'x', vapid, OPTIONS, h.deps);
		expect(out).toMatchObject({ ok: false, reason: 'invalid', detail: 'bad p256dh' });
		expect(h.fetchFn).not.toHaveBeenCalled();
	});

	it('calls an oversized message the sender\'s problem, and keeps the subscription', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		const out = await sendWebPush(r.subscription(), 'x'.repeat(MAX_PLAINTEXT + 1), vapid, OPTIONS, h.deps);
		expect(out).toMatchObject({ ok: false, reason: 'rejected', status: 413 });
		expect(h.fetchFn).not.toHaveBeenCalled();
	});

	it('sends a TTL as a whole number, and never a negative one', async () => {
		const [r, vapid] = [await newReceiver(), await newVapid()];
		for (const [ttl, expected] of [[900.9, '900'], [-5, '0'], [0, '0']] as const) {
			const h = harness();
			await sendWebPush(r.subscription(), 'x', vapid, { ttl }, h.deps);
			expect((h.sent[0]!.init.headers as Record<string, string>)['TTL']).toBe(expected);
		}
	});

	it('defaults the urgency to normal', async () => {
		const [r, vapid, h] = [await newReceiver(), await newVapid(), harness()];
		await sendWebPush(r.subscription(), 'x', vapid, { ttl: 60 }, h.deps);
		expect((h.sent[0]!.init.headers as Record<string, string>)['Urgency']).toBe('normal');
	});
});

describe('portability', () => {
	it('imports nothing, so it runs unchanged on Deno', async () => {
		const { readFileSync } = await import('node:fs');
		const { resolve } = await import('node:path');
		const source = readFileSync(resolve(import.meta.dirname, '../../../supabase/functions/_shared/webpush.ts'), 'utf8');
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(source).not.toMatch(/\brequire\(/);
		// WebCrypto and the web platform, not node's own modules
		expect(source).not.toMatch(/\bBuffer\b|\bprocess\./);
	});
});
