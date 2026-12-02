import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NUDGE_TEST_LINE, nudgeBody } from '../../../supabase/functions/_shared/nudges';
import type { Bytes } from '../../../supabase/functions/_shared/webpush';
import { secretsMatch } from '../../../supabase/functions/nudge/auth';
import { newReceiver, newVapid, open, utf8 } from './support';

/**
 * The real `nudge` handler, run under Node, through the real adapter, the real run and the real
 * encryption. Only the outside is faked: `Deno.serve` captures the handler, and `fetch` plays Supabase
 * auth, a small PostgREST and a push service. The push service is the interesting one. It keeps the
 * body it was sent and the VAPID header, so the test can open the one with the receiver's own private
 * key and verify the other against the sender's public one, as a browser and a push service would.
 */

const FN_URL = 'https://project.supabase.co/functions/v1/nudge';
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SUB_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUB_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRET = 's3cret-'.repeat(5);
const DATE = '2026-03-10';
/** 21:10 in India, when dinner has about twenty minutes left */
const DINNER = new Date('2026-03-10T21:10:00+05:30');

type Row = Record<string, unknown>;
type Handler = (req: Request) => Promise<Response>;

let handler: Handler;
let env: Record<string, string | undefined>;
let tables: Record<string, Row[]>;
let pushes: { url: string; headers: Record<string, string>; body: Bytes }[];
/** what the push service answers with */
let pushStatus: number;
let authOk: boolean;
/** what the auth server says a good token belongs to */
let authUser: unknown;
let restDown: boolean;
let restCalls: string[];

let logged: { log: string[]; warn: string[]; error: string[] };
let receiver: Awaited<ReturnType<typeof newReceiver>>;
let vapid: Awaited<ReturnType<typeof newVapid>>;

const ENDPOINT = (n: string) => `https://fcm.googleapis.com/fcm/send/${n}`;

// ---- a small PostgREST: tables, the filters the adapter uses, and the unique key on the log ----

function matches(row: Row, params: URLSearchParams): boolean {
	for (const [key, value] of params) {
		if (['select', 'order', 'limit', 'offset'].includes(key)) continue;
		const cell = String(row[key]);
		if (value.startsWith('eq.')) {
			if (cell !== value.slice(3)) return false;
		} else if (value.startsWith('in.(')) {
			if (!value.slice(4, -1).split(',').includes(cell)) return false;
		} else if (value.startsWith('gte.')) {
			if (!(cell >= value.slice(4))) return false;
		} else if (value.startsWith('not.like.')) {
			if (cell.startsWith(value.slice(9).replace('*', ''))) return false;
		} else if (value.startsWith('like.')) {
			if (!cell.startsWith(value.slice(5).replace('*', ''))) return false;
		} else {
			throw new Error(`the fake PostgREST does not know ${key}=${value}`);
		}
	}
	return true;
}

function rest(url: string, init: RequestInit): Response {
	restCalls.push(`${init.method ?? 'GET'} ${url.slice(url.indexOf('/rest/v1/') + 9)}`);
	if (restDown) return new Response('db is down', { status: 500 });
	const path = url.slice(url.indexOf('/rest/v1/') + 9);
	const [table, query = ''] = path.split('?');
	const rows = tables[table!];
	if (!rows) return new Response('no such table', { status: 404 });
	const params = new URLSearchParams(query);
	const method = init.method ?? 'GET';

	if (method === 'GET') {
		const columns = params.get('select')?.split(',');
		const offset = Number(params.get('offset') ?? 0);
		const limit = Number(params.get('limit') ?? 1000);
		const out = rows
			.filter((r) => matches(r, params))
			.slice(offset, offset + limit)
			.map((r) => (columns ? Object.fromEntries(columns.map((c) => [c, r[c]])) : r));
		return Response.json(out);
	}
	if (method === 'POST') {
		const body = JSON.parse(String(init.body)) as Row;
		if (table === 'nudge_log') {
			const dup = rows.some((r) => r['user_id'] === body['user_id'] && r['local_date'] === body['local_date'] && r['nudge_id'] === body['nudge_id']);
			if (dup) return new Response('{"code":"23505"}', { status: 409 });
			rows.push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...body });
			return new Response(null, { status: 201 });
		}
		return new Response('not here', { status: 405 });
	}
	if (method === 'DELETE') {
		tables[table!] = rows.filter((r) => !matches(r, params));
		return new Response(null, { status: 204 });
	}
	return new Response('?', { status: 405 });
}

