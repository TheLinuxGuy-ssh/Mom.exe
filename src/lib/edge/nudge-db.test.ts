import { describe, expect, it } from 'vitest';
import { createDb } from '../../../supabase/functions/nudge/db';

/**
 * The push function's database adapter, against a fetch that writes down what it was asked.
 *
 * This is the one part nothing here can run against a real PostgREST, so what is pinned is the
 * request: which table, which columns, in what order, how a page is asked for, and above all that
 * nothing but an id, a date or a nudge id of the right shape can be put into a query. The function
 * holds the service role, which sees everyone's rows, so that last part is the one that matters.
 */

const URL_BASE = 'https://project.supabase.co';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

interface Call {
	url: string;
	path: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

function harness(answer: (call: Call) => Response | Promise<Response> = () => Response.json([])) {
	const calls: Call[] = [];
	const fake = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = String(input);
		const call: Call = {
			url,
			path: url.slice(`${URL_BASE}/rest/v1/`.length),
			method: init.method ?? 'GET',
			headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
			body: init.body ? JSON.parse(String(init.body)) : undefined
		};
		calls.push(call);
		return answer(call);
	}) as typeof fetch;
	return { db: createDb({ url: URL_BASE, serviceKey: 'service-key', fetch: fake }), calls };
}

describe('every request', () => {
	it('is made as the service role, and asks for JSON', async () => {
		const { db, calls } = harness();
		await db.subscriptions();
		expect(calls[0]!.headers).toMatchObject({ apikey: 'service-key', Authorization: 'Bearer service-key', 'Content-Type': 'application/json' });
		expect(calls[0]!.url.startsWith(`${URL_BASE}/rest/v1/`)).toBe(true);
	});
});

describe('reading in pages', () => {
	it('asks for the first thousand, in a stable order, naming the columns it needs', async () => {
		const { db, calls } = harness();
		await db.subscriptions();
		expect(calls.map((c) => c.path)).toEqual([
			'push_subscriptions?select=id,user_id,endpoint,p256dh,auth_secret,prefs&order=id.asc&limit=1000&offset=0'
		]);
	});

	it('goes on to the next page when a page comes back full, and stops at the first that does not', async () => {
		const row = (n: number) => ({ id: `S${n}` });
		const { db, calls } = harness((c) => {
			const offset = Number(/offset=(\d+)/.exec(c.path)![1]);
			const count = offset === 0 ? 1000 : offset === 1000 ? 1000 : 5;
			return Response.json(Array.from({ length: count }, (_, i) => row(offset + i)));
		});
		const rows = await db.subscriptions();
		expect(rows).toHaveLength(2005);
		expect(calls.map((c) => /offset=(\d+)/.exec(c.path)![1])).toEqual(['0', '1000', '2000']);
	});

	it('gives up, loudly, rather than read forever', async () => {
		const { db, calls } = harness(() => Response.json(Array.from({ length: 1000 }, (_, i) => ({ id: i }))));
		await expect(db.subscriptions()).rejects.toThrow('more rows');
		expect(calls).toHaveLength(100);
	});

	it('says what failed, with the status and the start of the reason', async () => {
		const { db } = harness(() => new Response('relation "push_subscriptions" does not exist', { status: 404 }));
		await expect(db.subscriptions()).rejects.toThrow('reading subscriptions failed: 404 relation "push_subscriptions" does not exist');
	});

	it('does not take anything but a list for an answer', async () => {
		const { db } = harness(() => Response.json({ message: 'hi' }));
		await expect(db.subscriptions()).rejects.toThrow('not a list');
	});

	it('does not pass on more than the start of an error body', async () => {
		const { db } = harness(() => new Response('x'.repeat(5000), { status: 500 }));
		const error = await db.subscriptions().catch((e: Error) => e);
		expect((error as Error).message.length).toBeLessThan(260);
	});
});

