import { dueNudges, type MealFlags, type Nudge, type NudgeBlock, type NudgePrefs } from '../engine/nudges';
import { marksFromFollowups } from '../engine/marks';
import { localDateInTz, nowMinutesInTz } from '../engine/time';
import type { KV } from '../prefs';
import type { Profile, Storage } from '../storage/types';

/**
 * The scheduler that speaks first while the app is open.
 *
 * Everything it touches is handed to it, so the whole thing runs in a test with a fake clock, fake
 * storage and a fake screen. What to say, and when, is decided by `dueNudges`, which is also what
 * the push function will run while the app is closed. This file only decides how often to look, what
 * to read, and how to say it.
 */

/** How often it looks. The windows are twenty to thirty minutes long, so a minute is plenty. */
export const TICK_MS = 60_000;

/**
 * How long what it read stays good. A change the student makes in the app clears it at once, so this
 * only bounds how stale it gets from a change made somewhere else, such as another device.
 */
export const DATA_TTL_MS = 5 * 60_000;

/** The four reads it needs, so a test can supply four functions instead of a whole database. */
export type NudgeSource = Pick<Storage, 'getProfile' | 'getActivePlan' | 'listFollowups' | 'listCheckins'>;

export interface NudgeData {
	profile: Profile;
	/** the local date this was read for: what it is good for, and what the ledger is keyed by */
	date: string;
	blocks: NudgeBlock[];
	marked: string[];
	meals: MealFlags | null;
}

/** What `dueNudges` needs about today, read the way the dashboard reads it. */
export async function loadNudgeData(source: NudgeSource, userId: string, now: Date): Promise<NudgeData | null> {
	const profile = await source.getProfile(userId);
	if (!profile) return null;
	const date = localDateInTz(profile.timezone, now);

	// each read degrades on its own, as the dashboard's do: a plan that will not load must not stop
	// a meal nudge, which needs only the profile and the check-in
	const plan = await source.getActivePlan(userId, date).catch(() => null);
	const rows = plan ? await source.listFollowups(userId, [plan.id]).catch(() => []) : [];
	const checkins = await source.listCheckins(userId, date).catch(() => []);
	const today = checkins.find((c) => c.local_date === date) ?? null;

	return {
		profile,
		date,
		blocks: plan ? plan.output.blocks.map((b) => ({ start: b.start, end: b.end, action: b.action })) : [],
		marked: Object.keys(marksFromFollowups(rows)),
		meals: today?.meals ?? null
	};
}

/** What has already been said today, so the same thing is never said twice, including across tabs. */
export interface Ledger {
	read(userId: string, date: string): string[];
	add(userId: string, date: string, id: string): void;
	remove(userId: string, date: string, id: string): void;
}

/**
 * One entry per user, holding only today. Yesterday's ids are not kept: they could not match, and a
 * ledger that grows forever is a leak with a nice name.
 */
export function storageLedger(store: KV | null): Ledger {
	const keyOf = (userId: string) => `momexe:nudges:sent:${userId}`;

	function read(userId: string, date: string): string[] {
		if (!store) return [];
		try {
			const parsed = JSON.parse(store.getItem(keyOf(userId)) ?? 'null') as { date?: unknown; ids?: unknown } | null;
			if (!parsed || parsed.date !== date || !Array.isArray(parsed.ids)) return [];
			return parsed.ids.filter((x): x is string => typeof x === 'string');
		} catch {
			return [];
		}
	}

	function write(userId: string, date: string, ids: string[]): void {
		try {
			store?.setItem(keyOf(userId), JSON.stringify({ date, ids }));
		} catch {
			/* full or blocked: at worst a nudge is said again, which is better than not working */
		}
	}

	return {
		read,
		add(userId, date, id) {
			const ids = read(userId, date);
			if (!ids.includes(id)) write(userId, date, [...ids, id]);
		},
		remove(userId, date, id) {
			write(
				userId,
				date,
				read(userId, date).filter((x) => x !== id)
			);
		}
	};
}

/** How it is said: a toast when the app is in front of them, a system notification when it is not. */
export type Delivery = 'toast' | 'system';

