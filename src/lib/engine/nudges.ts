/**
 * When mom speaks first, and what she says.
 *
 * Everything else in the app waits to be asked. This is the one place it does not, so the rules are
 * strict about how little it says:
 *
 *   - two kinds, and only two: a meal nudge before a food window shuts (the onboarding promises
 *     exactly this) and a wind-down nudge at the start of the evening. Nothing else is ever sent.
 *   - nothing about anything already dealt with: a meal she has been told about, in either
 *     direction, is never mentioned, and neither is a block that has been marked done or skipped.
 *   - never while the student is meant to be asleep.
 *   - at most five a day, and the same one is never said twice.
 *   - nothing late: a nudge is for a few minutes, and after that it is not sent at all rather than
 *     arriving as an old reminder.
 *   - nothing that counts, scolds or compares. Every line is a fixed one in her voice, checked in
 *     the tests with the same filter her model replies go through, for the reason the cat's are:
 *     tone matters more than variety.
 *
 * Pure and import-free on purpose. The browser's scheduler decides what to say while the app is
 * open, and the push function decides it while it is closed, and they must decide the same thing, so
 * `npm run sync-edge` copies this file verbatim into `supabase/functions/_shared/`. That is also why
 * it carries its own small time helpers rather than borrowing them.
 */

export const NUDGE_TITLE = 'Mom.exe';

/** The most a day ever holds, whatever else is added later. */
export const MAX_NUDGES_PER_DAY = 5;

/** A meal nudge goes out this long before its window shuts, so there is still time to act on it. */
export const MEAL_LEAD_MIN = 30;

/** How long after wind-down starts it is still worth saying. Past this it is noise. */
export const WIND_DOWN_GRACE_MIN = 20;

/** With no plan to say otherwise, wind-down starts this long before target bed. */
export const DEFAULT_WIND_DOWN_MIN = 45;

export type NudgeKind = 'meal' | 'wind_down';
export type MealSlot = 'b' | 'l' | 'd';

export interface NudgePrefs {
	/** a nudge before a food window shuts */
	meals: boolean;
	/** a nudge when it is time to wind down */
	bedtime: boolean;
}

/** Off until somebody turns them on: she does not start talking unprompted. */
export const DEFAULT_NUDGE_PREFS: NudgePrefs = { meals: false, bedtime: false };

/** Reads prefs from anywhere (localStorage, a database column), tolerating anything. */
export function normalizePrefs(raw: unknown): NudgePrefs {
	const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	return {
		meals: o['meals'] === true,
		bedtime: o['bedtime'] === true
	};
}

export interface NudgeBlock {
	start: string;
	end: string;
	action: string;
}

export interface NudgeProfile {
	target_bed: string;
	target_wake: string;
	mess: { breakfast: string; lunch: string; dinner: string };
}

export interface MealFlags {
	b?: boolean | null;
	l?: boolean | null;
	s?: boolean | null;
	d?: boolean | null;
}

export interface NudgeInput {
	/** the student's local date, "YYYY-MM-DD" */
	date: string;
	/** minutes since their local midnight */
	minutes: number;
	profile: NudgeProfile;
	/** today's plan, or nothing when there is none */
	blocks: readonly NudgeBlock[];
	/** blocks marked done or skipped, as "HH:MM-HH:MM" */
	marked: readonly string[];
	/** what today's check-in says about meals: true ate, false skipped, null or absent unknown */
	meals: MealFlags | null;
	prefs: NudgePrefs;
	/** the ids already delivered today */
	sent: readonly string[];
}

export interface Nudge {
	/** unique per day and per thing said, so it can be remembered and never repeated */
	id: string;
	kind: NudgeKind;
	slot?: MealSlot;
	title: string;
	body: string;
	/** the minute of the day it came due */
	dueAt: number;
	/** where tapping it goes */
	url: string;
}

// ---- time, kept local so the file has no imports ----------------------------------------------

/**
 * The student's own date and minute of the day, for an instant, in their timezone.
 *
 * The browser gets this from `engine/time.ts`. The push function cannot import that, so the same
 * answer is worked out here, and a test holds the two to each other across whole days in several
 * zones, daylight saving included. A zone the runtime does not know is read as UTC, as the app
 * reads it, so one bad profile cannot stop anyone else's nudges.
 */
