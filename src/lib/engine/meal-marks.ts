/**
 * A meal task she ticks is a meal she has told us about, so it goes in the day's meals as well as
 * on the plan.
 *
 * Two records were being kept apart. Ticking "did it" on a block saved a follow-up row ("this block
 * was done") and nothing else, while everything that draws or reasons about meals reads the day's
 * check-in: the strip under the plan, the seven-day grid, "mom read:", the nudges, the weekly note.
 * A student who ticked breakfast saw "bfast ?" underneath it, as if the app had not heard.
 *
 * What a tick says, and what it does not:
 *   - done on a meal task is a meal eaten. Done on a snack task is a snack eaten.
 *   - skip says nothing about the meal. It is as likely to mean "not following this suggestion" as
 *     "did not eat", and a day the check-in calls skipped is something she then acts on, so the
 *     skip stays a follow-up row (which already feeds how often she is followed) and the meal stays
 *     unknown. Missing is unknown, never zero.
 *
 * Which meal a block is comes from the student's own meal windows (the same ones the nudges use),
 * not from the words a model happened to write: the block that starts inside the lunch window is
 * lunch. A block just outside every window is read as the nearest one, and one far from all of
 * them is not guessed at.
 *
 * Pure, apart from `recordMealsEaten`, which is the one read-then-write and takes its storage as an
 * argument so a test can hand it the real local one.
 */

import type { Checkin, CheckinInput, Meals, MessTimings, PlanBlock, Storage } from '../storage/types';

export type MealKey = keyof Meals;

/**
 * How far outside every meal window a block may start and still be read as the nearest meal. A
 * late lunch is still lunch. A block at five in the evening, hours from both lunch and dinner, is
 * not worth a guess, and a meal she did not say anything about stays unknown.
 */
export const WINDOW_SLACK_MIN = 120;

const WINDOWS: readonly { key: MealKey; mess: keyof MessTimings }[] = [
	{ key: 'b', mess: 'breakfast' },
	{ key: 'l', mess: 'lunch' },
	{ key: 'd', mess: 'dinner' }
];

/** the order the strip and the grid draw them in, so a list of keys is always the same list */
const ORDER: readonly MealKey[] = ['b', 'l', 's', 'd'];

function toMin(s: unknown): number | null {
	if (typeof s !== 'string') return null;
	const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
	if (!m) return null;
	const h = Number(m[1]);
	const mm = Number(m[2]);
	return h > 23 || mm > 59 ? null : h * 60 + mm;
}

/** "HH:MM-HH:MM" as minutes since midnight, or null for anything else. A window may wrap midnight. */
function parseWindow(s: unknown): [number, number] | null {
	if (typeof s !== 'string') return null;
	const parts = s.split('-');
	if (parts.length !== 2) return null;
	const a = toMin(parts[0]);
	const b = toMin(parts[1]);
	return a === null || b === null || a === b ? null : [a, b];
}

/** minutes from `from` forward to `to` on a clock that wraps at midnight, 0 to 1439 */
function forward(from: number, to: number): number {
	return (((to - from) % 1440) + 1440) % 1440;
}

/**
 * Which meal a plan block is, or null when it is not one or cannot be told.
 *
 * `snack` is a snack. `eat_meal` is the meal whose window its start falls in. Outside every window
 * it is the nearest one, if that is within `WINDOW_SLACK_MIN`; where windows overlap, the one
 * whose middle is closest wins.
 */
export function mealKeyOf(
	block: Pick<PlanBlock, 'start' | 'action'>,
	mess: Partial<MessTimings> | null | undefined
): MealKey | null {
	if (block.action === 'snack') return 's';
	if (block.action !== 'eat_meal' || !mess) return null;
	const at = toMin(block.start);
	if (at === null) return null;

	let best: { key: MealKey; outside: number; middle: number } | null = null;
	for (const { key, mess: name } of WINDOWS) {
		const win = parseWindow(mess[name]);
		if (!win) continue;
		const [opens, shuts] = win;
		const span = forward(opens, shuts);
		const into = forward(opens, at);
		// 0 inside the window, else the shorter way round to one of its edges
		const outside = into < span ? 0 : Math.min(forward(at, opens), forward(shuts, at));
		const toMiddle = forward((opens + Math.floor(span / 2)) % 1440, at);
		const middle = Math.min(toMiddle, 1440 - toMiddle);
		if (!best || outside < best.outside || (outside === best.outside && middle < best.middle)) {
			best = { key, outside, middle };
		}
	}
	return best && best.outside <= WINDOW_SLACK_MIN ? best.key : null;
}

