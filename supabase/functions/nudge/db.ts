import { isUuid } from '../_shared/policy.ts';
import type {
	CheckinRow,
	Db,
	FollowupDbRow,
	PlanRow,
	ProfileRow,
	SentRow,
	SubscriptionRow
} from './run.ts';

/**
 * `Db` over PostgREST, as the service role.
 *
 * The service role is the only way to read other people's rows, which a function that looks after
 * everyone's nudges has to do, so what goes into a request is held to a narrow shape: ids are
 * checked to be uuids, dates to be dates, and nudge ids to be the ones `nudgeId` makes. Nothing a
 * student typed is ever put into a query. Every list is read a page at a time, because PostgREST
 * answers at most a thousand rows however many were asked for.
 */

export interface DbEnv {
	url: string;
	serviceKey: string;
	fetch: typeof fetch;
}

const PAGE = 1000;
const MAX_PAGES = 100;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** what `nudgeId` makes, and nothing else: "2026-03-10:meal:b", "2026-03-10:wind_down" */
const NUDGE_ID = /^\d{4}-\d{2}-\d{2}:(?:meal:[bld]|wind_down)$/;

function uuid(value: string): string {
	if (!isUuid(value)) throw new Error('refusing to query with something that is not an id');
	return value;
}

function uuids(values: readonly string[]): string {
	return `in.(${values.map(uuid).join(',')})`;
}

function dates(values: readonly string[]): string {
	for (const v of values) if (!DATE.test(v)) throw new Error('refusing to query with something that is not a date');
	return `in.(${values.join(',')})`;
}

function date(value: string): string {
	if (!DATE.test(value)) throw new Error('refusing to query with something that is not a date');
	return value;
}

