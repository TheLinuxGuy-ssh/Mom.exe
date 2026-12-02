import { isUuid } from '../_shared/policy.ts';
import { checkVapid, sendWebPush, type VapidConfig } from '../_shared/webpush.ts';
import { secretsMatch } from './auth.ts';
import { createDb } from './db.ts';
import { runNudges, sendTest, type Deps } from './run.ts';

/**
 * Mom.exe — the `nudge` edge function: mom speaking first while the app is closed.
 *
 * It has two doors, and they are not alike.
 *
 *   cron   `x-nudge-secret` header. pg_cron calls it once a minute (see supabase/cron/nudge.sql.example)
 *          and it looks after everyone: works out who has a nudge due, and sends it. The secret is
 *          compared in constant time, and a missing or short NUDGE_SECRET shuts this door instead of
 *          leaving it open.
 *   test   a signed-in user's bearer token and `{ "test": true }`. It sends the test line to that user's
 *          own devices and nobody else's, a few times an hour at most. This is the settings page's
 *          "send me a test", which is the only way to tell that background push works end to end.
 *
 * It is deployed with --no-verify-jwt, because cron has no user token to give. The user door checks
 * the token itself, the same way the `plan` function does, by asking the auth server who it belongs to.
 *
 * What to say and when is `dueNudges`, the same file the browser runs (`_shared/nudges.ts`, written by
 * `npm run sync-edge`). What it adds is making sure each one is said once (`run.ts`), and the sealing
 * and signing that Web Push needs (`_shared/webpush.ts`).
 *
 * The answer is counts only. It never includes an address, a key, a user or a word of what was said.
 *
 * Deploy (apply migrations up to 0007 first):
 *   npm run sync-edge
 *   npm run gen-vapid                                 (once; prints the keys and the commands below)
 *   supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:you@example.com
 *   supabase secrets set NUDGE_SECRET=$(openssl rand -hex 24)
 *   supabase functions deploy nudge --no-verify-jwt
 * then schedule it with supabase/cron/nudge.sql.example.
 *
 * Optional: NUDGES=off stops it sending anything, from either door, without undeploying it.
 *
 * SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase itself.
 */

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
	'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

/** Long enough that a placeholder left in place is refused rather than accepted as a secret. */
const MIN_SECRET_LENGTH = 16;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { ...corsHeaders, ...headers } });

function vapidFromEnv(): VapidConfig {
	return {
		publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
		privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
		subject: Deno.env.get('VAPID_SUBJECT') ?? ''
	};
}

Deno.serve(async (req) => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
	if (req.method === 'GET') return json({ ok: true });
	if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

	const supabaseUrl = Deno.env.get('SUPABASE_URL');
	const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
	const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
	if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: 'server misconfigured' }, 500);

	// which door. The header decides, so a request with both is judged as cron and needs the secret
	const secret = req.headers.get('x-nudge-secret');
	const isCron = secret !== null;
	let userId: string | null = null;

	if (isCron) {
		const expected = Deno.env.get('NUDGE_SECRET') ?? '';
		if (expected.length < MIN_SECRET_LENGTH) {
			return json({ error: `cron is not set up. set NUDGE_SECRET, ${MIN_SECRET_LENGTH} characters or more, as a function secret.` }, 503);
		}
		if (!(await secretsMatch(secret, expected))) return json({ error: 'unauthorized' }, 401);
	} else {
		const authHeader = req.headers.get('Authorization') ?? '';
		if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);
		const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { Authorization: authHeader, apikey: anonKey } });
		if (!userRes.ok) return json({ error: 'unauthorized' }, 401);
		const user = (await userRes.json().catch(() => null)) as { id?: unknown } | null;
		if (!isUuid(user?.id)) return json({ error: 'unauthorized' }, 401);
		userId = user.id;

		const body = (await req.json().catch(() => null)) as { test?: unknown } | null;
		if (body?.test !== true) return json({ error: 'invalid payload' }, 400);
	}

	if (Deno.env.get('NUDGES') === 'off') {
		// cron is told it went fine, so a deliberate stop does not fill its log with failures
		return isCron ? json({ ok: true, off: true }) : json({ error: 'nudges are switched off' }, 503);
	}

	const vapid = vapidFromEnv();
	try {
		await checkVapid(vapid);
	} catch (e) {
		console.error('push is not set up', e);
		return json({ error: `push is not set up: ${e instanceof Error ? e.message : 'check the VAPID secrets'}` }, 500);
	}

	const deps: Deps = {
		db: createDb({ url: supabaseUrl, serviceKey, fetch }),
		send: (subscription, payload, options) => sendWebPush(subscription, payload, vapid, options, { fetch, now: () => Date.now() }),
		now: () => new Date(),
		log: (message, data) => console.warn(message, data ?? {})
	};

	try {
		if (isCron) {
			const report = await runNudges(deps);
			// quiet minutes stay quiet: this runs 1,440 times a day and almost all of them do nothing
			if (report.due > 0 || report.errors > 0 || report.dropped > 0 || report.failed > 0) console.log('nudge run', report);
			return json(report);
		}

		const result = await sendTest(deps, userId!);
		if (!result.ok) {
			return json({ error: 'test limit reached', detail: "that's enough test nudges for an hour. mom will wait." }, 429, {
				'Retry-After': '3600'
			});
		}
		return json({ devices: result.devices, delivered: result.delivered });
	} catch (e) {
		console.error('nudge failed. apply migration 0007?', e);
		return json({ error: 'nudge failed. try again shortly.' }, 503);
	}
});