/**
 * The meals the marks on a plan say were eaten: every meal or snack block marked done, once each,
 * in the order the day runs.
 */
export function mealsOwedByMarks(
	blocks: readonly Pick<PlanBlock, 'start' | 'end' | 'action'>[],
	marks: Readonly<Record<string, 'yes' | 'no'>>,
	mess: Partial<MessTimings> | null | undefined
): MealKey[] {
	const owed = new Set<MealKey>();
	for (const b of blocks) {
		if (marks[`${b.start}-${b.end}`] !== 'yes') continue;
		const key = mealKeyOf(b, mess);
		if (key) owed.add(key);
	}
	return ORDER.filter((k) => owed.has(k));
}

/**
 * `overwrite`: what she has just ticked wins over what is there, a "missed" included, because she
 * has just said otherwise.
 * `unknown`: only meals nobody has said anything about. Used to catch up ticks made before a tick
 * recorded its meal, where a meal she has since marked missed, or told about, must stay as she left it.
 */
export type FillMode = 'overwrite' | 'unknown';

/**
 * The day's row with these meals eaten, or null when it already says so and there is nothing to
 * write. Everything else on the row is carried over as it was: this is an upsert of the whole row,
 * and a row of nulls would wipe the night's sleep.
 *
 * With no row yet one is made, from the tick alone and with `source: 'followup'`, which is what
 * that source was kept in the schema for.
 */
export function rowWithMealsEaten(
	base: Checkin | null,
	localDate: string,
	keys: readonly MealKey[],
	mode: FillMode = 'overwrite'
): CheckinInput | null {
	const meals: Meals = { b: null, l: null, s: null, d: null, ...(base?.meals ?? {}) };
	let changed = false;
	for (const key of keys) {
		if (meals[key] === true) continue;
		if (mode === 'unknown' && meals[key] === false) continue;
		meals[key] = true;
		changed = true;
	}
	if (!changed) return null;

	if (base) {
		const { id: _id, user_id: _user, created_at: _at, ...rest } = base;
		return { ...rest, meals };
	}
	return {
		local_date: localDate,
		quick: null,
		sleep_hours: null,
		slept_at: null,
		woke_at: null,
		meals,
		mood: null,
		notes: null,
		source: 'followup'
	};
}

export interface MealDeps {
	storage: Pick<Storage, 'listCheckins' | 'upsertCheckin'>;
	userId: string;
}

/**
 * Writes these meals into the day's check-in and returns the row as saved, or null when there was
 * nothing to write.
 *
 * It reads the row from storage rather than trusting what the page last drew, because a write
 * built from a stale copy would put the older meals back. Two of these running at once would still
 * race each other, so the caller runs them through `inTurn()`.
 */
export async function recordMealsEaten(
	deps: MealDeps,
	localDate: string,
	keys: readonly MealKey[],
	mode: FillMode = 'overwrite'
): Promise<Checkin | null> {
	if (keys.length === 0) return null;
	const rows = await deps.storage.listCheckins(deps.userId, localDate);
	const base = rows.find((c) => c.local_date === localDate) ?? null;
	const row = rowWithMealsEaten(base, localDate, keys, mode);
	return row ? deps.storage.upsertCheckin(deps.userId, row) : null;
}

/**
 * A queue of one. Jobs run in the order they were handed in, each starting only when the one before
 * has finished, and a job that fails does not stop the ones after it.
 *
 * Two ticks a moment apart each read the day's row and write it back; without this the second
 * would read the row before the first had written, and put the first one's meal back to unknown.
 */
export function inTurn(): <T>(job: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(job: () => Promise<T>): Promise<T> => {
		// `tail` never rejects (a failure is swallowed below, for the queue's sake only), so every job
		// starts once the one before it has settled, however that went
		const run = tail.then(job);
		tail = run.catch(() => undefined);
		return run;
	};
}
