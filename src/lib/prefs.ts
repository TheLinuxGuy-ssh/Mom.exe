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