export function createDb(env: DbEnv): Db {
	const rest = (path: string, init: RequestInit = {}) =>
		env.fetch(`${env.url}/rest/v1/${path}`, {
			...init,
			headers: {
				apikey: env.serviceKey,
				Authorization: `Bearer ${env.serviceKey}`,
				'Content-Type': 'application/json',
				...(init.headers ?? {})
			}
		});

	async function check(res: Response, what: string): Promise<void> {
		if (res.ok) return;
		throw new Error(`${what} failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
	}

	/** every row of a query, a page at a time. The query must say how to order, so pages do not overlap. */
	async function all<T>(path: string, what: string): Promise<T[]> {
		const rows: T[] = [];
		for (let page = 0; page < MAX_PAGES; page++) {
			const res = await rest(`${path}&limit=${PAGE}&offset=${page * PAGE}`);
			await check(res, what);
			const body: unknown = await res.json();
			if (!Array.isArray(body)) throw new Error(`${what} gave something that is not a list`);
			rows.push(...(body as T[]));
			if (body.length < PAGE) return rows;
		}
		throw new Error(`${what} gave more rows than anything here should have`);
	}

	const SUBSCRIPTION_COLUMNS = 'id,user_id,endpoint,p256dh,auth_secret,prefs';

	// every method is `async`, even where it only returns another promise, so that a value refused by
	// the checks above comes back as a rejection like any other failure and never as a throw before the
	// caller has a promise to catch it on

	return {
		subscriptions: () => all<SubscriptionRow>(`push_subscriptions?select=${SUBSCRIPTION_COLUMNS}&order=id.asc`, 'reading subscriptions'),

		subscriptionsFor: async (userId) =>
			all<SubscriptionRow>(`push_subscriptions?select=${SUBSCRIPTION_COLUMNS}&user_id=eq.${uuid(userId)}&order=id.asc`, 'reading subscriptions'),

		profiles: async (userIds) =>
			userIds.length === 0
				? []
				: all<ProfileRow>(`profiles?select=id,timezone,target_bed,target_wake,mess&id=${uuids(userIds)}&order=id.asc`, 'reading profiles'),

		checkins: async (userIds, days) =>
			userIds.length === 0 || days.length === 0
				? []
				: all<CheckinRow>(
						`checkins?select=user_id,local_date,meals&user_id=${uuids(userIds)}&local_date=${dates(days)}&order=id.asc`,
						'reading check-ins'
					),

		async latestPlans(userIds, days) {
			if (userIds.length === 0 || days.length === 0) return [];
			// the newest plan per student per day, which is what the dashboard shows. Found from the small
			// columns first, so that only the plans that matter have their (large) body fetched
			const heads = await all<{ id: string; user_id: string; local_date: string }>(
				`plans?select=id,user_id,local_date&user_id=${uuids(userIds)}&local_date=${dates(days)}&order=created_at.desc,id.desc`,
				'reading plans'
			);
			const newest = new Map<string, { id: string; user_id: string; local_date: string }>();
			for (const h of heads) if (!newest.has(`${h.user_id}|${h.local_date}`)) newest.set(`${h.user_id}|${h.local_date}`, h);
			if (newest.size === 0) return [];

			const bodies = await all<{ id: string; output: unknown }>(
				`plans?select=id,output&id=${uuids([...newest.values()].map((h) => h.id))}&order=id.asc`,
				'reading plan blocks'
			);
			const outputOf = new Map(bodies.map((b) => [b.id, b.output] as const));
			const result: PlanRow[] = [];
			for (const h of newest.values()) {
				const output = outputOf.get(h.id);
				const blocks = typeof output === 'object' && output !== null ? (output as { blocks?: unknown }).blocks : undefined;
				result.push({ id: h.id, user_id: h.user_id, local_date: h.local_date, blocks });
			}
			return result;
		},

		followups: async (planIds) =>
			planIds.length === 0
				? []
				: all<FollowupDbRow>(
						`followups?select=plan_id,block_ref,followed&plan_id=${uuids(planIds)}&order=created_at.desc,id.desc`,
						'reading follow-ups'
					),

		sent: async (userIds, days) =>
			userIds.length === 0 || days.length === 0
				? []
				: all<SentRow>(
						`nudge_log?select=user_id,local_date,nudge_id&user_id=${uuids(userIds)}&local_date=${dates(days)}&nudge_id=not.like.test:*&order=id.asc`,
						'reading the send log'
					),

		async claim(userId, day, nudgeId) {
			if (!NUDGE_ID.test(nudgeId)) throw new Error('refusing to claim something that is not a nudge');
			const res = await rest('nudge_log', {
				method: 'POST',
				headers: { Prefer: 'return=minimal' },
				body: JSON.stringify({ user_id: uuid(userId), local_date: date(day), nudge_id: nudgeId })
			});
			// the unique key on (user, day, nudge) is the lock: a second insert of the same thing is a
			// conflict, and that is how a run learns somebody else has it
			if (res.status === 409) {
				await res.text().catch(() => '');
				return false;
			}
			await check(res, 'claiming a nudge');
			return true;
		},

		async release(userId, day, nudgeId) {
			if (!NUDGE_ID.test(nudgeId)) throw new Error('refusing to release something that is not a nudge');
			await check(
				await rest(`nudge_log?user_id=eq.${uuid(userId)}&local_date=eq.${date(day)}&nudge_id=eq.${encodeURIComponent(nudgeId)}`, {
					method: 'DELETE',
					headers: { Prefer: 'return=minimal' }
				}),
				'giving a nudge back'
			);
		},

		async dropSubscriptions(ids) {
			if (ids.length === 0) return;
			await check(
				await rest(`push_subscriptions?id=${uuids(ids)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }),
				'deleting subscriptions'
			);
		},

		async testsSince(userId, sinceIso) {
			const since = new Date(sinceIso);
			if (Number.isNaN(since.getTime())) throw new Error('refusing to query with something that is not a time');
			const rows = await all<{ id: string }>(
				`nudge_log?select=id&user_id=eq.${uuid(userId)}&nudge_id=like.test:*&created_at=gte.${encodeURIComponent(since.toISOString())}&order=id.asc`,
				'counting tests'
			);
			return rows.length;
		},

		async logTest(userId, day) {
			await check(
				await rest('nudge_log', {
					method: 'POST',
					headers: { Prefer: 'return=minimal' },
					body: JSON.stringify({ user_id: uuid(userId), local_date: date(day), nudge_id: `test:${crypto.randomUUID()}` })
				}),
				'logging a test'
			);
		}
	};
}
