import {
	NUDGE_TEST_LINE,
	NUDGE_TITLE,
	dueNudges,
	localClock,
	normalizePrefs,
	type MealFlags,
	type Nudge,
	type NudgeBlock,
	type NudgePrefs,
	type NudgeProfile
} from '../_shared/nudges.ts';
import { marksFromFollowups } from '../_shared/marks.ts';
import type { SendOptions, SendOutcome, WebPushSubscription } from '../_shared/webpush.ts';

/**
 * What one run of the push function does, written against two things handed to it: a database and a
 * sender. The handler wires in PostgREST and the real push services; the tests wire in a few arrays
 * and a function, which is what makes every rule below checkable without a network.
 *
 * What to say, and when, is not decided here. That is `dueNudges`, the same file the browser runs
 * while the app is open (`_shared/nudges.ts`, copied by `npm run sync-edge`). This file only reads
 * what it needs, makes sure each thing is said once, and says it.
 *
 * The order is what keeps it from saying anything twice:
 *
 *   1. work out, per student, what is due now, from the same inputs the browser reads
 *   2. CLAIM each nudge by inserting its row in `nudge_log`. The unique key makes that insert the
 *      lock, so two runs that overlap cannot both get it
 *   3. send it, to every device of theirs that asked for that kind
 *   4. delete subscriptions the push service says are gone
 *   5. if it reached nobody and the reason was one that passes (the service was busy), give the
 *      claim back so the next minute can try. If it reached one device it stays claimed: a second
 *      try for the other would say it twice to the first
 *
 * A run that dies between 2 and 3 loses that nudge, once. That is chosen: a nudge a few minutes
 * late is noise, and one said twice is worse than one not said.
 */

// ---- what it reads and writes -----------------------------------------------------------------

export interface SubscriptionRow {
	id: string;
	user_id: string;
	endpoint: string;
	p256dh: string;
	auth_secret: string;
	prefs: unknown;
}

export interface ProfileRow {
	id: string;
	timezone: unknown;
	target_bed: unknown;
	target_wake: unknown;
	mess: unknown;
}

export interface CheckinRow {
	user_id: string;
	local_date: string;
	meals: unknown;
}

/** The newest plan for one student on one of their days. `blocks` is the plan's own list, unread. */
export interface PlanRow {
	id: string;
	user_id: string;
	local_date: string;
	blocks: unknown;
}

export interface FollowupDbRow {
	plan_id: string;
	block_ref: string;
	followed: string;
}

export interface SentRow {
	user_id: string;
	local_date: string;
	nudge_id: string;
}

export interface Db {
	/** every stored subscription */
	subscriptions(): Promise<SubscriptionRow[]>;
	/** one student's */
	subscriptionsFor(userId: string): Promise<SubscriptionRow[]>;
	profiles(userIds: readonly string[]): Promise<ProfileRow[]>;
	checkins(userIds: readonly string[], dates: readonly string[]): Promise<CheckinRow[]>;
	/** the newest plan per student per date, among those asked for */
	latestPlans(userIds: readonly string[], dates: readonly string[]): Promise<PlanRow[]>;
	/** newest first, which is the order `marksFromFollowups` reads them in */
	followups(planIds: readonly string[]): Promise<FollowupDbRow[]>;
	sent(userIds: readonly string[], dates: readonly string[]): Promise<SentRow[]>;
	/** true if this call took the nudge, false if it was already taken */
	claim(userId: string, date: string, nudgeId: string): Promise<boolean>;
	release(userId: string, date: string, nudgeId: string): Promise<void>;
	dropSubscriptions(ids: readonly string[]): Promise<void>;
	/** how many tests this student has asked for since an instant */
	testsSince(userId: string, sinceIso: string): Promise<number>;
	logTest(userId: string, date: string): Promise<void>;
}

export type Send = (subscription: WebPushSubscription, payload: string, options: SendOptions) => Promise<SendOutcome>;

export interface Deps {
	db: Db;
	send: Send;
	now: () => Date;
	/** for the operator: counts and reasons, never an endpoint, a key or a note */
	log?: (message: string, data?: Record<string, unknown>) => void;
}

// ---- limits -----------------------------------------------------------------------------------

/** Students read per batch of queries. Bounds the length of an address and the size of an answer. */
export const CHUNK = 50;

