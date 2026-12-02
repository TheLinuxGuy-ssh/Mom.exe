/**
 * Web Push, from the edge: what a push service needs to accept a message, written against WebCrypto
 * alone so the same file runs on Deno (the `nudge` function) and on Node (its tests).
 *
 * Two jobs, both small once the standards are laid side by side:
 *
 *   encryption   RFC 8291 says how a message is sealed so only the browser it is for can read it, and
 *                RFC 8188 (the `aes128gcm` content coding) says how the bytes are laid out. The push
 *                service in the middle (Google, Mozilla, Apple, Microsoft) sees ciphertext only.
 *   VAPID        RFC 8292: a signed token that says which server is sending, so the push service can
 *                tell who to blame, and so a subscription can be tied to the one server it was made for.
 *
 * It is a library dependency's worth of code written out because the alternative was importing an
 * npm package into a Deno function that cannot be run here. The encryption is tested against the
 * worked example in RFC 8291 section 5 and Appendix A, byte for byte, and by decrypting what it
 * produces with an independent reader of the format. Imports nothing, on purpose.
 */

const text = new TextEncoder();

// ---- bytes ------------------------------------------------------------------------------------

/**
 * A byte array that owns an ordinary ArrayBuffer, which is what `new Uint8Array(n)` makes and what
 * WebCrypto and `fetch` ask to be handed. A bare `Uint8Array` also admits one over shared memory, and
 * the type checker will not pass that on to them.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

export function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Strict: base64url only, with or without padding. Throws on anything else rather than guessing. */
export function fromBase64Url(value: string): Bytes {
	if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(value)) throw new Error('not base64url');
	const base64 = value.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

function concat(...parts: Uint8Array[]): Bytes {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** HKDF-SHA-256, Extract and Expand together, which is what WebCrypto's HKDF does with a salt. */
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
	const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
	return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// ---- encryption (RFC 8291, with the layout of RFC 8188) ---------------------------------------

/** One record holds the whole message. Push services accept at most 4096 bytes of body. */
export const RECORD_SIZE = 4096;

/** salt (16) + record size (4) + key id length (1) + the sender's public key (65) */
const HEADER_SIZE = 86;

/** What fits: the body, less the header, the 16 byte tag and the one byte padding delimiter. */
export const MAX_PLAINTEXT = RECORD_SIZE - HEADER_SIZE - 16 - 1;

export interface ContentKeys {
	ecdhSecret: Bytes;
	ikm: Bytes;
	cek: Bytes;
	nonce: Bytes;
}

/**
 * The keys one message is sealed with, from the receiver's public key and auth secret (both from the
 * subscription), the sender's one-time key pair, and a fresh salt. Exported so the RFC's own
 * intermediate values can be checked one at a time.
 */
export async function deriveContentKeys(args: {
	uaPublic: Bytes;
	authSecret: Bytes;
	asPrivate: CryptoKey;
	asPublic: Bytes;
	salt: Bytes;
}): Promise<ContentKeys> {
	const uaKey = await crypto.subtle.importKey('raw', args.uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
	const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, args.asPrivate, 256));

	// the auth secret and both public keys are mixed in, so a message sealed for one subscription is
	// not readable with the keys of another, even by whoever holds the push service's logs
	const keyInfo = concat(text.encode('WebPush: info\0'), args.uaPublic, args.asPublic);
	const ikm = await hkdf(args.authSecret, ecdhSecret, keyInfo, 32);

	const cek = await hkdf(args.salt, ikm, text.encode('Content-Encoding: aes128gcm\0'), 16);
	const nonce = await hkdf(args.salt, ikm, text.encode('Content-Encoding: nonce\0'), 12);
	return { ecdhSecret, ikm, cek, nonce };
}

/** The sender's one-time key and salt. Left out in real use, where both are drawn fresh. */
export interface Ephemeral {
	salt: Bytes;
	asPrivate: CryptoKey;
	asPublic: Bytes;
}

/**
 * Seals `payload` for a subscription. Returns the whole request body: header, then ciphertext.
 * Throws on a malformed subscription key or an oversized payload, both of which are the caller's.
 */
