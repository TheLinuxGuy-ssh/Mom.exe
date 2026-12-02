import { expect } from 'vitest';
import {
	RECORD_SIZE,
	fromBase64Url,
	toBase64Url,
	type Bytes,
	type VapidConfig,
	type WebPushSubscription
} from '../../../supabase/functions/_shared/webpush';

/**
 * What the Web Push tests share: a reader that opens a push body the way a browser would, and
 * keys for both ends. None of it uses the sender's own key derivation, which is the point: if the
 * sender and its test agreed on a mistake, they would agree here too, and an independent reader
 * is what makes that visible.
 */

export const b64 = (s: string) => fromBase64Url(s.replace(/\s+/g, ''));
export const hex = (u: Uint8Array) => [...u].map((x) => x.toString(16).padStart(2, '0')).join('');
export const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
export const utf8 = (u: Uint8Array) => new TextDecoder().decode(u);

export async function ecdhPrivate(jwk: JsonWebKey): Promise<CryptoKey> {
	return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}

// ---- an independent reader --------------------------------------------------------------------

export async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
	const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** HKDF written out from RFC 5869 with plain HMAC, for one block of output (up to 32 bytes) */
export async function hkdfByHand(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
	const prk = await hmac(salt, ikm);
	const block = await hmac(prk, new Uint8Array([...info, 1]));
	return block.slice(0, length);
}

/** Opens a body the way the browser would: with the receiver's private key, and none of this module */
export async function open(body: Bytes, receiver: { privateJwk: JsonWebKey; publicRaw: Bytes; auth: Bytes }): Promise<Bytes> {
	const salt = body.slice(0, 16);
	const recordSize = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(16, false);
	const idLength = body[20]!;
	const senderPublic = body.slice(21, 21 + idLength);
	const sealed = body.slice(21 + idLength);
	expect(recordSize).toBe(RECORD_SIZE);
	expect(sealed.length).toBeLessThanOrEqual(recordSize);

	const secret = new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: 'ECDH', public: await crypto.subtle.importKey('raw', senderPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []) },
			await ecdhPrivate(receiver.privateJwk),
			256
		)
	);
	const enc = new TextEncoder();
	const keyInfo = new Uint8Array([...enc.encode('WebPush: info\0'), ...receiver.publicRaw, ...senderPublic]);
	const ikm = await hkdfByHand(receiver.auth, secret, keyInfo, 32);
	const cek = await hkdfByHand(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
	const nonce = await hkdfByHand(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

	const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
	const record = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
	// trailing zeros are padding; the byte before them is the delimiter, and 0x02 means the last record
	let end = record.length;
	while (end > 0 && record[end - 1] === 0) end--;
	expect(record[end - 1]).toBe(0x02);
	return record.slice(0, end - 1);
}

export async function newReceiver() {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
	const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
	const auth = crypto.getRandomValues(new Uint8Array(16));
	return {
		privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
		publicRaw,
		auth,
		subscription: (endpoint = 'https://fcm.googleapis.com/fcm/send/abc'): WebPushSubscription => ({
			endpoint,
			p256dh: toBase64Url(publicRaw),
			auth: toBase64Url(auth)
		})
	};
}

// ---- VAPID ------------------------------------------------------------------------------------

export async function newVapid(
	subject = 'mailto:ops@example.com'
): Promise<VapidConfig & { jwk: JsonWebKey; verify: (jwt: string) => Promise<boolean> }> {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
	const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
	return {
		publicKey,
		privateKey: jwk.d!,
		subject,
		jwk,
		async verify(jwt) {
			const [h, c, s] = jwt.split('.');
			return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, fromBase64Url(s!), new TextEncoder().encode(`${h}.${c}`));
		}
	};
}