/**
 * The most students one run will look at. Sized for a few hundred and given a ceiling so a flood of
 * sign-ups cannot make one run outlast the minute. The rest are named in the log, not silently lost.
 */
export const MAX_USERS = 2000;

/**
 * How long a push service may hold a nudge for a device that is off. A nudge is for a few minutes, so
 * one that turns up after ten is an old reminder, and the in-app scheduler drops those for the same reason.
 */
export const NUDGE_TTL_SECONDS = 10 * 60;

/** A test is not time sensitive, but a minute is as long as anyone waits for one. */
export const TEST_TTL_SECONDS = 60;

/** "send me a test" is for checking it works. This many an hour is plenty for that. */
export const TESTS_PER_HOUR = 5;

export const TEST_ID_PREFIX = 'test:';

// ---- the message the service worker shows -----------------------------------------------------

/**
 * What goes over the wire. `src/lib/pwa/push-payload.ts` reads it on the other side; a test builds
 * one here and reads it there, so the two cannot drift apart unnoticed.
 */
export interface PushMessage {
	title: string;
	body: string;
	/** where tapping it goes, on this site */
	url: string;
	/** a notification with the same tag replaces the last one, so the same nudge never stacks */
	tag: string;
}

export function messageFor(nudge: Nudge): PushMessage {
	return { title: nudge.title, body: nudge.body, url: nudge.url, tag: nudge.id };
}

// ---- reading rows that came from outside this file --------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function toProfile(row: ProfileRow): NudgeProfile {
	const mess = isRecord(row.mess) ? row.mess : {};
	return {
		target_bed: text(row.target_bed),
		target_wake: text(row.target_wake),
		mess: { breakfast: text(mess['breakfast']), lunch: text(mess['lunch']), dinner: text(mess['dinner']) }
	};
}

function toBlocks(raw: unknown): NudgeBlock[] {
	if (!Array.isArray(raw)) return [];
	const out: NudgeBlock[] = [];
	for (const b of raw) {
		if (isRecord(b) && typeof b['start'] === 'string' && typeof b['end'] === 'string' && typeof b['action'] === 'string') {
			out.push({ start: b['start'], end: b['end'], action: b['action'] });
		}
	}
	return out;
}

function toMeals(raw: unknown): MealFlags | null {
	if (!isRecord(raw)) return null;
	const flag = (v: unknown): boolean | null => (v === true ? true : v === false ? false : null);
	return { b: flag(raw['b']), l: flag(raw['l']), s: flag(raw['s']), d: flag(raw['d']) };
}

interface Target {
	id: string;
	subscription: WebPushSubscription;
	prefs: NudgePrefs;
}

function targetOf(row: SubscriptionRow): Target | null {
	if (!row || ![row.id, row.user_id, row.endpoint, row.p256dh, row.auth_secret].every((v) => typeof v === 'string')) return null;
	return {
		id: row.id,
		subscription: { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth_secret },
		prefs: normalizePrefs(row.prefs)
	};
}

// ---- sending ----------------------------------------------------------------------------------

async function sendSafely(deps: Deps, to: WebPushSubscription, payload: string, options: SendOptions): Promise<SendOutcome> {
	try {
		return await deps.send(to, payload, options);
	} catch (e) {
		// the real sender never throws; a stand-in might, and one device must not stop the rest
		return { ok: false, reason: 'unavailable', status: null, detail: messageOf(e) };
	}
}

interface Tally {
	delivered: number;
	/** not delivered, and not because the subscription is gone */
	failed: number;
	/** whether any failure was one that passes, so a later try could work */
	transient: boolean;
	/** the subscriptions the push service says are no more, or that could never work */
	gone: string[];
}

async function sendToAll(deps: Deps, targets: Target[], payload: string, options: SendOptions): Promise<Tally> {
	const outcomes = await Promise.all(targets.map(async (t) => ({ t, outcome: await sendSafely(deps, t.subscription, payload, options) })));
	const tally: Tally = { delivered: 0, failed: 0, transient: false, gone: [] };
	for (const { t, outcome } of outcomes) {
		if (outcome.ok) tally.delivered++;
		else if (outcome.reason === 'gone' || outcome.reason === 'invalid') tally.gone.push(t.id);
		else {
			tally.failed++;
			if (outcome.reason === 'throttled' || outcome.reason === 'unavailable') tally.transient = true;
		}
	}
	return tally;
}