export function localClock(tz: unknown, now: Date): { date: string; minutes: number } {
	const partsIn = (zone: string) =>
		new Intl.DateTimeFormat('en-CA', {
			timeZone: zone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		}).formatToParts(now);
	let parts: Intl.DateTimeFormatPart[];
	try {
		parts = partsIn(typeof tz === 'string' ? tz : 'UTC');
	} catch {
		parts = partsIn('UTC');
	}
	const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
	// `% 24` because a runtime that ignores `hourCycle` says "24" for the hour after midnight
	return {
		date: `${get('year')}-${get('month')}-${get('day')}`,
		minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute'))
	};
}

function toMin(hhmm: unknown): number | null {
	if (typeof hhmm !== 'string') return null;
	const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
	if (!m) return null;
	const h = Number(m[1]);
	const mm = Number(m[2]);
	return h > 23 || mm > 59 ? null : h * 60 + mm;
}

function hhmm(min: number): string {
	const w = ((Math.round(min) % 1440) + 1440) % 1440;
	return `${String(Math.floor(w / 60)).padStart(2, '0')}:${String(w % 60).padStart(2, '0')}`;
}

/** minutes from `from` forward to `to` on a clock that wraps at midnight, 0 to 1439 */
function forward(from: number, to: number): number {
	return (((to - from) % 1440) + 1440) % 1440;
}

/** whether `now` is in [start, end) on a clock that wraps. An empty range contains nothing. */
function within(now: number, start: number, end: number): boolean {
	const span = forward(start, end);
	return span > 0 && forward(start, now) < span;
}

function parseWindow(s: unknown): [number, number] | null {
	if (typeof s !== 'string') return null;
	const parts = s.split('-');
	if (parts.length !== 2) return null;
	const a = toMin(parts[0]);
	const b = toMin(parts[1]);
	return a === null || b === null || a === b ? null : [a, b];
}

const refOf = (b: NudgeBlock): string => `${b.start}-${b.end}`;

// ---- what she says ----------------------------------------------------------------------------

/**
 * `{t}` is the time the window shuts. Three lines a meal and four for the evening, because these
 * are said a few times a week, not a few times a day, and a fixed pool can be read out loud to see
 * how it actually lands. None of them assumes the student has not eaten, counts anything, or asks
 * for more than a small thing.
 */
export const NUDGE_COPY: Record<'b' | 'l' | 'd' | 'wind_down', readonly string[]> = {
	b: [
		'breakfast closes at {t}. toast counts. go.',
		'{t} is when breakfast shuts. get something in you, anything.',
		'you have until {t} for breakfast. a banana is fine.'
	],
	l: [
		'lunch closes at {t}. eat a real thing, sitting down if you can.',
		'{t} is last call for lunch. go now, the work will keep.',
		'lunch shuts at {t}. food first, then whatever is on fire.'
	],
	d: [
		'dinner closes at {t}. go eat, then do the rest of the night.',
		'dinner shuts at {t}. something warm, if you can.',
		'{t} and the dinner window is over. go now, i will wait.'
	],
	wind_down: [
		'wind down time. dim the lights, phone away from the pillow.',
		'start landing the plane. lights low, a glass of water, then bed.',
		"tonight's wind down starts now. screens down, you have done enough today.",
		'time to start winding down. tomorrow-you says thanks.'
	]
};

/**
 * What "send me a test" says. It is checking the plumbing rather than making a point, but it is
 * still her talking, so it is held to the same rules as every other line here.
 */
export const NUDGE_TEST_LINE = 'this is a test. if you can read it, the real ones will find you.';

function hash(s: string): number {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
	return Math.abs(h);
}

/** The line for a nudge: stable for the same day and thing, different across days. */
export function nudgeBody(key: 'b' | 'l' | 'd' | 'wind_down', date: string, closesAt?: string): string {
	const pool = NUDGE_COPY[key];
	const line = pool[hash(`${date}:${key}`) % pool.length]!;
	return line.replace('{t}', closesAt ?? '');
}

export function nudgeId(date: string, kind: NudgeKind, slot?: MealSlot): string {
	return kind === 'meal' ? `${date}:meal:${slot}` : `${date}:${kind}`;
}

