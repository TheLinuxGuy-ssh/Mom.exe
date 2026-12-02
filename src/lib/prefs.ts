import { DEFAULT_NUDGE_PREFS, normalizePrefs, type NudgePrefs } from './engine/nudges';

/**
 * Settings that belong to this device rather than to the account: whether this browser may tap the
 * student on the shoulder is a choice about this browser, and it is made in this browser's own
 * permission prompt too, so it lives next to that.
 *
 * Everything is optional on the way in and defaults to off on the way out. She does not start
 * talking unprompted, and nothing stored by an older version can switch her on.
 */

const KEY = 'momexe:prefs';

export interface Prefs {
	nudges: NudgePrefs;
	/**
	 * This device asked the server to send nudges while the app is closed. It is a record of what the
	 * student chose, not of whether it is working: whether it is working is up to the browser's
	 * permission and the server, and `$lib/pwa/push` checks both each time the app starts.
	 */
	push: boolean;
}

export const DEFAULT_PREFS: Prefs = { nudges: DEFAULT_NUDGE_PREFS, push: false };

/** The part of `localStorage` this uses, so a test can hand it anything. */
export interface KV {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

function defaultStore(): KV | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		// reading the property itself throws in some locked-down browsers
		return null;
	}
}

export function loadPrefs(store: KV | null = defaultStore()): Prefs {
	if (!store) return DEFAULT_PREFS;
	try {
		const raw = store.getItem(KEY);
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
		return { nudges: normalizePrefs(parsed?.['nudges']), push: parsed?.['push'] === true };
	} catch {
		return DEFAULT_PREFS;
	}
}

export function savePrefs(prefs: Prefs, store: KV | null = defaultStore()): void {
	if (!store) return;
	try {
		store.setItem(KEY, JSON.stringify({ nudges: normalizePrefs(prefs.nudges), push: prefs.push === true }));
	} catch {
		/* full or blocked: the choice lasts until the page is closed, which is the best that can be done */
	}
}

export function updateNudgePrefs(patch: Partial<NudgePrefs>, store: KV | null = defaultStore()): Prefs {
	const next: Prefs = { ...loadPrefs(store), nudges: { ...loadPrefs(store).nudges, ...patch } };
	savePrefs(next, store);
	return next;
}

/** Records whether this device asked to be nudged while the app is closed, leaving everything else as it was. */
export function updatePush(on: boolean, store: KV | null = defaultStore()): Prefs {
	const next: Prefs = { ...loadPrefs(store), push: on };
	savePrefs(next, store);
	return next;
}

/**
 * The Sunday note, which is the one setting in this file that starts on.
 *
 * Everything above is about letting her reach out, which is why it all starts off. The Sunday note
 * never does: it sits on the dashboard on a Sunday, says up to two good things, and is gone when it is
 * put away. Switching that on for everyone is not the same act as letting an app tap someone on the
 * shoulder, and a feature nobody knows to switch on is a feature nobody has. It is still a switch in
 * settings, and nothing overrides it being off.
 *
 * Kept apart from `Prefs` so that nothing about notifications can touch it, and it cannot touch them.
 */
const WEEKLY_KEY = 'momexe:weekly';

export interface WeeklyPrefs {
	on: boolean;
	/** the week, as its last day, whose note was put away, so it does not come back on a reload */
	dismissed: string | null;
}

export const DEFAULT_WEEKLY: WeeklyPrefs = { on: true, dismissed: null };

export function loadWeekly(store: KV | null = defaultStore()): WeeklyPrefs {
	if (!store) return DEFAULT_WEEKLY;
	try {
		const raw = store.getItem(WEEKLY_KEY);
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown> | null) : null;
		const dismissed = parsed?.['dismissed'];
		return {
			// only a plain false turns it off, so a damaged value falls back to the default rather than guessing
			on: parsed?.['on'] !== false,
			dismissed: typeof dismissed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dismissed) ? dismissed : null
		};
	} catch {
		return DEFAULT_WEEKLY;
	}
}

export function saveWeekly(prefs: WeeklyPrefs, store: KV | null = defaultStore()): void {
	if (!store) return;
	try {
		store.setItem(WEEKLY_KEY, JSON.stringify({ on: prefs.on !== false, dismissed: prefs.dismissed ?? null }));
	} catch {
		/* full or blocked: the choice lasts until the page is closed */
	}
}

export function setWeeklyOn(on: boolean, store: KV | null = defaultStore()): WeeklyPrefs {
	const next: WeeklyPrefs = { ...loadWeekly(store), on };
	saveWeekly(next, store);
	return next;
}

/** Puts this week's note away. Switching it off and on again does not bring it back; the next Sunday does. */
export function dismissWeek(week: string, store: KV | null = defaultStore()): WeeklyPrefs {
	const next: WeeklyPrefs = { ...loadWeekly(store), dismissed: week };
	saveWeekly(next, store);
	return next;
}