function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
	const url = String(input);
	if (url.endsWith('/auth/v1/user')) {
		const headers = new Headers(init.headers);
		// the token is the user's own, and the project key that goes with it is the public one
		const ok = authOk && headers.get('Authorization') === 'Bearer good-token' && headers.get('apikey') === 'anon';
		return Promise.resolve(ok ? Response.json(authUser) : new Response('no', { status: 401 }));
	}
	if (url.includes('/rest/v1/')) return Promise.resolve(rest(url, init));
	if (url.startsWith('https://fcm.googleapis.com/')) {
		pushes.push({ url, headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body as Bytes });
		return Promise.resolve(new Response(pushStatus === 201 ? null : 'push said no', { status: pushStatus }));
	}
	return Promise.resolve(new Response('unexpected', { status: 500 }));
}

beforeAll(async () => {
	vi.stubGlobal('Deno', {
		env: { get: (k: string) => env[k] },
		serve: (h: Handler) => {
			handler = h;
		}
	});
	const path = '../../../supabase/functions/nudge/index.ts';
	await import(/* @vite-ignore */ path);
});

beforeEach(async () => {
	receiver = await newReceiver();
	vapid = await newVapid();
	env = {
		SUPABASE_URL: 'https://project.supabase.co',
		SUPABASE_ANON_KEY: 'anon',
		SUPABASE_SERVICE_ROLE_KEY: 'service',
		NUDGE_SECRET: SECRET,
		VAPID_PUBLIC_KEY: vapid.publicKey,
		VAPID_PRIVATE_KEY: vapid.privateKey,
		VAPID_SUBJECT: vapid.subject
	};
	const sub = receiver.subscription(ENDPOINT('device-1'));
	tables = {
		push_subscriptions: [
			{ id: SUB_1, user_id: USER, endpoint: sub.endpoint, p256dh: sub.p256dh, auth_secret: sub.auth, prefs: { meals: true, bedtime: false } }
		],
		profiles: [
			{ id: USER, timezone: 'Asia/Kolkata', target_bed: '23:30', target_wake: '07:00', mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' } }
		],
		checkins: [],
		plans: [],
		followups: [],
		nudge_log: []
	};
	pushes = [];
	pushStatus = 201;
	authOk = true;
	authUser = { id: USER };
	restDown = false;
	restCalls = [];
	logged = { log: [], warn: [], error: [] };
	for (const level of ['log', 'warn', 'error'] as const) {
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			logged[level].push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, (_, v) => (v instanceof Error ? `${v.message}\n${v.stack}` : v)))).join(' '));
		});
	}
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(DINNER);
	vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: () => {} });
});

function call(init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Response> {
	return handler(
		new Request(FN_URL, {
			method: init.method ?? 'POST',
			headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
			body: init.method === 'GET' || init.method === 'OPTIONS' ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body ?? {})
		})
	);
}

const cron = (extra: Record<string, string> = {}) => call({ headers: { 'x-nudge-secret': SECRET, ...extra } });
const asUser = (body: unknown = { test: true }, token = 'good-token') => call({ headers: { Authorization: `Bearer ${token}` }, body });

