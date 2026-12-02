import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_SUBJECT, generateVapid, instructions } from '../../../scripts/gen-vapid-lib';
import { checkVapid, fromBase64Url, vapidAuthorization } from '../../../supabase/functions/_shared/webpush';
import { isVapidKey } from '../pwa/push';

const root = resolve(__dirname, '../../..');

describe('generateVapid: the pair the function will sign with', () => {
	it('makes a public key the browser accepts and a private key of the right size', async () => {
		const { publicKey, privateKey } = await generateVapid();
		// what `VITE_VAPID_PUBLIC_KEY` has to be for the switch to appear
		expect(isVapidKey(publicKey)).toBe(true);
		const pub = fromBase64Url(publicKey);
		expect(pub).toHaveLength(65);
		expect(pub[0]).toBe(0x04);
		expect(fromBase64Url(privateKey)).toHaveLength(32);
		expect(privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it('makes a pair the function accepts, and signs something a push service would verify', async () => {
		const keys = await generateVapid();
		const config = { ...keys, subject: 'mailto:ops@example.com' };
		await expect(checkVapid(config)).resolves.toBeUndefined();

		const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', config, 1_700_000_000);
		const [, token] = /t=([^,]+),/.exec(header)!;
		const [h, c, sig] = token!.split('.');
		const verifier = await crypto.subtle.importKey('raw', fromBase64Url(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
		const signed = new TextEncoder().encode(`${h}.${c}`);
		expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, fromBase64Url(sig!), signed)).toBe(true);
		expect(header).toContain(`k=${keys.publicKey}`);
	});

	it('makes a different pair every time, and the halves belong only to each other', async () => {
		const a = await generateVapid();
		const b = await generateVapid();
		expect(a.publicKey).not.toBe(b.publicKey);
		expect(a.privateKey).not.toBe(b.privateKey);
		await expect(checkVapid({ publicKey: a.publicKey, privateKey: b.privateKey, subject: 'mailto:ops@example.com' })).rejects.toThrow(
			/do not belong together/
		);
	});
});

describe('instructions: what to do with it', () => {
	const keys = { publicKey: 'P'.repeat(87), privateKey: 'S'.repeat(43) };

	it('says to set the secrets and deploy without a user token, in that order', () => {
		const text = instructions(keys, 'mailto:ops@example.com');
		const secrets = text.indexOf('supabase secrets set VAPID_PUBLIC_KEY=');
		const nudge = text.indexOf('supabase secrets set NUDGE_SECRET=');
		const deploy = text.indexOf('supabase functions deploy nudge --no-verify-jwt');
		expect(secrets).toBeGreaterThan(-1);
		expect(secrets).toBeLessThan(nudge);
		expect(nudge).toBeLessThan(deploy);
		expect(text).toContain(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
		expect(text).toContain('VAPID_SUBJECT=mailto:ops@example.com');
	});

	it('uses a subject it was given, if it is a usable one, and says nothing about replacing it', () => {
		const text = instructions(keys, 'https://example.com/contact');
		expect(text).toContain('VAPID_SUBJECT=https://example.com/contact');
		expect(text).not.toContain('replace VAPID_SUBJECT');
		expect(text).not.toContain(PLACEHOLDER_SUBJECT);
	});

	it('uses the placeholder, and says to replace it, when it was given none or a bad one', () => {
		for (const bad of [undefined, '', 'not a subject', 'http://example.com', 'mailto:nobody', 'javascript:alert(1)']) {
			const text = instructions(keys, bad);
			expect(text, String(bad)).toContain(`VAPID_SUBJECT=${PLACEHOLDER_SUBJECT}`);
			expect(text, String(bad)).toContain('replace VAPID_SUBJECT');
			if (bad) expect(text, bad).not.toContain(`VAPID_SUBJECT=${bad}`);
		}
	});

	it('puts only the public key in the app', () => {
		const text = instructions(keys, 'mailto:ops@example.com');
		const [, forTheApp] = text.split('2. the app');
		expect(forTheApp).toContain(`VITE_VAPID_PUBLIC_KEY=${keys.publicKey}`);
		expect(forTheApp).not.toContain(keys.privateKey);
		// the one place besides the display line that the private key belongs is the function's secrets
		expect(text.split(keys.privateKey)).toHaveLength(3);
	});

	it('points at the schedule, and that file is there', () => {
		expect(instructions(keys)).toContain('supabase/cron/nudge.sql.example');
		expect(existsSync(resolve(root, 'supabase/cron/nudge.sql.example'))).toBe(true);
	});

	it('does not guess a subject from anywhere', () => {
		// nothing in the output may be taken from the machine it ran on, such as a git or login name
		const text = instructions(keys);
		expect(text).not.toMatch(/@(?!example\.com)[a-z0-9.-]+\.[a-z]{2,}/i);
	});
});

describe('the runner', () => {
	it('prints and writes nothing', () => {
		const source = readFileSync(resolve(root, 'scripts/gen-vapid.ts'), 'utf8');
		for (const forbidden of [/writeFile/, /appendFile/, /createWriteStream/, /\bfetch\b/, /child_process/, /process\.env/]) {
			expect(source, String(forbidden)).not.toMatch(forbidden);
		}
	});

	it('is wired to an npm script', () => {
		const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts as Record<string, string>;
		expect(scripts['gen-vapid']).toBe('tsx scripts/gen-vapid.ts');
	});
});
