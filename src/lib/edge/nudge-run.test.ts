import { describe, expect, it } from 'vitest';
import {
	CHUNK,
	MAX_USERS,
	NUDGE_TTL_SECONDS,
	TESTS_PER_HOUR,
	TEST_TTL_SECONDS,
	messageFor,
	runNudges,
	sendTest,
	type Db,
	type Deps,
	type FollowupDbRow,
	type PlanRow,
	type ProfileRow,
	type PushMessage,
	type Send,
	type SentRow,
	type SubscriptionRow
} from '../../../supabase/functions/nudge/run';
import { NUDGE_COPY, NUDGE_TEST_LINE, dueNudges, nudgeBody } from '../../../supabase/functions/_shared/nudges';
import { MAX_PLAINTEXT, type SendOptions, type SendOutcome } from '../../../supabase/functions/_shared/webpush';

/**
 * The push function's run, against an in-memory database and a sender that writes down what it was
 * asked to send. Time is real clocks in real zones, so "the student's own date" is exercised, not
 * assumed. What `dueNudges` decides is tested in engine/nudges.test.ts; what is tested here is what
 * the run does with it: who it asks, what it claims, who it sends to, and what it gives back.
 */

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const DATE = '2026-03-10';

/** a wall time in India (UTC+05:30, no daylight saving), on `date`, as an instant */
const ist = (hhmm: string, date = DATE) => new Date(`${date}T${hhmm}:00+05:30`);

