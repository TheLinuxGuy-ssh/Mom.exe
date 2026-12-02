import { checkVapid, fromBase64Url, isVapidSubject, toBase64Url } from '../supabase/functions/_shared/webpush';

/**
 * The key pair that lets the `nudge` function prove to a push service that a message is from this
 * app, and the commands that put it in place. Kept apart from the runner so a test can hold it to
 * what the function will actually accept.
 */

export interface VapidKeys {
	/** 65 bytes, an uncompressed P-256 point: the `VAPID_PUBLIC_KEY` secret and `VITE_VAPID_PUBLIC_KEY` */
	publicKey: string;
	/** 32 bytes, the scalar: the `VAPID_PRIVATE_KEY` secret, and nothing else should ever hold it */
	privateKey: string;
}

export async function generateVapid(): Promise<VapidKeys> {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
	const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
	const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
	if (!jwk.d) throw new Error('the runtime did not export a private key');
	// `d` is the scalar, base64url, and the length is checked: a runtime that trimmed leading zeros
	// would give a key the function refuses, and finding that out at deploy time is the bad way
	const privateKey = toBase64Url(fromBase64Url(jwk.d));
	if (fromBase64Url(privateKey).length !== 32) throw new Error('the private key is not 32 bytes');

	const keys = { publicKey, privateKey };
	// the same check the function runs before it sends anything, so a pair that passes here is one it takes
	await checkVapid({ ...keys, subject: 'mailto:ops@example.com' });
	return keys;
}

export const PLACEHOLDER_SUBJECT = 'mailto:you@example.com';

/**
 * What to run, in order. The subject is a way for a push service to reach whoever runs this if it
 * misbehaves, which is why it is asked for and not made up, and why it is never guessed from anywhere.
 * Given none, the placeholder is printed and the line says to replace it.
 */
export function instructions(keys: VapidKeys, subject?: string): string {
	const usable = subject !== undefined && isVapidSubject(subject);
	const shown = usable ? subject : PLACEHOLDER_SUBJECT;
	return [
		'VAPID keys for the nudge function.',
		'',
		`public  ${keys.publicKey}`,
		`private ${keys.privateKey}`,
		'',
		'The private key is a secret: put it nowhere but the function secrets below. It is not saved anywhere by this script.',
		'',
		'1. the function (secrets live on the server, never in the app):',
		`   supabase secrets set VAPID_PUBLIC_KEY=${keys.publicKey} VAPID_PRIVATE_KEY=${keys.privateKey} VAPID_SUBJECT=${shown}`,
		...(usable
			? []
			: [
					'   replace VAPID_SUBJECT with a mailto: address or an https: URL where whoever runs this can be reached.',
					'   Push services use it to get in touch if something goes wrong.'
				]),
		'   supabase secrets set NUDGE_SECRET=$(openssl rand -hex 24)',
		'   supabase functions deploy nudge --no-verify-jwt',
		'',
		'2. the app (the public key is safe to ship; it is how a browser knows who is allowed to push to it):',
		`   VITE_VAPID_PUBLIC_KEY=${keys.publicKey}`,
		'   set it in Vercel (Settings, Environment Variables) and redeploy, or in .env for a local build.',
		'',
		'3. schedule it: supabase/cron/nudge.sql.example, with your project ref and the NUDGE_SECRET from step 1.',
		'',
		'Run this again only to rotate the keys. Every device then needs to open the app once, which',
		'moves it to the new key by itself. Until it does, the push services refuse what is sent to it.'
	].join('\n');
}