async function dropGone(deps: Deps, ids: string[]): Promise<number> {
	if (ids.length === 0) return 0;
	try {
		await deps.db.dropSubscriptions(ids);
		return ids.length;
	} catch (e) {
		deps.log?.('could not delete dead subscriptions', { message: messageOf(e) });
		return 0;
	}
}

// ---- one run ----------------------------------------------------------------------------------

export interface Report {
	/** rows read */
	subscriptions: number;
	/** students with at least one kind switched on, who were looked at */
	users: number;
	/** nudges that came due */
	due: number;
	/** nudges that reached at least one device */
	sent: number;
	/** deliveries, one per device */
	delivered: number;
	/** subscriptions deleted because they are gone */
	dropped: number;
	/** nudges given back for the next minute, because nothing got through and trying again could help */
	retrying: number;
	/** deliveries that did not arrive, whatever the reason, apart from a subscription being gone */
	failed: number;
	/** students with no profile yet, so nothing to work out a day from */
	skipped: number;
	/** students or batches something threw for */
	errors: number;
}

export const emptyReport = (): Report => ({
	subscriptions: 0,
	users: 0,
	due: 0,
	sent: 0,
	delivered: 0,
	dropped: 0,
	retrying: 0,
	failed: 0,
	skipped: 0,
	errors: 0
});

const key = (userId: string, date: string) => `${userId}|${date}`;

export async function runNudges(deps: Deps): Promise<Report> {
	const report = emptyReport();
	const rows = await deps.db.subscriptions();
	report.subscriptions = rows.length;

	// only students who have asked to hear something on at least one device. Most rows are off, and
	// they cost nothing past this point
	const targetsByUser = new Map<string, Target[]>();
	for (const row of rows) {
		const target = targetOf(row);
		if (!target || (!target.prefs.meals && !target.prefs.bedtime)) continue;
		const list = targetsByUser.get(row.user_id) ?? [];
		list.push(target);
		targetsByUser.set(row.user_id, list);
	}

	let userIds = [...targetsByUser.keys()];
	if (userIds.length > MAX_USERS) {
		deps.log?.('more students than one run looks at; the rest wait', { students: userIds.length, ceiling: MAX_USERS });
		userIds = userIds.slice(0, MAX_USERS);
	}
	report.users = userIds.length;

	for (let i = 0; i < userIds.length; i += CHUNK) {
		const ids = userIds.slice(i, i + CHUNK);
		try {
			await runBatch(deps, ids, targetsByUser, report);
		} catch (e) {
			report.errors += ids.length;
			deps.log?.('a batch could not be read', { message: messageOf(e) });
		}
	}
	return report;
}

async function runBatch(deps: Deps, ids: string[], targetsByUser: Map<string, Target[]>, report: Report): Promise<void> {
	const now = deps.now();
	const profiles = new Map((await deps.db.profiles(ids)).map((p) => [p.id, p]));

	// each student's own date and minute. A batch holds students in different zones, so it holds up to
	// three different dates
	const clocks = new Map<string, { date: string; minutes: number }>();
	for (const id of ids) {
		const profile = profiles.get(id);
		if (!profile) {
			report.skipped++;
			continue;
		}
		clocks.set(id, localClock(profile.timezone, now));
	}
	const known = [...clocks.keys()];
	if (known.length === 0) return;
	const dates = [...new Set([...clocks.values()].map((c) => c.date))];

	const [checkins, plans, sentRows] = await Promise.all([
		deps.db.checkins(known, dates),
		deps.db.latestPlans(known, dates),
		deps.db.sent(known, dates)
	]);
	const followups = plans.length ? await deps.db.followups(plans.map((p) => p.id)) : [];

	const checkinOf = new Map(checkins.map((c) => [key(c.user_id, c.local_date), c]));
	const planOf = new Map<string, PlanRow>();
	for (const p of plans) if (!planOf.has(key(p.user_id, p.local_date))) planOf.set(key(p.user_id, p.local_date), p);
	const followupsOf = new Map<string, FollowupDbRow[]>();
	for (const f of followups) {
		const list = followupsOf.get(f.plan_id) ?? [];
		list.push(f);
		followupsOf.set(f.plan_id, list);
	}
	const sentOf = new Map<string, string[]>();
	for (const s of sentRows) {
		// a test is not a nudge. Counting it would spend the day's five on somebody checking the plumbing
		if (s.nudge_id.startsWith(TEST_ID_PREFIX)) continue;
		const list = sentOf.get(key(s.user_id, s.local_date)) ?? [];
		list.push(s.nudge_id);
		sentOf.set(key(s.user_id, s.local_date), list);
	}

	for (const id of known) {
		const clock = clocks.get(id)!;
		const targets = targetsByUser.get(id)!;
		try {
			const plan = planOf.get(key(id, clock.date));
			const marks = plan ? marksFromFollowups(followupsOf.get(plan.id) ?? []) : {};
			const due = dueNudges({
				date: clock.date,
				minutes: clock.minutes,
				profile: toProfile(profiles.get(id)!),
				blocks: toBlocks(plan?.blocks),
				marked: Object.keys(marks),
				meals: toMeals(checkinOf.get(key(id, clock.date))?.meals),
				// the union over their devices, so one that wants meals and one that wants bedtime both get
				// theirs. Which device gets which is decided per nudge below
				prefs: { meals: targets.some((t) => t.prefs.meals), bedtime: targets.some((t) => t.prefs.bedtime) },
				sent: sentOf.get(key(id, clock.date)) ?? []
			});
			report.due += due.length;

			const dead = new Set<string>();
			for (const nudge of due) await deliver(deps, id, clock.date, nudge, targets, dead, report);
		} catch (e) {
			report.errors++;
			deps.log?.('a student could not be looked after', { userId: id, message: messageOf(e) });
		}
	}
}

