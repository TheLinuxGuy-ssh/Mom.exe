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
}

export const DEFAULT_PREFS: Prefs = { nudges: DEFAULT_NUDGE_PREFS };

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
		return { nudges: normalizePrefs(parsed?.['nudges']) };
	} catch {
		return DEFAULT_PREFS;
	}
}

export function savePrefs(prefs: Prefs, store: KV | null = defaultStore()): void {
	if (!store) return;
	try {
		store.setItem(KEY, JSON.stringify({ nudges: normalizePrefs(prefs.nudges) }));
	} catch {
		/* full or blocked: the choice lasts until the page is closed, which is the best that can be done */
	}
}

export function updateNudgePrefs(patch: Partial<NudgePrefs>, store: KV | null = defaultStore()): Prefs {
	const next: Prefs = { ...loadPrefs(store), nudges: { ...loadPrefs(store).nudges, ...patch } };
	savePrefs(next, store);
	return next;
}