const MEALS = { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' };

function profile(id: string, over: Partial<ProfileRow> = {}): ProfileRow {
	return { id, timezone: 'Asia/Kolkata', target_bed: '23:30', target_wake: '07:00', mess: MEALS, ...over };
}

function sub(id: string, user: string, prefs: unknown = { meals: true, bedtime: false }): SubscriptionRow {
	return { id, user_id: user, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p'.repeat(87), auth_secret: 'a'.repeat(22), prefs };
}

interface World {
	subs: SubscriptionRow[];
	profiles: ProfileRow[];
	checkins: { user_id: string; local_date: string; meals: unknown }[];
	plans: PlanRow[];
	followups: FollowupDbRow[];
	log: SentRow[];
	tests: { user_id: string; at: number }[];
}

const world = (over: Partial<World> = {}): World => ({
	subs: [sub('S1', U1)],
	profiles: [profile(U1)],
	checkins: [],
	plans: [],
	followups: [],
	log: [],
	tests: [],
	...over
});

type Calls = Record<string, number>;

function fakeDb(w: World, now: () => Date, hooks: Partial<Db> = {}): Db & { calls: Calls; events: string[] } {
	const calls: Calls = {};
	const events: string[] = [];
	const count = (name: string) => {
		calls[name] = (calls[name] ?? 0) + 1;
	};
	const db: Db = {
		async subscriptions() {
			count('subscriptions');
			return [...w.subs];
		},
		async subscriptionsFor(userId) {
			return w.subs.filter((s) => s.user_id === userId);
		},
		async profiles(ids) {
			count('profiles');
			return w.profiles.filter((p) => ids.includes(p.id));
		},
		async checkins(ids, dates) {
			count('checkins');
			return w.checkins.filter((c) => ids.includes(c.user_id) && dates.includes(c.local_date));
		},
		async latestPlans(ids, dates) {
			count('latestPlans');
			return w.plans.filter((p) => ids.includes(p.user_id) && dates.includes(p.local_date));
		},
		async followups(planIds) {
			count('followups');
			return w.followups.filter((f) => planIds.includes(f.plan_id));
		},
		async sent(ids, dates) {
			count('sent');
			// the real one leaves tests out; this one does not, so the run is shown to do it as well
			return w.log.filter((r) => ids.includes(r.user_id) && dates.includes(r.local_date));
		},
		async claim(userId, date, nudgeId) {
			events.push(`claim ${nudgeId}`);
			// one tick, then a check and a set with nothing in between: how a unique key behaves
			await Promise.resolve();
			if (w.log.some((r) => r.user_id === userId && r.local_date === date && r.nudge_id === nudgeId)) return false;
			w.log.push({ user_id: userId, local_date: date, nudge_id: nudgeId });
			return true;
		},
		async release(userId, date, nudgeId) {
			events.push(`release ${nudgeId}`);
			w.log = w.log.filter((r) => !(r.user_id === userId && r.local_date === date && r.nudge_id === nudgeId));
		},
		async dropSubscriptions(ids) {
			events.push(`drop ${ids.join(',')}`);
			w.subs = w.subs.filter((s) => !ids.includes(s.id));
		},
		async testsSince(userId, sinceIso) {
			return w.tests.filter((t) => t.user_id === userId && t.at >= Date.parse(sinceIso)).length;
		},
		async logTest(userId) {
			events.push('log test');
			w.tests.push({ user_id: userId, at: now().getTime() });
		},
		...hooks
	};
	return Object.assign(db, { calls, events });
}

const OK: SendOutcome = { ok: true, status: 201 };

function fakeSend(answer: (endpoint: string, n: number) => SendOutcome = () => OK, events?: string[]) {
	const sent: { endpoint: string; message: PushMessage; options: SendOptions }[] = [];
	const send: Send = async (subscription, payload, options) => {
		events?.push('send');
		sent.push({ endpoint: subscription.endpoint, message: JSON.parse(payload), options });
		return answer(subscription.endpoint, sent.length - 1);
	};
	return { send, sent };
}

function setup(w: World, at: Date, answer?: (endpoint: string, n: number) => SendOutcome, hooks: Partial<Db> = {}) {
	const db = fakeDb(w, () => at, hooks);
	const { send, sent } = fakeSend(answer, db.events);
	const logs: { message: string; data?: Record<string, unknown> }[] = [];
	const deps: Deps = { db, send, now: () => at, log: (message, data) => logs.push({ message, data }) };
	return { db, deps, sent, logs };
}

/** 21:10 in India: dinner shuts at 21:30, so the meal nudge has been due since 21:00 */
const DINNER = ist('21:10');
const DINNER_ID = `${DATE}:meal:d`;

describe('a nudge that is due', () => {
	it('goes to the device that asked for it, saying what the app would say', async () => {
		const w = world();
		const { deps, sent } = setup(w, DINNER);
		const report = await runNudges(deps);

		expect(sent).toHaveLength(1);
		expect(sent[0]!.endpoint).toBe('https://fcm.googleapis.com/fcm/send/S1');
		expect(sent[0]!.message).toEqual({ title: 'Mom.exe', body: nudgeBody('d', DATE, '21:30'), url: '/dashboard', tag: DINNER_ID });
		expect(report).toMatchObject({ users: 1, due: 1, sent: 1, delivered: 1, dropped: 0, retrying: 0, failed: 0, errors: 0 });
	});

	it('is held for ten minutes at most, and sent as urgent', async () => {
		const { deps, sent } = setup(world(), DINNER);
		await runNudges(deps);
		expect(sent[0]!.options).toEqual({ ttl: NUDGE_TTL_SECONDS, urgency: 'high' });
		expect(NUDGE_TTL_SECONDS).toBe(600);
	});

	it('is the same one the app would decide on, from the same inputs', async () => {
		const w = world({
			checkins: [{ user_id: U1, local_date: DATE, meals: { b: true, l: null, s: null, d: null } }]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		const expected = dueNudges({
			date: DATE,
			minutes: 21 * 60 + 10,
			profile: { target_bed: '23:30', target_wake: '07:00', mess: MEALS },
			blocks: [],
			marked: [],
			meals: { b: true, l: null, s: null, d: null },
			prefs: { meals: true, bedtime: false },
			sent: []
		});
		expect(sent.map((s) => s.message.tag)).toEqual(expected.map((n) => n.id));
	});

	it('is claimed BEFORE it is sent', async () => {
		const { deps, db } = setup(world(), DINNER);
		await runNudges(deps);
		expect(db.events).toEqual([`claim ${DINNER_ID}`, 'send']);
	});

	it('is not sent if somebody else has already claimed it', async () => {
		const w = world();
		const { deps, sent } = setup(w, DINNER, undefined, { claim: async () => false });
		const report = await runNudges(deps);
		expect(sent).toHaveLength(0);
		expect(report).toMatchObject({ due: 1, sent: 0, delivered: 0 });
	});

	it('is said once when two runs overlap, however they interleave', async () => {
		const w = world();
		const { deps, sent } = setup(w, DINNER);
		const [a, b] = await Promise.all([runNudges(deps), runNudges(deps)]);
		expect(sent).toHaveLength(1);
		expect(a.sent + b.sent).toBe(1);
		expect(w.log).toEqual([{ user_id: U1, local_date: DATE, nudge_id: DINNER_ID }]);
	});

	it('is not said again by the next minute', async () => {
		const w = world();
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		await runNudges({ ...deps, now: () => ist('21:11') });
		expect(sent).toHaveLength(1);
	});

	it('is not due if the day already holds it, and does not even try to claim it', async () => {
		const w = world({ log: [{ user_id: U1, local_date: DATE, nudge_id: DINNER_ID }] });
		const { deps, sent, db } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(0);
		expect(db.events).toEqual([]);
	});

	it('is the wind-down, for a device that asked for bedtime', async () => {
		const w = world({ subs: [sub('S1', U1, { meals: false, bedtime: true })] });
		const { deps, sent } = setup(w, ist('22:50'));
		await runNudges(deps);
		expect(sent.map((s) => s.message.tag)).toEqual([`${DATE}:wind_down`]);
		expect(sent[0]!.message.body).toBe(nudgeBody('wind_down', DATE));
	});
});

describe('nothing is due', () => {
	it('most of the day, and then nothing is sent or claimed', async () => {
		const { deps, sent, db } = setup(world(), ist('15:00'));
		const report = await runNudges(deps);
		expect(sent).toHaveLength(0);
		expect(db.events).toEqual([]);
		expect(report).toMatchObject({ users: 1, due: 0, sent: 0 });
	});

	it('for a device with both kinds off, which is not even looked at', async () => {
		for (const prefs of [{ meals: false, bedtime: false }, {}, null, 'nope', { meals: 'yes' }]) {
			const { deps, sent, db } = setup(world({ subs: [sub('S1', U1, prefs)] }), DINNER);
			const report = await runNudges(deps);
			expect(sent, JSON.stringify(prefs)).toHaveLength(0);
			expect(db.calls['profiles'], JSON.stringify(prefs)).toBeUndefined();
			expect(report.users).toBe(0);
		}
	});

	it('for a meal she has been told about, in either direction', async () => {
		for (const d of [true, false]) {
			const w = world({ checkins: [{ user_id: U1, local_date: DATE, meals: { d } }] });
			const { deps, sent } = setup(w, DINNER);
			await runNudges(deps);
			expect(sent, `told ${d}`).toHaveLength(0);
		}
	});

	it('but for one that is only unknown, she still asks', async () => {
		const w = world({ checkins: [{ user_id: U1, local_date: DATE, meals: { b: true, l: null, d: null } }] });
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(1);
	});

	it('for a meal block of today\'s plan that was marked, which is read from the follow-ups', async () => {
		const w = world({
			plans: [{ id: 'P1', user_id: U1, local_date: DATE, blocks: [{ start: '20:00', end: '20:30', action: 'eat_meal' }] }],
			followups: [{ plan_id: 'P1', block_ref: '20:00-20:30', followed: 'yes' }]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(0);
	});

	it('unless the mark was "n/a", which is not a mark', async () => {
		const w = world({
			plans: [{ id: 'P1', user_id: U1, local_date: DATE, blocks: [{ start: '20:00', end: '20:30', action: 'eat_meal' }] }],
			followups: [{ plan_id: 'P1', block_ref: '20:00-20:30', followed: 'na' }]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(1);
	});

	it('inside the sleep block of the plan, which moves the hours she is meant to be asleep', async () => {
		const w = world({
			plans: [{ id: 'P1', user_id: U1, local_date: DATE, blocks: [{ start: '21:00', end: '07:00', action: 'sleep' }] }]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(0);
	});

	it('past the cap of five a day', async () => {
		const log = ['x1', 'x2', 'x3', 'x4', 'x5'].map((n) => ({ user_id: U1, local_date: DATE, nudge_id: `${DATE}:${n}` }));
		const { deps, sent } = setup(world({ log }), DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(0);
	});

	it('and a test does not count toward that cap', async () => {
		const log = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ user_id: U1, local_date: DATE, nudge_id: `test:${n}` }));
		const { deps, sent } = setup(world({ log }), DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(1);
	});

	it('for another day\'s check-in, plan or log, which are not today\'s', async () => {
		const w = world({
			checkins: [{ user_id: U1, local_date: '2026-03-09', meals: { d: true } }],
			plans: [{ id: 'P0', user_id: U1, local_date: '2026-03-09', blocks: [{ start: '21:00', end: '07:00', action: 'sleep' }] }],
			log: [{ user_id: U1, local_date: '2026-03-09', nudge_id: '2026-03-09:meal:d' }]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(1);
	});

	it('takes the first plan listed for a day as the newest', async () => {
		const w = world({
			plans: [
				{ id: 'NEW', user_id: U1, local_date: DATE, blocks: [] },
				{ id: 'OLD', user_id: U1, local_date: DATE, blocks: [{ start: '21:00', end: '07:00', action: 'sleep' }] }
			]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent).toHaveLength(1);
	});
});

describe('whose clock', () => {
	it('is each student\'s own: India is at dinner while New York is mid-morning', async () => {
		const w = world({
			subs: [sub('S1', U1), sub('S2', U2)],
			profiles: [profile(U1), profile(U2, { timezone: 'America/New_York' })]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent.map((s) => s.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/S1']);
	});

	it('and each student\'s own date, which is already tomorrow on the other side of the world', async () => {
		// 21:10 in India is 05:40 on the 11th in Kiritimati, where breakfast shuts at 06:00
		const w = world({
			subs: [sub('S1', U1), sub('S2', U3)],
			profiles: [profile(U1), profile(U3, { timezone: 'Pacific/Kiritimati', target_wake: '05:00', mess: { ...MEALS, breakfast: '05:00-06:00' } })]
		});
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent.map((s) => [s.endpoint.split('/').pop(), s.message.tag]).sort()).toEqual([
			['S1', `${DATE}:meal:d`],
			['S2', '2026-03-11:meal:b']
		]);
		expect(w.log.map((r) => [r.user_id, r.local_date]).sort()).toEqual([
			[U1, DATE],
			[U3, '2026-03-11']
		]);
	});

	it('reads a zone it does not know as UTC, and goes on', async () => {
		const w = world({ profiles: [profile(U1, { timezone: 'Mars/Olympus' })] });
		// 21:10 in UTC is at dinner for that profile, and 02:40 the next morning in India
		const { deps, sent } = setup(w, new Date('2026-03-10T21:10:00Z'));
		const report = await runNudges(deps);
		expect(sent.map((s) => s.message.tag)).toEqual([DINNER_ID]);
		expect(report.errors).toBe(0);
	});
});

describe('which device hears what', () => {
	/** bed at 21:45 puts the wind-down at 21:00, so the dinner nudge and the wind-down are due together */
	const both = (subs: SubscriptionRow[]) => world({ subs, profiles: [profile(U1, { target_bed: '21:45', target_wake: '05:00' })] });

	it('only the kinds it asked for', async () => {
		const w = both([sub('A', U1, { meals: true, bedtime: false }), sub('B', U1, { meals: false, bedtime: true })]);
		const { deps, sent } = setup(w, DINNER);
		await runNudges(deps);
		expect(sent.map((s) => [s.endpoint.split('/').pop(), s.message.tag]).sort()).toEqual([
			['A', `${DATE}:meal:d`],
			['B', `${DATE}:wind_down`]
		]);
	});

	it('everything, for a device that asked for both', async () => {
		const { deps, sent } = setup(both([sub('A', U1, { meals: true, bedtime: true })]), DINNER);
		await runNudges(deps);
		expect(sent.map((s) => s.message.tag).sort()).toEqual([`${DATE}:meal:d`, `${DATE}:wind_down`]);
	});

	it('every device that asked for it, once each', async () => {
		const { deps, sent } = setup(world({ subs: [sub('A', U1), sub('B', U1), sub('C', U1, { meals: false, bedtime: true })] }), DINNER);
		const report = await runNudges(deps);
		expect(sent.map((s) => s.endpoint.split('/').pop()).sort()).toEqual(['A', 'B']);
		expect(report).toMatchObject({ due: 1, sent: 1, delivered: 2 });
	});

	it('and one device being gone does not stop another getting its own', async () => {
		const w = both([sub('A', U1, { meals: true, bedtime: false }), sub('B', U1, { meals: false, bedtime: true })]);
		const gone: SendOutcome = { ok: false, reason: 'gone', status: 410 };
		const { deps, sent } = setup(w, DINNER, (endpoint) => (endpoint.endsWith('/A') ? gone : OK));
		const report = await runNudges(deps);
		expect(sent.map((s) => s.endpoint.split('/').pop()).sort()).toEqual(['A', 'B']);
		expect(w.subs.map((x) => x.id)).toEqual(['B']);
		expect(report).toMatchObject({ due: 2, sent: 1, delivered: 1, dropped: 1 });
	});
});

describe('when a push service answers', () => {
	const answers = (outcome: SendOutcome) => () => outcome;

	it('deletes a subscription it says is gone, and does not try it for the next nudge of the run', async () => {
		// bed at 21:45 puts the wind-down at 21:00 too, so there are two nudges due and one device for both
		const w = world({
			subs: [sub('A', U1, { meals: true, bedtime: true })],
			profiles: [profile(U1, { target_bed: '21:45', target_wake: '05:00' })]
		});
		const { deps, sent, db } = setup(w, DINNER, answers({ ok: false, reason: 'gone', status: 410 }));
		const report = await runNudges(deps);
		expect(sent).toHaveLength(1); // the second nudge found nobody to send to, and was left alone
		expect(db.events.filter((e) => e.startsWith('claim'))).toHaveLength(1);
		expect(db.events).toContain('drop A');
		expect(w.subs).toEqual([]);
		expect(report).toMatchObject({ dropped: 1, delivered: 0, failed: 0, retrying: 0 });
	});

	it('deletes one that could never have worked', async () => {
		const w = world();
		const { deps } = setup(w, DINNER, answers({ ok: false, reason: 'invalid', detail: 'bad p256dh' }));
		const report = await runNudges(deps);
		expect(w.subs).toEqual([]);
		expect(report.dropped).toBe(1);
	});

	it('keeps the claim, and the subscription, when it refuses for a reason that is ours to fix', async () => {
		const w = world();
		const { deps, db } = setup(w, DINNER, answers({ ok: false, reason: 'rejected', status: 403, detail: 'vapid mismatch' }));
		const report = await runNudges(deps);
		expect(w.subs).toHaveLength(1);
		expect(w.log).toHaveLength(1);
		expect(db.events).toEqual([`claim ${DINNER_ID}`, 'send']);
		expect(report).toMatchObject({ failed: 1, retrying: 0, dropped: 0 });
	});

	for (const outcome of [
		{ ok: false, reason: 'unavailable', status: 503, detail: 'busy' },
		{ ok: false, reason: 'unavailable', status: null, detail: 'timeout' },
		{ ok: false, reason: 'throttled', status: 429, retryAfter: 30 }
	] as SendOutcome[]) {
		const name = outcome.ok ? '' : outcome.reason;
		it(`gives the claim back when it was ${name} and nothing got through, so the next minute tries again`, async () => {
			const w = world();
			const first = setup(w, DINNER, answers(outcome));
			const r1 = await runNudges(first.deps);
			expect(r1).toMatchObject({ sent: 0, delivered: 0, failed: 1, retrying: 1 });
			expect(w.log).toEqual([]);
			expect(first.db.events).toEqual([`claim ${DINNER_ID}`, 'send', `release ${DINNER_ID}`]);

			const second = setup(w, ist('21:11'));
			const r2 = await runNudges(second.deps);
			expect(r2).toMatchObject({ sent: 1, delivered: 1 });
			expect(second.sent).toHaveLength(1);
		});
	}

	it('keeps the claim when even one device got it, because trying again would say it twice to that one', async () => {
		const w = world({ subs: [sub('A', U1), sub('B', U1)] });
		const { deps, db } = setup(w, DINNER, (endpoint) => (endpoint.endsWith('/A') ? OK : { ok: false, reason: 'unavailable', status: 503, detail: '' }));
		const report = await runNudges(deps);
		expect(report).toMatchObject({ sent: 1, delivered: 1, failed: 1, retrying: 0 });
		expect(db.events.some((e) => e.startsWith('release'))).toBe(false);
	});

	it('treats a sender that throws as one that could not be reached', async () => {
		const w = world();
		const { deps } = setup(w, DINNER);
		const throwing: Send = async () => {
			throw new Error('boom');
		};
		const report = await runNudges({ ...deps, send: throwing });
		expect(report).toMatchObject({ failed: 1, retrying: 1, errors: 0 });
		expect(w.log).toEqual([]);
	});

	it('survives a failure to delete, and says so', async () => {
		const w = world();
		const { deps, logs } = setup(w, DINNER, answers({ ok: false, reason: 'gone', status: 410 }), {
			dropSubscriptions: async () => {
				throw new Error('db down');
			}
		});
		const report = await runNudges(deps);
		expect(report.dropped).toBe(0);
		expect(report.errors).toBe(0);
		expect(logs.map((l) => l.message)).toContain('could not delete dead subscriptions');
	});

	it('survives a failure to give a claim back', async () => {
		const w = world();
		const { deps, logs } = setup(w, DINNER, answers({ ok: false, reason: 'unavailable', status: 503, detail: '' }), {
			release: async () => {
				throw new Error('db down');
			}
		});
		const report = await runNudges(deps);
		expect(report.retrying).toBe(0);
		expect(logs.map((l) => l.message)).toContain('could not give a nudge back');
	});
});

describe('one bad student, or one bad batch, does not stop the rest', () => {
	it('a profile that is nonsense is read as far as it can be, not thrown over', async () => {
		const w = world({
			subs: [sub('S1', U1), sub('S2', U2)],
			profiles: [
				profile(U1, { mess: null, target_bed: null, target_wake: 7, timezone: 42 }),
				profile(U2)
			]
		});
		const { deps, sent } = setup(w, DINNER);
		const report = await runNudges(deps);
		expect(sent.map((s) => s.endpoint.split('/').pop())).toEqual(['S2']);
		expect(report.errors).toBe(0);
	});

	it('a student whose claim throws is counted, and the next student is still looked after', async () => {
		const w = world({ subs: [sub('S1', U1), sub('S2', U2)], profiles: [profile(U1), profile(U2)] });
		const db = fakeDb(w, () => DINNER);
		const real = db.claim;
		const { send, sent } = fakeSend();
		const logs: string[] = [];
		const deps: Deps = {
			db: {
				...db,
				claim: async (u, d, n) => {
					if (u === U1) throw new Error('db hiccup');
					return real(u, d, n);
				}
			},
			send,
			now: () => DINNER,
			log: (m) => logs.push(m)
		};
		const report = await runNudges(deps);
		expect(report.errors).toBe(1);
		expect(sent.map((s) => s.endpoint.split('/').pop())).toEqual(['S2']);
		expect(logs).toContain('a student could not be looked after');
	});

	it('a batch that cannot be read is counted whole, and the next batch still runs', async () => {
		const users = Array.from({ length: CHUNK + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const w = world({ subs: users.map((u, i) => sub(`S${i}`, u)), profiles: users.map((u) => profile(u)) });
		let reads = 0;
		const { deps, sent } = setup(w, DINNER, undefined, {
			checkins: async () => {
				if (++reads === 1) throw new Error('db hiccup');
				return [];
			}
		});
		const report = await runNudges(deps);
		expect(report.errors).toBe(CHUNK);
		expect(sent).toHaveLength(1); // the one student in the second batch
	});

	it('a student with no profile yet is skipped, not an error', async () => {
		const w = world({ subs: [sub('S1', U1), sub('S2', U2)], profiles: [profile(U1)] });
		const { deps } = setup(w, DINNER);
		const report = await runNudges(deps);
		expect(report).toMatchObject({ skipped: 1, errors: 0, sent: 1 });
	});

	it('a subscription row with missing fields is passed over', async () => {
		const bad = { ...sub('S9', U1), endpoint: undefined } as unknown as SubscriptionRow;
		const { deps, sent } = setup(world({ subs: [bad, sub('S1', U1)] }), DINNER);
		await runNudges(deps);
		expect(sent.map((s) => s.endpoint.split('/').pop())).toEqual(['S1']);
	});

	it('a failure to read the subscriptions at all is the caller\'s to hear about', async () => {
		const { deps } = setup(world(), DINNER, undefined, {
			subscriptions: async () => {
				throw new Error('migration 0007 not applied');
			}
		});
		await expect(runNudges(deps)).rejects.toThrow('migration 0007');
	});
});

describe('how much one run takes on', () => {
	it('reads in batches, not one student at a time', async () => {
		const users = Array.from({ length: CHUNK * 2 + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const w = world({ subs: users.map((u, i) => sub(`S${i}`, u)), profiles: users.map((u) => profile(u)) });
		const { deps, db } = setup(w, ist('15:00'));
		await runNudges(deps);
		expect(db.calls['profiles']).toBe(3);
		expect(db.calls['checkins']).toBe(3);
		expect(db.calls['latestPlans']).toBe(3);
		expect(db.calls['sent']).toBe(3);
	});

	it('asks nothing about followups when nobody has a plan', async () => {
		const { deps, db } = setup(world(), DINNER);
		await runNudges(deps);
		expect(db.calls['followups']).toBeUndefined();
	});

	it('looks at no more than its ceiling, and says that it left some', async () => {
		const users = Array.from({ length: MAX_USERS + 5 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const w = world({ subs: users.map((u, i) => sub(`S${i}`, u)), profiles: users.map((u) => profile(u)) });
		const { deps, logs } = setup(w, ist('15:00'));
		const report = await runNudges(deps);
		expect(report.users).toBe(MAX_USERS);
		expect(report.subscriptions).toBe(MAX_USERS + 5);
		expect(logs.map((l) => l.message)).toContain('more students than one run looks at; the rest wait');
	});
});

describe('what a run reports', () => {
	it('is counts, and only counts', async () => {
		const { deps } = setup(world(), DINNER);
		const report = await runNudges(deps);
		expect(Object.keys(report).sort()).toEqual(['delivered', 'dropped', 'due', 'errors', 'failed', 'retrying', 'sent', 'skipped', 'subscriptions', 'users']);
		for (const v of Object.values(report)) expect(typeof v).toBe('number');
	});

	it('leaves no address, key or word of a message in what it logs', async () => {
		const w = world();
		const { deps, logs } = setup(w, DINNER, () => ({ ok: false, reason: 'gone', status: 410 }), {
			dropSubscriptions: async () => {
				throw new Error('db down');
			}
		});
		await runNudges(deps);
		const text = JSON.stringify(logs);
		expect(text).not.toMatch(/fcm\.googleapis|p{20}|a{20}|dinner|closes/i);
	});
});

describe('the message that goes over the wire', () => {
	it('is title, body, url and tag, and nothing that identifies anyone', () => {
		const message = messageFor({ id: `${DATE}:meal:d`, kind: 'meal', slot: 'd', title: 'Mom.exe', body: 'dinner closes at 21:30.', dueAt: 1260, url: '/dashboard' });
		expect(message).toEqual({ title: 'Mom.exe', body: 'dinner closes at 21:30.', url: '/dashboard', tag: `${DATE}:meal:d` });
	});

	it('fits in a push with room to spare, for every line she can say', () => {
		const lines = Object.entries(NUDGE_COPY).flatMap(([key, pool]) => pool.map((line) => line.replace('{t}', '21:30')));
		for (const body of [...lines, NUDGE_TEST_LINE]) {
			const bytes = new TextEncoder().encode(JSON.stringify({ title: 'Mom.exe', body, url: '/dashboard', tag: '2026-03-10:meal:d' })).length;
			expect(bytes).toBeLessThan(MAX_PLAINTEXT / 4);
		}
	});
});

describe('"send me a test"', () => {
	const NOW = ist('12:00');

	it('goes to every device the student has, whatever each asked to hear, and says the test line', async () => {
		const w = world({ subs: [sub('A', U1, { meals: false, bedtime: false }), sub('B', U1, { meals: true, bedtime: true }), sub('Z', U2)] });
		const { deps, sent } = setup(w, NOW);
		const result = await sendTest(deps, U1);
		expect(result).toEqual({ ok: true, devices: 2, delivered: 2 });
		expect(sent.map((s) => s.endpoint.split('/').pop()).sort()).toEqual(['A', 'B']);
		expect(sent[0]!.message).toEqual({ title: 'Mom.exe', body: NUDGE_TEST_LINE, url: '/settings', tag: 'test' });
		expect(sent[0]!.options).toEqual({ ttl: TEST_TTL_SECONDS, urgency: 'high' });
	});

	it('is written down before it is sent, so a send that fails still counts', async () => {
		const w = world();
		const { deps, db } = setup(w, NOW, () => ({ ok: false, reason: 'unavailable', status: 503, detail: '' }));
		const result = await sendTest(deps, U1);
		expect(result).toEqual({ ok: true, devices: 1, delivered: 0 });
		expect(db.events).toEqual(['log test', 'send']);
		expect(w.tests).toHaveLength(1);
	});

	it(`is refused after ${TESTS_PER_HOUR} in an hour, and sends nothing`, async () => {
		const w = world({ tests: Array.from({ length: TESTS_PER_HOUR }, () => ({ user_id: U1, at: NOW.getTime() - 5 * 60_000 })) });
		const { deps, sent } = setup(w, NOW);
		expect(await sendTest(deps, U1)).toEqual({ ok: false, reason: 'limited' });
		expect(sent).toHaveLength(0);
	});

	it('is allowed with one fewer', async () => {
		const w = world({ tests: Array.from({ length: TESTS_PER_HOUR - 1 }, () => ({ user_id: U1, at: NOW.getTime() - 5 * 60_000 })) });
		const { deps, sent } = setup(w, NOW);
		expect(await sendTest(deps, U1)).toMatchObject({ ok: true, delivered: 1 });
		expect(sent).toHaveLength(1);
	});

	it('forgets tests older than an hour, and other people\'s', async () => {
		const old = Array.from({ length: TESTS_PER_HOUR }, () => ({ user_id: U1, at: NOW.getTime() - 61 * 60_000 }));
		const theirs = Array.from({ length: TESTS_PER_HOUR }, () => ({ user_id: U2, at: NOW.getTime() - 60_000 }));
		const { deps } = setup(world({ tests: [...old, ...theirs] }), NOW);
		expect(await sendTest(deps, U1)).toMatchObject({ ok: true });
	});

	it('is not counted, and sends nothing, for a student with no devices', async () => {
		const w = world({ subs: [] });
		const { deps, sent } = setup(w, NOW);
		expect(await sendTest(deps, U1)).toEqual({ ok: true, devices: 0, delivered: 0 });
		expect(sent).toHaveLength(0);
		expect(w.tests).toHaveLength(0);
	});

	it('deletes a device that is gone', async () => {
		const w = world();
		const { deps } = setup(w, NOW, () => ({ ok: false, reason: 'gone', status: 404 }));
		await sendTest(deps, U1);
		expect(w.subs).toEqual([]);
	});

	it('is never counted as one of the day\'s nudges', async () => {
		const w = world();
		const { deps } = setup(w, DINNER);
		await sendTest(deps, U1);
		expect(w.log).toEqual([]);
	});
});