describe('one student, or a few, at a time', () => {
	it('subscriptionsFor asks for exactly that student', async () => {
		const { db, calls } = harness();
		await db.subscriptionsFor(U1);
		expect(calls[0]!.path).toBe(
			`push_subscriptions?select=id,user_id,endpoint,p256dh,auth_secret,prefs&user_id=eq.${U1}&order=id.asc&limit=1000&offset=0`
		);
	});

	it('profiles, check-ins and the send log are asked for by id and date together', async () => {
		const { db, calls } = harness();
		await db.profiles([U1, U2]);
		await db.checkins([U1, U2], ['2026-03-10', '2026-03-11']);
		await db.sent([U1], ['2026-03-10']);
		expect(calls.map((c) => c.path)).toEqual([
			`profiles?select=id,timezone,target_bed,target_wake,mess&id=in.(${U1},${U2})&order=id.asc&limit=1000&offset=0`,
			`checkins?select=user_id,local_date,meals&user_id=in.(${U1},${U2})&local_date=in.(2026-03-10,2026-03-11)&order=id.asc&limit=1000&offset=0`,
			`nudge_log?select=user_id,local_date,nudge_id&user_id=in.(${U1})&local_date=in.(2026-03-10)&nudge_id=not.like.test:*&order=id.asc&limit=1000&offset=0`
		]);
	});

	it('asks about nobody when it is given nobody', async () => {
		const { db, calls } = harness();
		expect(await db.profiles([])).toEqual([]);
		expect(await db.checkins([], ['2026-03-10'])).toEqual([]);
		expect(await db.checkins([U1], [])).toEqual([]);
		expect(await db.latestPlans([], ['2026-03-10'])).toEqual([]);
		expect(await db.followups([])).toEqual([]);
		expect(await db.sent([], [])).toEqual([]);
		await db.dropSubscriptions([]);
		expect(calls).toEqual([]);
	});

	it('reads follow-ups newest first, which is the order the marks are folded in', async () => {
		const { db, calls } = harness();
		await db.followups([P1, P2]);
		expect(calls[0]!.path).toBe(`followups?select=plan_id,block_ref,followed&plan_id=in.(${P1},${P2})&order=created_at.desc,id.desc&limit=1000&offset=0`);
	});
});

describe('the newest plan for each student and day', () => {
	it('finds it from the small columns first, then fetches only those plans\' blocks', async () => {
		const { db, calls } = harness((c) => {
			if (c.path.startsWith('plans?select=id,user_id,local_date')) {
				// newest first, as asked: P2 is U1's latest for the 10th, P1 an older one, P3 is U1's for the 11th
				return Response.json([
					{ id: P2, user_id: U1, local_date: '2026-03-10' },
					{ id: P3, user_id: U1, local_date: '2026-03-11' },
					{ id: P1, user_id: U1, local_date: '2026-03-10' }
				]);
			}
			return Response.json([
				{ id: P2, output: { blocks: [{ start: '20:00', end: '20:30', action: 'eat_meal' }], summary: 'x' } },
				{ id: P3, output: { nothing: 'here' } }
			]);
		});
		const plans = await db.latestPlans([U1], ['2026-03-10', '2026-03-11']);

		expect(calls.map((c) => c.path)).toEqual([
			`plans?select=id,user_id,local_date&user_id=in.(${U1})&local_date=in.(2026-03-10,2026-03-11)&order=created_at.desc,id.desc&limit=1000&offset=0`,
			`plans?select=id,output&id=in.(${P2},${P3})&order=id.asc&limit=1000&offset=0`
		]);
		expect(plans).toEqual([
			{ id: P2, user_id: U1, local_date: '2026-03-10', blocks: [{ start: '20:00', end: '20:30', action: 'eat_meal' }] },
			{ id: P3, user_id: U1, local_date: '2026-03-11', blocks: undefined }
		]);
	});

	it('is one per student per day even for two students on the same day', async () => {
		const { db } = harness((c) =>
			c.path.startsWith('plans?select=id,user_id,local_date')
				? Response.json([
						{ id: P1, user_id: U1, local_date: '2026-03-10' },
						{ id: P2, user_id: U2, local_date: '2026-03-10' }
					])
				: Response.json([
						{ id: P1, output: { blocks: [] } },
						{ id: P2, output: { blocks: [] } }
					])
		);
		const plans = await db.latestPlans([U1, U2], ['2026-03-10']);
		expect(plans.map((p) => [p.user_id, p.id])).toEqual([
			[U1, P1],
			[U2, P2]
		]);
	});

	it('makes no second request when there are no plans', async () => {
		const { db, calls } = harness();
		expect(await db.latestPlans([U1], ['2026-03-10'])).toEqual([]);
		expect(calls).toHaveLength(1);
	});

	it('copes with a plan whose body is not an object', async () => {
		const { db } = harness((c) =>
			c.path.startsWith('plans?select=id,user_id,local_date')
				? Response.json([{ id: P1, user_id: U1, local_date: '2026-03-10' }])
				: Response.json([{ id: P1, output: null }])
		);
		expect(await db.latestPlans([U1], ['2026-03-10'])).toEqual([{ id: P1, user_id: U1, local_date: '2026-03-10', blocks: undefined }]);
	});
});