export interface NudgeDeps {
	source: () => NudgeSource;
	userId: () => string | null;
	prefs: () => NudgePrefs;
	ledger: Ledger;
	now?: () => Date;
	/** whether the page can be seen at all: false for a background tab or a minimised window */
	visible: () => boolean;
	/**
	 * Whether the window has the focus. A page can be visible on a second monitor while the student
	 * works in another window, and a toast there is said to nobody. Left out, it is taken to be true.
	 */
	focused?: () => boolean;
	/** whether a system notification is allowed */
	canNotify: () => boolean;
	/**
	 * True while somebody else is saying this device's nudges: the server, when background push is on.
	 * Two sources for one nudge is one nudge too many, so the page says nothing and reads nothing.
	 * Asked on every look, so it can change at any time, and left out it is taken to be false.
	 */
	standDown?: () => boolean;
	/** says it; true when it was actually said */
	deliver: (nudge: Nudge, how: Delivery) => Promise<boolean>;
}

export interface NudgeRuntime {
	/** looks once, says at most one thing, and returns what it said */
	tick(): Promise<Nudge | null>;
	/** forgets what was read, because something the student just did may have changed the answer */
	invalidate(): void;
}

/** Which way reaches the student now, or null when none does. */
export function howToSay(deps: Pick<NudgeDeps, 'visible' | 'focused' | 'canNotify'>): Delivery | null {
	if (deps.visible()) {
		// in front of them, and they are looking at it: that is where the toast is seen
		if (deps.focused ? deps.focused() : true) return 'toast';
		// on screen but not what they are working in: a notification reaches them there, and a toast
		// is the fallback when one cannot
		return deps.canNotify() ? 'system' : 'toast';
	}
	return deps.canNotify() ? 'system' : null;
}

export function createNudgeRuntime(deps: NudgeDeps): NudgeRuntime {
	let cache: { userId: string; at: number; data: NudgeData } | null = null;
	let running = false;

	async function dataFor(userId: string, now: Date): Promise<NudgeData | null> {
		if (
			cache &&
			cache.userId === userId &&
			now.getTime() - cache.at < DATA_TTL_MS &&
			// the day turned over since it was read: yesterday's plan and marks are no use
			cache.data.date === localDateInTz(cache.data.profile.timezone, now)
		) {
			return cache.data;
		}
		const data = await loadNudgeData(deps.source(), userId, now).catch(() => null);
		cache = data ? { userId, at: now.getTime(), data } : null;
		return data;
	}

	async function tick(): Promise<Nudge | null> {
		// a slow read must not let the next tick start a second one and say everything twice
		if (running) return null;
		running = true;
		try {
			const userId = deps.userId();
			if (!userId) return null;
			// the server has this device, so there is nothing for the page to read or to say
			if (deps.standDown?.()) return null;
			const prefs = deps.prefs();
			// nothing is read at all unless somebody has asked to be nudged
			if (!prefs.meals && !prefs.bedtime) return null;

			const now = deps.now?.() ?? new Date();
			const data = await dataFor(userId, now);
			if (!data) return null;

			const due = dueNudges({
				date: data.date,
				minutes: nowMinutesInTz(data.profile.timezone, now),
				profile: data.profile,
				blocks: data.blocks,
				marked: data.marked,
				meals: data.meals,
				prefs,
				sent: deps.ledger.read(userId, data.date)
			});
			if (due.length === 0) return null;

			// Said where they will see it (see `howToSay`). With nothing to say it with, it is not said,
			// and it is not marked as said either: it stays due until its window passes, so it is still
			// there if they come back to the app in time.
			const how = howToSay(deps);
			if (!how) return null;

			// one a tick. Two at once would be two toasts on top of each other, and the second would
			// hide the first before it could be read
			for (const nudge of due) {
				// another tab may have said it since the read above
				if (deps.ledger.read(userId, data.date).includes(nudge.id)) continue;
				// marked before it is said, so an overlapping tick elsewhere cannot say it as well, and
				// taken back if it could not be said
				deps.ledger.add(userId, data.date, nudge.id);
				let said = false;
				try {
					said = await deps.deliver(nudge, how);
				} catch {
					said = false;
				}
				if (said) return nudge;
				deps.ledger.remove(userId, data.date, nudge.id);
			}
			return null;
		} finally {
			running = false;
		}
	}

	return {
		tick,
		invalidate() {
			cache = null;
		}
	};
}