describe('the plain requests', () => {
	it('answers GET with ok, and nothing else about itself', async () => {
		const res = await call({ method: 'GET' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
	});

	it('answers a browser\'s preflight', async () => {
		const res = await call({ method: 'OPTIONS' });
		expect(res.status).toBe(200);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
		expect(res.headers.get('Access-Control-Allow-Headers')).toContain('authorization');
	});

	it('refuses any other method', async () => {
		expect((await call({ method: 'PUT', body: {} })).status).toBe(405);
		expect((await call({ method: 'DELETE', body: {} })).status).toBe(405);
	});

	it('says it is misconfigured, and nothing more, when Supabase has not given it its keys', async () => {
		for (const missing of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
			env[missing] = undefined;
			const res = await cron();
			expect(res.status, missing).toBe(500);
			expect(await res.json()).toEqual({ error: 'server misconfigured' });
			env[missing] = missing === 'SUPABASE_URL' ? 'https://project.supabase.co' : 'x';
		}
	});
});

describe('the cron door', () => {
	it('is shut when no secret has been set, rather than open', async () => {
		env['NUDGE_SECRET'] = undefined;
		const res = await cron();
		expect(res.status).toBe(503);
		expect((await res.json()).error).toContain('NUDGE_SECRET');
		expect(restCalls).toEqual([]);
	});

	it('is shut when the secret is too short to be one, such as a placeholder left in', async () => {
		for (const short of ['', 'changeme', 'x'.repeat(15)]) {
			env['NUDGE_SECRET'] = short;
			// the caller sends the very same short secret, which would match if length were not checked
			const res = await call({ headers: { 'x-nudge-secret': short } });
			expect(res.status, short).toBe(503);
		}
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('refuses a wrong secret, touching nothing', async () => {
		for (const wrong of ['', 'nope', SECRET + 'x', SECRET.slice(0, -1), SECRET.toUpperCase()]) {
			const res = await call({ headers: { 'x-nudge-secret': wrong } });
			expect(res.status, wrong).toBe(401);
		}
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('judges a request with the header as cron even if it also carries a good user token', async () => {
		const res = await call({ headers: { 'x-nudge-secret': 'wrong-wrong-wrong-wrong', Authorization: 'Bearer good-token' }, body: { test: true } });
		expect(res.status).toBe(401);
		expect(pushes).toEqual([]);
	});

	it('refuses a request with neither the header nor a token', async () => {
		expect((await call()).status).toBe(401);
		expect((await call({ headers: { Authorization: 'Basic abc' } })).status).toBe(401);
	});

	it('refuses a user\'s token as a way into the cron run, so nobody can run it by hand for everyone', async () => {
		const res = await asUser({});
		expect(res.status).toBe(400);
		expect(restCalls.filter((c) => c.startsWith('GET profiles'))).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('sends what is due, sealed so that only the device can read it, and signed so the push service lets it through', async () => {
		const res = await cron();
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ subscriptions: 1, users: 1, due: 1, sent: 1, delivered: 1, dropped: 0, retrying: 0, failed: 0, errors: 0 });

		expect(pushes).toHaveLength(1);
		const push = pushes[0]!;
		expect(push.url).toBe(ENDPOINT('device-1'));
		expect(push.headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '600', urgency: 'high' });

		// the VAPID header is for this push service, signed by the key the function was given
		const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(push.headers['authorization']!);
		expect(m).not.toBeNull();
		expect(m![2]).toBe(vapid.publicKey);
		expect(await vapid.verify(m![1]!)).toBe(true);

		// and the body opens, with the device's own key, to exactly what the app would have said
		const message = JSON.parse(utf8(await open(push.body, receiver)));
		expect(message).toEqual({ title: 'Mom.exe', body: nudgeBody('d', DATE, '21:30'), url: '/dashboard', tag: `${DATE}:meal:d` });
	});

	it('writes the claim down, once, with the student\'s own date', async () => {
		await cron();
		expect(tables['nudge_log']!.map((r) => [r['user_id'], r['local_date'], r['nudge_id']])).toEqual([[USER, DATE, `${DATE}:meal:d`]]);
	});

	it('says it once when cron fires twice, and the second answer has nothing due', async () => {
		const [a, b] = await Promise.all([cron(), cron()]);
		expect(pushes).toHaveLength(1);
		expect(((await a.json()) as { sent: number }).sent + ((await b.json()) as { sent: number }).sent).toBe(1);
		await cron();
		expect(pushes).toHaveLength(1);
	});

	it('says nothing at a time when nothing is due', async () => {
		vi.setSystemTime(new Date('2026-03-10T15:00:00+05:30'));
		const res = await cron();
		expect(await res.json()).toMatchObject({ users: 1, due: 0, sent: 0 });
		expect(pushes).toEqual([]);
		expect(tables['nudge_log']).toEqual([]);
	});

	it('deletes a subscription the push service says is gone', async () => {
		pushStatus = 410;
		const res = await cron();
		expect(await res.json()).toMatchObject({ dropped: 1, delivered: 0 });
		expect(tables['push_subscriptions']).toEqual([]);
	});

	it('gives a nudge back when the push service is having a bad minute, and sends it on the next', async () => {
		pushStatus = 503;
		expect(await (await cron()).json()).toMatchObject({ retrying: 1, sent: 0, failed: 1 });
		expect(tables['nudge_log']).toEqual([]);
		pushStatus = 201;
		vi.setSystemTime(new Date('2026-03-10T21:11:00+05:30'));
		expect(await (await cron()).json()).toMatchObject({ sent: 1, delivered: 1 });
	});

	it('does not send an address it should not, even if one gets into the table', async () => {
		tables['push_subscriptions']![0]!['endpoint'] = 'http://169.254.169.254/latest/meta-data/';
		const res = await cron();
		expect(await res.json()).toMatchObject({ dropped: 1, delivered: 0 });
		expect(pushes).toEqual([]);
	});

	it('answers with counts and nothing that could identify anyone, or open anything', async () => {
		const text = await (await cron()).text();
		expect(text).not.toMatch(new RegExp(`${USER}|${SUB_1}|fcm\\.googleapis|${SECRET}|${vapid.privateKey}|dinner|closes|Mom\\.exe`, 'i'));
		for (const v of Object.values(JSON.parse(text))) expect(typeof v).toBe('number');
	});

	it('asks for the students\' data with the service key and nothing else', async () => {
		await cron();
		const calls = (fetch as unknown as { mock: { calls: [RequestInfo, RequestInit?][] } }).mock.calls;
		for (const [url, init] of calls) {
			if (!String(url).includes('/rest/v1/')) continue;
			expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer service');
		}
	});

	it('answers 503 and a plain sentence, not a stack, when the database is not there', async () => {
		restDown = true;
		const res = await cron();
		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ error: 'nudge failed. try again shortly.' });
	});
});

describe('what it writes to its log', () => {
	it('nothing at all for a quiet minute, because this runs 1,440 times a day', async () => {
		vi.setSystemTime(new Date('2026-03-10T15:00:00+05:30'));
		await cron();
		expect(logged.log).toEqual([]);
		expect(logged.warn).toEqual([]);
		expect(logged.error).toEqual([]);
	});

	it('the counts, for a minute that did something', async () => {
		await cron();
		expect(logged.log).toHaveLength(1);
		expect(logged.log[0]).toMatch(/^nudge run /);
	});

	it('never an address, a key, the secret or a word of what was said', async () => {
		pushStatus = 410;
		await cron();
		pushStatus = 201;
		await asUser();
		const everything = [...logged.log, ...logged.warn, ...logged.error].join('\n');
		expect(everything).not.toMatch(new RegExp(`fcm\\.googleapis|${SECRET}|${vapid.privateKey}|dinner|closes|${NUDGE_TEST_LINE}`, 'i'));
	});
});

describe('when push is not set up, or is switched off', () => {
	it('says what is wrong with the keys, and does nothing', async () => {
		for (const [name, bad] of [
			['VAPID_PUBLIC_KEY', undefined],
			['VAPID_PRIVATE_KEY', undefined],
			['VAPID_SUBJECT', undefined],
			['VAPID_SUBJECT', 'ops@example.com'],
			['VAPID_PUBLIC_KEY', 'not a key']
		] as const) {
			const saved = env[name];
			env[name] = bad;
			const res = await cron();
			expect(res.status, `${name}=${bad}`).toBe(500);
			expect((await res.json()).error).toMatch(/^push is not set up: /);
			env[name] = saved;
		}
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('does not put the private key in the answer, or the log, while saying so', async () => {
		env['VAPID_PUBLIC_KEY'] = (await newVapid()).publicKey; // a key that does not belong to the private one
		const res = await cron();
		expect(res.status).toBe(500);
		expect(await res.text()).not.toContain(vapid.privateKey);
		expect(logged.error.join('\n')).toContain('push is not set up');
		expect(logged.error.join('\n')).not.toContain(vapid.privateKey);
	});

	it('NUDGES=off: cron is told it went fine and nothing is sent, so a deliberate stop is not a failure', async () => {
		env['NUDGES'] = 'off';
		const res = await cron();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, off: true });
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('NUDGES=off: a user is told, because for them it did not work', async () => {
		env['NUDGES'] = 'off';
		const res = await asUser();
		expect(res.status).toBe(503);
		expect(pushes).toEqual([]);
	});

	it('NUDGES=off still wants the secret first, so it tells a stranger nothing', async () => {
		env['NUDGES'] = 'off';
		expect((await call({ headers: { 'x-nudge-secret': 'wrong-wrong-wrong-wrong' } })).status).toBe(401);
	});
});

describe('the user door: "send me a test"', () => {
	it('sends the test line to the signed-in student\'s own devices', async () => {
		const res = await asUser();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ devices: 1, delivered: 1 });
		expect(pushes).toHaveLength(1);
		const message = JSON.parse(utf8(await open(pushes[0]!.body, receiver)));
		expect(message).toEqual({ title: 'Mom.exe', body: NUDGE_TEST_LINE, url: '/settings', tag: 'test' });
		expect(pushes[0]!.headers).toMatchObject({ ttl: '60', urgency: 'high' });
	});

	it('is for devices that asked for nothing too, because it is checking the plumbing', async () => {
		tables['push_subscriptions']![0]!['prefs'] = { meals: false, bedtime: false };
		expect(await (await asUser()).json()).toEqual({ devices: 1, delivered: 1 });
	});

	it('never sends to somebody else\'s devices, whatever the body says', async () => {
		const theirs = (await newReceiver()).subscription(ENDPOINT('device-2'));
		tables['push_subscriptions']!.push({ id: SUB_2, user_id: OTHER, endpoint: theirs.endpoint, p256dh: theirs.p256dh, auth_secret: theirs.auth, prefs: {} });
		const res = await asUser({ test: true, user_id: OTHER, userId: OTHER, id: OTHER });
		expect(await res.json()).toEqual({ devices: 1, delivered: 1 });
		expect(pushes.map((p) => p.url)).toEqual([ENDPOINT('device-1')]);
	});

	it('is the auth server that says who is asking', async () => {
		authOk = false;
		const res = await asUser();
		expect(res.status).toBe(401);
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('refuses an answer from the auth server that is not a user id', async () => {
		for (const bad of [{}, { id: null }, { id: 'abc' }, { id: 42 }, { id: `${USER}) or (true` }, null, 'user']) {
			authUser = bad;
			expect((await asUser()).status, JSON.stringify(bad)).toBe(401);
		}
		expect(restCalls).toEqual([]);
		expect(pushes).toEqual([]);
	});

	it('refuses a token the auth server does not know', async () => {
		expect((await asUser({ test: true }, 'forged')).status).toBe(401);
		expect(pushes).toEqual([]);
	});

	it('wants {"test": true} and nothing else', async () => {
		for (const body of [{}, { test: false }, { test: 'true' }, { test: 1 }, [], 'not json', null]) {
			const res = await asUser(typeof body === 'string' ? body : body);
			expect(res.status, JSON.stringify(body)).toBe(400);
		}
		expect(pushes).toEqual([]);
	});

	it('does not run the cron job for everybody', async () => {
		tables['push_subscriptions']!.push({ id: SUB_2, user_id: OTHER, endpoint: ENDPOINT('device-2'), p256dh: 'x', auth_secret: 'y', prefs: { meals: true } });
		await asUser();
		expect(restCalls.some((c) => c.startsWith('GET profiles'))).toBe(false);
		expect(restCalls.some((c) => c.startsWith('GET push_subscriptions?select=id,user_id,endpoint,p256dh,auth_secret,prefs&order'))).toBe(false);
	});

	it('is allowed five times an hour, and then told to wait', async () => {
		for (let i = 0; i < 5; i++) expect((await asUser()).status, `test ${i + 1}`).toBe(200);
		const sixth = await asUser();
		expect(sixth.status).toBe(429);
		expect(sixth.headers.get('Retry-After')).toBe('3600');
		expect((await sixth.json()).error).toBe('test limit reached');
		expect(pushes).toHaveLength(5);
	});

	it('is allowed again an hour on', async () => {
		for (let i = 0; i < 5; i++) await asUser();
		vi.setSystemTime(new Date(DINNER.getTime() + 61 * 60_000));
		expect((await asUser()).status).toBe(200);
	});

	it('does not use up the day\'s nudges, or look like one', async () => {
		await asUser();
		await asUser();
		const res = await cron();
		expect(await res.json()).toMatchObject({ due: 1, sent: 1 });
	});

	it('answers 200 with no devices when the student has none, and says nothing to anyone', async () => {
		tables['push_subscriptions'] = [];
		expect(await (await asUser()).json()).toEqual({ devices: 0, delivered: 0 });
		expect(pushes).toEqual([]);
	});
});

describe('secretsMatch', () => {
	it('is true for the same secret and false for anything else', async () => {
		expect(await secretsMatch('abc', 'abc')).toBe(true);
		expect(await secretsMatch('', '')).toBe(true);
		expect(await secretsMatch('abc', 'abd')).toBe(false);
		expect(await secretsMatch('abc', 'abcd')).toBe(false);
		expect(await secretsMatch('abcd', 'abc')).toBe(false);
		expect(await secretsMatch('abc', '')).toBe(false);
		expect(await secretsMatch('', 'abc')).toBe(false);
		expect(await secretsMatch('ABC', 'abc')).toBe(false);
	});

	it('does not stop at a first difference: a long secret that differs only at the end is refused, and so is one at the start', async () => {
		const secret = 'k'.repeat(64);
		expect(await secretsMatch('x' + secret.slice(1), secret)).toBe(false);
		expect(await secretsMatch(secret.slice(0, -1) + 'x', secret)).toBe(false);
		expect(await secretsMatch(secret, secret)).toBe(true);
	});

	it('looks at every byte of the comparison, not just one', async () => {
		// a guess that agrees with the real secret's digest at one position, and so would get through a
		// check that only looked there. The digests are pseudo random, so one in 256 guesses does
		const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
		const secret = 'reference-secret-value';
		const real = await digest(secret);
		for (const position of [0, 15, 31]) {
			let found: string | null = null;
			for (let n = 0; n < 50_000 && found === null; n++) {
				if ((await digest(`guess-${n}`))[position] === real[position]) found = `guess-${n}`;
			}
			expect(found, `a guess that agrees at byte ${position}`).not.toBeNull();
			expect(await secretsMatch(found!, secret), `agreeing at byte ${position} is not enough`).toBe(false);
		}
	});

	it('copes with characters outside ASCII', async () => {
		expect(await secretsMatch('pässwörd-🔑', 'pässwörd-🔑')).toBe(true);
		expect(await secretsMatch('pässwörd-🔑', 'passwörd-🔑')).toBe(false);
	});
});