async function deliver(
	deps: Deps,
	userId: string,
	date: string,
	nudge: Nudge,
	targets: Target[],
	dead: Set<string>,
	report: Report
): Promise<void> {
	const wants = nudge.kind === 'meal' ? 'meals' : 'bedtime';
	const to = targets.filter((t) => t.prefs[wants] && !dead.has(t.id));
	// nothing to send it to: leave it unclaimed rather than spend it
	if (to.length === 0) return;

	// the lock. If somebody else holds it, it is theirs to say
	if (!(await deps.db.claim(userId, date, nudge.id))) return;

	const tally = await sendToAll(deps, to, JSON.stringify(messageFor(nudge)), { ttl: NUDGE_TTL_SECONDS, urgency: 'high' });
	for (const id of tally.gone) dead.add(id);
	report.delivered += tally.delivered;
	report.failed += tally.failed;
	report.dropped += await dropGone(deps, tally.gone);

	if (tally.delivered > 0) {
		report.sent++;
	} else if (tally.transient) {
		// it reached nobody and it may be only a bad minute. Give it back, so the next minute tries
		// again for as long as the window lasts
		try {
			await deps.db.release(userId, date, nudge.id);
			report.retrying++;
		} catch (e) {
			deps.log?.('could not give a nudge back', { message: messageOf(e) });
		}
	}
}

// ---- "send me a test" -------------------------------------------------------------------------

export type TestResult = { ok: true; devices: number; delivered: number } | { ok: false; reason: 'limited' };

/**
 * Sends the test line to every device a student has, whatever those devices asked to hear: it is
 * their own check that it works, not a nudge. Counted in the log so it cannot be asked for in a loop.
 */
export async function sendTest(deps: Deps, userId: string): Promise<TestResult> {
	const now = deps.now();
	const since = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
	if ((await deps.db.testsSince(userId, since)) >= TESTS_PER_HOUR) return { ok: false, reason: 'limited' };

	const targets: Target[] = [];
	for (const row of await deps.db.subscriptionsFor(userId)) {
		const target = targetOf(row);
		if (target) targets.push(target);
	}
	if (targets.length === 0) return { ok: true, devices: 0, delivered: 0 };

	// counted before it is sent, so a send that fails still counts
	await deps.db.logTest(userId, now.toISOString().slice(0, 10));
	const message: PushMessage = { title: NUDGE_TITLE, body: NUDGE_TEST_LINE, url: '/settings', tag: 'test' };
	const tally = await sendToAll(deps, targets, JSON.stringify(message), { ttl: TEST_TTL_SECONDS, urgency: 'high' });
	await dropGone(deps, tally.gone);
	return { ok: true, devices: targets.length, delivered: tally.delivered };
}