describe('nothing but an id, a date or a nudge id goes into a query', () => {
	const INJECTIONS = [
		'1',
		`${U1})&select=*&id=in.(${U1}`,
		`${U1},${U2}`,
		`${U1}\n`,
		' ',
		'',
		'null',
		`${U1}) or (true`,
		'../auth/users'
	];

	it('refuses an id that is not a uuid, before any request is made', async () => {
		for (const bad of INJECTIONS) {
			const { db, calls } = harness();
			await expect(db.profiles([bad]), bad).rejects.toThrow('not an id');
			await expect(db.subscriptionsFor(bad), bad).rejects.toThrow('not an id');
			await expect(db.followups([bad]), bad).rejects.toThrow('not an id');
			await expect(db.testsSince(bad, '2026-03-10T00:00:00Z'), bad).rejects.toThrow('not an id');
			await expect(db.claim(bad, '2026-03-10', '2026-03-10:meal:b'), bad).rejects.toThrow('not an id');
			await expect(db.release(bad, '2026-03-10', '2026-03-10:meal:b'), bad).rejects.toThrow('not an id');
			await expect(db.dropSubscriptions([bad]), bad).rejects.toThrow('not an id');
			await expect(db.logTest(bad, '2026-03-10'), bad).rejects.toThrow('not an id');
			expect(calls, bad).toEqual([]);
		}
	});

	it('one bad id among good ones refuses the lot', async () => {
		const { db, calls } = harness();
		await expect(db.profiles([U1, 'x', U2])).rejects.toThrow('not an id');
		expect(calls).toEqual([]);
	});

	it('refuses a date that is not a date', async () => {
		for (const bad of ['2026-3-10', '2026-03-10)', '2026-03-10,2026-03-11', 'today', '', '2026-03-10T00:00:00Z', "2026-03-10'"]) {
			const { db, calls } = harness();
			await expect(db.checkins([U1], [bad]), bad).rejects.toThrow('not a date');
			await expect(db.sent([U1], [bad]), bad).rejects.toThrow('not a date');
			await expect(db.latestPlans([U1], [bad]), bad).rejects.toThrow('not a date');
			await expect(db.claim(U1, bad, '2026-03-10:meal:b'), bad).rejects.toThrow('not a date');
			await expect(db.release(U1, bad, '2026-03-10:meal:b'), bad).rejects.toThrow('not a date');
			await expect(db.logTest(U1, bad), bad).rejects.toThrow('not a date');
			expect(calls, bad).toEqual([]);
		}
	});

	it('refuses a nudge id that nudgeId could not have made', async () => {
		for (const bad of ['', 'x', '2026-03-10:meal:x', '2026-03-10:meal:', '2026-03-10:meals:b', '2026-03-10:wind_down:extra', 'test:abc', "2026-03-10:meal:b'", '2026-03-10:meal:b&x=1', '\n2026-03-10:wind_down']) {
			const { db, calls } = harness();
			await expect(db.claim(U1, '2026-03-10', bad), bad).rejects.toThrow('not a nudge');
			await expect(db.release(U1, '2026-03-10', bad), bad).rejects.toThrow('not a nudge');
			expect(calls, bad).toEqual([]);
		}
	});

	it('takes every nudge id that nudgeId does make', async () => {
		const { db } = harness(() => new Response(null, { status: 201 }));
		for (const id of ['2026-03-10:meal:b', '2026-03-10:meal:l', '2026-03-10:meal:d', '2026-03-10:wind_down']) {
			await expect(db.claim(U1, '2026-03-10', id), id).resolves.toBe(true);
		}
	});

	it('refuses a time that is not a time', async () => {
		const { db, calls } = harness();
		await expect(db.testsSince(U1, 'yesterday')).rejects.toThrow('not a time');
		expect(calls).toEqual([]);
	});
});