export async function encryptPayload(
	input: { p256dh: string; auth: string; payload: Uint8Array },
	ephemeral?: Ephemeral
): Promise<Bytes> {
	const uaPublic = fromBase64Url(input.p256dh);
	const authSecret = fromBase64Url(input.auth);
	if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('bad p256dh');
	if (authSecret.length !== 16) throw new Error('bad auth');
	if (input.payload.length > MAX_PLAINTEXT) throw new Error('payload too large');

	let { salt, asPrivate, asPublic } = ephemeral ?? ({} as Partial<Ephemeral>);
	if (!salt || !asPrivate || !asPublic) {
		const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
		asPrivate = pair.privateKey;
		asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
		salt = crypto.getRandomValues(new Uint8Array(16));
	}

	const { cek, nonce } = await deriveContentKeys({ uaPublic, authSecret, asPrivate, asPublic, salt });
	const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);

	// 0x02 marks the last (here, only) record; any padding would follow it
	const record = concat(input.payload, new Uint8Array([0x02]));
	const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, record));

	const header = new Uint8Array(21);
	header.set(salt, 0);
	new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
	header[20] = asPublic.length;
	return concat(header, asPublic, ciphertext);
}

// ---- VAPID (RFC 8292) -------------------------------------------------------------------------

export interface VapidConfig {
	/** the 65 byte uncompressed P-256 public key, base64url. This is what the browser subscribes to. */
	publicKey: string;
	/** the 32 byte private scalar, base64url */
	privateKey: string;
	/** who to contact about this sender: a `mailto:` or `https:` URL, which push services insist on */
	subject: string;
}

/** The longest a token may live is 24 hours. Twelve leaves room for clocks that disagree. */
const VAPID_LIFETIME_SEC = 12 * 60 * 60;

export function isVapidSubject(subject: unknown): boolean {
	if (typeof subject !== 'string') return false;
	if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject)) return true;
	try {
		return new URL(subject).protocol === 'https:';
	} catch {
		return false;
	}
}

async function signingKey(config: VapidConfig): Promise<CryptoKey> {
	const pub = fromBase64Url(config.publicKey);
	if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('VAPID public key is not a 65 byte uncompressed P-256 point');
	if (fromBase64Url(config.privateKey).length !== 32) throw new Error('VAPID private key is not 32 bytes');
	try {
		return await crypto.subtle.importKey(
			'jwk',
			{ kty: 'EC', crv: 'P-256', x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33, 65)), d: config.privateKey, ext: true },
			{ name: 'ECDSA', namedCurve: 'P-256' },
			false,
			['sign']
		);
	} catch {
		// some runtimes check that the point belongs to the scalar when importing, and say only
		// "invalid key data". The usual cause is one half of the pair pasted from a different run
		throw new Error('VAPID public and private keys do not belong together, or are not P-256 keys');
	}
}

/**
 * Fails loudly when the configuration is wrong, once, before anything is sent. The usual mistake is
 * keys that do not belong together (one pasted from an old run), and the symptom without this is a
 * 403 from every push service for every user, which names nothing.
 */
export async function checkVapid(config: VapidConfig): Promise<void> {
	if (!isVapidSubject(config.subject)) throw new Error('VAPID subject must be a mailto: address or an https: URL');
	const priv = await signingKey(config);
	const pub = await crypto.subtle.importKey('raw', fromBase64Url(config.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
	const message = text.encode('mom.exe vapid check');
	const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, message);
	if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, signature, message))) {
		throw new Error('VAPID public and private keys do not belong together');
	}
}