// ---- when she says it -------------------------------------------------------------------------

const MEAL_SLOTS: { slot: MealSlot; key: 'breakfast' | 'lunch' | 'dinner' }[] = [
	{ slot: 'b', key: 'breakfast' },
	{ slot: 'l', key: 'lunch' },
	{ slot: 'd', key: 'dinner' }
];

/** The student's sleep, from today's plan if it has a sleep block and from their targets if not. */
function sleepSpan(input: NudgeInput): [number, number] | null {
	const block = input.blocks.find((b) => b.action === 'sleep');
	const start = toMin(block ? block.start : input.profile.target_bed);
	const end = toMin(block ? block.end : input.profile.target_wake);
	return start === null || end === null || start === end ? null : [start, end];
}

/**
 * What is due right now, oldest first. Empty almost all the time, which is the point.
 */
export function dueNudges(input: NudgeInput): Nudge[] {
	const { date, minutes, profile, blocks, marked, meals, prefs, sent } = input;
	if (!prefs.meals && !prefs.bedtime) return [];
	if (!Number.isFinite(minutes)) return [];

	// clamped, because `slice(0, -2)` is "all but the last two" and not "none", and more sent than the
	// cap is exactly the state a bug elsewhere would leave behind
	const room = Math.max(0, MAX_NUDGES_PER_DAY - sent.length);
	if (room === 0) return [];

	// asleep, or meant to be: say nothing at all
	const asleep = sleepSpan(input);
	if (asleep && within(minutes, asleep[0], asleep[1])) return [];

	const due: Nudge[] = [];
	const markedSet = new Set(marked);

	if (prefs.meals) {
		for (const { slot, key } of MEAL_SLOTS) {
			const win = parseWindow(profile.mess[key]);
			if (!win) continue;
			const [opens, shuts] = win;

			// she has been told, either way. Asking about a meal she already knows about is the
			// fastest way to make someone stop reading these
			const told = meals?.[slot];
			if (told === true || told === false) continue;
			// a meal block in the plan for this window that has been marked, done or skipped
			const handled = blocks.some((b) => {
				if (b.action !== 'eat_meal' || !markedSet.has(refOf(b))) return false;
				const at = toMin(b.start);
				return at !== null && within(at, opens, shuts);
			});
			if (handled) continue;

			// from half an hour before it shuts (or from when it opens, if it is shorter than that)
			const lead = Math.min(MEAL_LEAD_MIN, forward(opens, shuts));
			const from = (shuts - lead + 1440) % 1440;
			if (!within(minutes, from, shuts)) continue;

			const id = nudgeId(date, 'meal', slot);
			if (sent.includes(id)) continue;
			due.push({
				id,
				kind: 'meal',
				slot,
				title: NUDGE_TITLE,
				body: nudgeBody(slot, date, hhmm(shuts)),
				dueAt: from,
				url: '/dashboard'
			});
		}
	}

	if (prefs.bedtime) {
		const block = blocks.find((b) => b.action === 'wind_down');
		const bed = toMin(profile.target_bed);
		const start = block ? toMin(block.start) : bed === null ? null : (bed - DEFAULT_WIND_DOWN_MIN + 1440) % 1440;
		const blockEnd = block ? toMin(block.end) : null;
		const done = block ? markedSet.has(refOf(block)) : false;

		if (start !== null && !done) {
			// only while it is still the start of the evening, and never past the end of the block itself
			const length = blockEnd === null ? WIND_DOWN_GRACE_MIN : Math.min(WIND_DOWN_GRACE_MIN, forward(start, blockEnd));
			const id = nudgeId(date, 'wind_down');
			if (length > 0 && within(minutes, start, (start + length) % 1440) && !sent.includes(id)) {
				due.push({
					id,
					kind: 'wind_down',
					title: NUDGE_TITLE,
					body: nudgeBody('wind_down', date),
					dueAt: start,
					url: '/dashboard'
				});
			}
		}
	}

	// the longest overdue first, so the cap cuts the newest and not the one she has waited longest to say
	due.sort((a, b) => forward(b.dueAt, minutes) - forward(a.dueAt, minutes));
	return due.slice(0, room);
}