describe('claiming a nudge', () => {
	it('inserts the row, asking for nothing back', async () => {
		const { db, calls } = harness(() => new Response(null, { status: 201 }));
		expect(await db.claim(U1, '2026-03-10', '2026-03-10:meal:d')).toBe(true);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			path: 'nudge_log',
			method: 'POST',
			body: { user_id: U1, local_date: '2026-03-10', nudge_id: '2026-03-10:meal:d' }
		});
		expect(calls[0]!.headers['Prefer']).toBe('return=minimal');
	});

	it('is told it lost when the unique key refuses, and is not upset by it', async () => {
		const { db } = harness(() => new Response('{"code":"23505"}', { status: 409 }));
		expect(await db.claim(U1, '2026-03-10', '2026-03-10:meal:d')).toBe(false);
	});

	it('is an error, and not a win, for any other answer', async () => {
		for (const status of [400, 401, 404, 500, 503]) {
			const { db } = harness(() => new Response('nope', { status }));
			await expect(db.claim(U1, '2026-03-10', '2026-03-10:meal:d'), String(status)).rejects.toThrow(`claiming a nudge failed: ${status}`);
		}
	});
});

describe('giving a nudge back, and deleting subscriptions', () => {
	it('release deletes exactly one row, by all three of its keys', async () => {
		const { db, calls } = harness(() => new Response(null, { status: 204 }));
		await db.release(U1, '2026-03-10', '2026-03-10:meal:d');
		expect(calls[0]).toMatchObject({ method: 'DELETE', path: `nudge_log?user_id=eq.${U1}&local_date=eq.2026-03-10&nudge_id=eq.2026-03-10%3Ameal%3Ad` });
	});

	it('release says so when it could not', async () => {
		const { db } = harness(() => new Response('no', { status: 500 }));
		await expect(db.release(U1, '2026-03-10', '2026-03-10:meal:d')).rejects.toThrow('giving a nudge back failed: 500');
	});

	it('drops subscriptions by id', async () => {
		const { db, calls } = harness(() => new Response(null, { status: 204 }));
		await db.dropSubscriptions([P1, P2]);
		expect(calls[0]).toMatchObject({ method: 'DELETE', path: `push_subscriptions?id=in.(${P1},${P2})` });
	});

	it('says so when it could not', async () => {
		const { db } = harness(() => new Response('no', { status: 500 }));
		await expect(db.dropSubscriptions([P1])).rejects.toThrow('deleting subscriptions failed: 500');
	});
});

describe('tests', () => {
	it('counts the ones since a time, for one student, and only tests', async () => {
		const { db, calls } = harness(() => Response.json([{ id: 'a' }, { id: 'b' }, { id: 'c' }]));
		expect(await db.testsSince(U1, '2026-03-10T10:00:00.000Z')).toBe(3);
		expect(calls[0]!.path).toBe(
			`nudge_log?select=id&user_id=eq.${U1}&nudge_id=like.test:*&created_at=gte.2026-03-10T10%3A00%3A00.000Z&order=id.asc&limit=1000&offset=0`
		);
	});

	it('writes one down as "test:" and a fresh uuid, so no two ever meet the unique key', async () => {
		const { db, calls } = harness(() => new Response(null, { status: 201 }));
		await db.logTest(U1, '2026-03-10');
		await db.logTest(U1, '2026-03-10');
		const ids = calls.map((c) => (c.body as { nudge_id: string }).nudge_id);
		for (const id of ids) expect(id).toMatch(/^test:[0-9a-f-]{36}$/);
		expect(new Set(ids).size).toBe(2);
		expect(calls[0]).toMatchObject({ path: 'nudge_log', method: 'POST', body: { user_id: U1, local_date: '2026-03-10' } });
	});

	it('says so when it could not', async () => {
		const { db } = harness(() => new Response('no', { status: 500 }));
		await expect(db.logTest(U1, '2026-03-10')).rejects.toThrow('logging a test failed: 500');
	});
});