/** The `Authorization` header value for one push service. The audience is that service's origin. */
export async function vapidAuthorization(endpoint: string, config: VapidConfig, nowSec: number): Promise<string> {
	const header = toBase64Url(text.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
	const claims = toBase64Url(
		text.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + VAPID_LIFETIME_SEC, sub: config.subject }))
	);
	const signingInput = `${header}.${claims}`;
	// WebCrypto's ECDSA signature is already the raw r||s that a JWT's ES256 wants, not DER
	const signature = new Uint8Array(
		await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signingKey(config), text.encode(signingInput))
	);
	return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${config.publicKey}`;
}

// ---- where a push may be sent -----------------------------------------------------------------

/**
 * The only hosts a subscription's endpoint may point at: the push services browsers actually use.
 * The endpoint comes from the client, and the server will POST to it, so without this a signed-in
 * account (an anonymous demo one included) could aim the function at any URL it liked.
 */
const PUSH_HOSTS: readonly RegExp[] = [
	/^fcm\.googleapis\.com$/, // Chrome, Edge, Brave, Opera, Samsung Internet, Firefox on Android
	/^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
	/^(?:[a-z0-9-]+\.)*notify\.windows\.com$/, // Windows notification service
	/^web\.push\.apple\.com$/ // Safari, and installed web apps on iPhone and iPad
];

export function isPushEndpoint(value: unknown, extraHosts: readonly string[] = []): boolean {
	if (typeof value !== 'string' || value.length > 2048) return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
	const host = url.hostname.toLowerCase();
	return PUSH_HOSTS.some((re) => re.test(host)) || extraHosts.includes(host);
}

// ---- sending ----------------------------------------------------------------------------------

export interface WebPushSubscription {
	endpoint: string;
	p256dh: string;
	auth: string;
}

export interface SendOptions {
	/** seconds the push service may hold the message for a device that is off */
	ttl: number;
	urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

/**
 * What came of one send. The reasons matter because they call for different things:
 *
 *   gone          the push service says the subscription no longer exists: delete it
 *   invalid       it can never work (not a push service's address, or keys that are not keys): delete it
 *   rejected      refused for a reason that is the sender's to fix (keys, size): keep the subscription
 *   throttled     told to slow down
 *   unavailable   could not be reached, or the service had a bad moment: try the next minute
 */
export type SendOutcome =
	| { ok: true; status: number }
	| { ok: false; reason: 'gone'; status: number }
	| { ok: false; reason: 'invalid'; detail: string }
	| { ok: false; reason: 'rejected'; status: number; detail: string }
	| { ok: false; reason: 'throttled'; status: number; retryAfter: number | null }
	| { ok: false; reason: 'unavailable'; status: number | null; detail: string };

export interface SendDeps {
	fetch: typeof fetch;
	/** milliseconds since the epoch */
	now: () => number;
	/** push service hosts to allow beyond the built in ones */
	extraHosts?: readonly string[];
	/** how long to wait on a push service before giving up on it */
	timeoutMs?: number;
}

export async function sendWebPush(
	subscription: WebPushSubscription,
	payload: string | Uint8Array,
	vapid: VapidConfig,
	options: SendOptions,
	deps: SendDeps
): Promise<SendOutcome> {
	if (!isPushEndpoint(subscription.endpoint, deps.extraHosts)) {
		return { ok: false, reason: 'invalid', detail: 'endpoint is not a known push service' };
	}

	let body: Bytes;
	try {
		body = await encryptPayload({
			p256dh: subscription.p256dh,
			auth: subscription.auth,
			payload: typeof payload === 'string' ? text.encode(payload) : payload
		});
	} catch (e) {
		const detail = e instanceof Error ? e.message : 'could not encrypt';
		// a payload that is too large is this server's bug, not the subscription's fault
		return detail === 'payload too large'
			? { ok: false, reason: 'rejected', status: 413, detail }
			: { ok: false, reason: 'invalid', detail };
	}

	try {
		const response = await deps.fetch(subscription.endpoint, {
			method: 'POST',
			headers: {
				Authorization: await vapidAuthorization(subscription.endpoint, vapid, Math.floor(deps.now() / 1000)),
				'Content-Encoding': 'aes128gcm',
				'Content-Type': 'application/octet-stream',
				TTL: String(Math.max(0, Math.floor(options.ttl))),
				Urgency: options.urgency ?? 'normal'
			},
			body,
			// a push service has no business redirecting, and following one is how a request meant for
			// an allowed host would end up somewhere else
			redirect: 'error',
			signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000)
		});

		const status = response.status;
		// the body can hold a reason, and is read so the connection is released
		const detail = status >= 200 && status < 300 ? '' : (await response.text().catch(() => '')).slice(0, 200);
		if (status >= 200 && status < 300) return { ok: true, status };
		if (status === 404 || status === 410) return { ok: false, reason: 'gone', status };
		if (status === 429) {
			const retry = Number(response.headers.get('retry-after'));
			return { ok: false, reason: 'throttled', status, retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null };
		}
		if (status >= 500) return { ok: false, reason: 'unavailable', status, detail };
		return { ok: false, reason: 'rejected', status, detail };
	} catch (e) {
		return { ok: false, reason: 'unavailable', status: null, detail: e instanceof Error ? e.message : 'request failed' };
	}
}
