import { describe, expect, it, vi } from 'vitest';
import {
	WINDOW_SLACK_MIN,
	inTurn,
	mealKeyOf,
	mealsOwedByMarks,
	recordMealsEaten,
	rowWithMealsEaten,
	type MealDeps
} from './meal-marks';
import { LocalStorage } from '../storage/local';
import { templatePlan } from '../llm/template';
import { minToHHMM } from './time';
import type { Checkin, MessTimings, Profile } from '../storage/types';
import type { Stats } from './stats';
import type { TodayInfo } from './context';

const HOSTEL: MessTimings = { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' };
const FLAT: MessTimings = { breakfast: '08:00-09:30', lunch: '13:00-15:00', dinner: '20:00-22:00' };
const OFFICE: MessTimings = { breakfast: '07:30-09:00', lunch: '13:00-14:00', dinner: '20:00-22:00' };

const DAY = '2026-03-10';

const meal = (start: string, action = 'eat_meal') => ({ start, action });
const keyAt = (hhmm: string, mess: Partial<MessTimings> | null = HOSTEL) => mealKeyOf(meal(hhmm), mess);

function row(over: Partial<Checkin> = {}): Checkin {
	return {
		id: 'c1',
		user_id: 'u1',
		local_date: DAY,
		quick: null,
		sleep_hours: null,
		slept_at: null,
		woke_at: null,
		meals: null,
		mood: null,
		notes: null,
		source: 'note',
		created_at: '2026-03-10T08:00:00Z',
		...over
	};
}

describe('mealKeyOf: which meal a plan block is', () => {
	it('reads a snack block as a snack, whatever the time', () => {
		for (const t of ['03:00', '10:15', '16:45', '23:59']) expect(mealKeyOf(meal(t, 'snack'), HOSTEL)).toBe('s');
		expect(mealKeyOf(meal('11:00', 'snack'), null)).toBe('s');
	});

	it('reads nothing else as a meal', () => {
		for (const action of ['wind_down', 'sleep', 'hydration', 'class', 'study_block', 'free', 'social_time', 'nap', 'caffeine_cutoff']) {
			expect(mealKeyOf(meal('13:00', action), HOSTEL), action).toBeNull();
		}
	});

	it('reads a meal block as the meal whose window its start is in', () => {
		expect(keyAt('08:00')).toBe('b');
		expect(keyAt('13:00')).toBe('l');
		expect(keyAt('20:00')).toBe('d');
	});

	it('counts the minute a window opens, and the minute it shuts, as that meal', () => {
		expect(keyAt('07:30')).toBe('b');
		expect(keyAt('09:29')).toBe('b');
		expect(keyAt('09:30')).toBe('b');
		expect(keyAt('12:30')).toBe('l');
		expect(keyAt('19:30')).toBe('d');
		expect(keyAt('21:30')).toBe('d');
	});

	it('reads a block just outside every window as the nearest meal', () => {
		expect(keyAt('06:00')).toBe('b');
		expect(keyAt('11:30')).toBe('l');
		expect(keyAt('15:30')).toBe('l');
		expect(keyAt('18:30')).toBe('d');
		expect(keyAt('22:30')).toBe('d');
	});

	it('stops guessing at WINDOW_SLACK_MIN, on both sides of a window', () => {
		expect(WINDOW_SLACK_MIN).toBe(120);
		// lunch shuts at 14:30
		expect(keyAt('16:30')).toBe('l');
		expect(keyAt('16:31')).toBeNull();
		// dinner opens at 19:30
		expect(keyAt('17:30')).toBe('d');
		expect(keyAt('17:29')).toBeNull();
		// breakfast opens at 07:30, and the dinner before it shut ten hours earlier
		expect(keyAt('05:30')).toBe('b');
		expect(keyAt('05:29')).toBeNull();
	});

	it('leaves a meal in the small hours unknown rather than calling it breakfast', () => {
		expect(keyAt('03:00')).toBeNull();
		expect(keyAt('01:30')).toBeNull();
	});

	it('follows the student’s own windows, not a fixed idea of mealtimes', () => {
		// a flat that eats late: 20:00 is dinner, and 19:30 is a half hour before it opens
		expect(keyAt('20:30', FLAT)).toBe('d');
		expect(keyAt('19:30', FLAT)).toBe('d');
		// an office lunch hour is an hour long, and 13:30 is in the middle of it
		expect(keyAt('13:30', OFFICE)).toBe('l');
		// the same clock time is a different meal in a different life
		expect(keyAt('09:45', { breakfast: '09:30-11:00', lunch: '13:00-14:00', dinner: '20:00-22:00' })).toBe('b');
		expect(keyAt('09:45', HOSTEL)).toBe('b');
		expect(keyAt('13:45', { breakfast: '07:00-09:00', lunch: '11:00-12:30', dinner: '18:00-20:00' })).toBe('l');
	});

	it('follows a window that wraps midnight', () => {
		const late = { breakfast: '10:00-12:00', lunch: '15:00-17:00', dinner: '22:00-00:30' };
		expect(keyAt('23:15', late)).toBe('d');
		expect(keyAt('00:15', late)).toBe('d');
		expect(keyAt('01:00', late)).toBe('d');
		expect(keyAt('02:30', late)).toBe('d');
		expect(keyAt('02:31', late)).toBeNull();
		expect(keyAt('16:00', late)).toBe('l');
	});

	it('takes the window whose middle is nearest when two windows overlap', () => {
		const overlap = { breakfast: '07:00-12:00', lunch: '11:00-15:00', dinner: '19:00-21:00' };
		expect(keyAt('09:00', overlap)).toBe('b');
		expect(keyAt('11:30', overlap)).toBe('l');
		expect(keyAt('13:00', overlap)).toBe('l');
		expect(keyAt('08:00', overlap)).toBe('b');
	});

	it('takes the window whose middle is nearest, not the one that opened last', () => {
		// at 11:00 the long window opened an hour ago and the short one two, but 11:00 is a half hour
		// from the middle of the short one and four hours from the middle of the long one
		const longLunch = { breakfast: '09:00-12:00', lunch: '10:00-20:00', dinner: '21:00-23:00' };
		expect(keyAt('11:00', longLunch)).toBe('b');
		expect(keyAt('14:00', longLunch)).toBe('l');
	});

	it('takes the window it is in over a nearer edge of another', () => {
		// 09:45 is a quarter hour after breakfast and well inside a long breakfast, however near lunch is
		expect(keyAt('09:45', { breakfast: '07:00-11:00', lunch: '10:00-14:00', dinner: '19:00-21:00' })).toBe('b');
	});

	it('reads nothing from windows it cannot read, and still reads the ones it can', () => {
		expect(keyAt('13:00', null)).toBeNull();
		expect(mealKeyOf(meal('13:00'), undefined)).toBeNull();
		expect(keyAt('13:00', {})).toBeNull();
		expect(keyAt('13:00', { lunch: '' })).toBeNull();
		expect(keyAt('13:00', { lunch: 'noon-1pm' })).toBeNull();
		expect(keyAt('13:00', { lunch: '13:00' })).toBeNull();
		expect(keyAt('13:00', { lunch: '13:00-13:00' })).toBeNull();
		expect(keyAt('13:00', { lunch: '25:00-26:00' })).toBeNull();
		// one good edge and one bad is still a window she did not give us
		expect(keyAt('13:00', { lunch: '12:30-later' })).toBeNull();
		expect(keyAt('13:00', { lunch: 'noon-14:30' })).toBeNull();
		// midnight is 00:00, not 24:00
		expect(keyAt('23:30', { dinner: '22:00-24:00' })).toBeNull();
		// a broken breakfast does not stop lunch being read
		expect(keyAt('13:00', { breakfast: 'later', lunch: '12:30-14:30' })).toBe('l');
		// and with only one window to go on, a block far from it is not guessed at
		expect(keyAt('08:00', { lunch: '12:30-14:30' })).toBeNull();
	});

	it('reads nothing from a start it cannot read', () => {
		// the second set of windows is one a start read as midnight would land in
		const late = { breakfast: '10:00-12:00', lunch: '15:00-17:00', dinner: '22:00-00:30' };
		for (const start of ['', 'noon', '24:00', '25:00', '12:75', '12', '12:5', undefined as unknown as string]) {
			expect(mealKeyOf({ start, action: 'eat_meal' }, HOSTEL), String(start)).toBeNull();
			expect(mealKeyOf({ start, action: 'eat_meal' }, late), `${String(start)} against late windows`).toBeNull();
		}
	});

	it('tells a meal block inside a window from the window’s own key, for every minute of the day', () => {
		const inside = (m: number, [open, shut]: [number, number]) => (m - open + 1440) % 1440 < (shut - open + 1440) % 1440;
		// the minute a window shuts is its edge, and the slack is measured from the edge
		const reaches = (m: number, [open, shut]: [number, number]) => (m - open + 1440) % 1440 <= (shut - open + 1440) % 1440;
		const win = (s: string): [number, number] => {
			const [a, b] = s.split('-').map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
			return [a, b];
		};
		for (const mess of [HOSTEL, FLAT, OFFICE]) {
			const windows = [
				{ key: 'b', w: win(mess.breakfast) },
				{ key: 'l', w: win(mess.lunch) },
				{ key: 'd', w: win(mess.dinner) }
			];
			for (let m = 0; m < 1440; m++) {
				const got = mealKeyOf(meal(minToHHMM(m)), mess);
				const containing = windows.filter((x) => inside(m, x.w));
				if (containing.length === 1) {
					expect(got, `${minToHHMM(m)} in ${JSON.stringify(mess)}`).toBe(containing[0].key);
				}
				// nothing is ever named that has no window within the slack, found by looking minute by minute
				const near = windows.filter((x) =>
					Array.from({ length: 2 * WINDOW_SLACK_MIN + 1 }, (_, i) => (m - WINDOW_SLACK_MIN + i + 1440) % 1440).some((t) => reaches(t, x.w))
				);
				if (got === null) expect(near, `${minToHHMM(m)} left unknown but a window is near`).toEqual([]);
				else expect(near.map((x) => x.key), `${minToHHMM(m)} named ${got}`).toContain(got);
			}
		}
	});
});

describe('every meal block the in-code planner can write is one a tick can be recorded for', () => {
	const profile: Profile = {
		id: 'u1',
		display_name: 'test',
		situation: 'student_hostel',
		birth_year: 2004,
		height_cm: null,
		weight_kg: null,
		class_start: '09:00',
		target_bed: '23:30',
		target_wake: '07:00',
		chronotype: 'night',
		roommates: 'shared_noisy',
		mess: HOSTEL,
		diet_pref: 'veg',
		allergies: [],
		caffeine: 'low',
		timezone: 'UTC',
		created_at: ''
	};
	const stats: Stats = {
		avg_sleep_hours_7d: { value: 7, n: 5 },
		sleep_debt_hours_7d: { value: 0, n: 5 },
		bedtime_drift_hours: { value: 0, n: 5 },
		nights_under_5h_14d: { value: 0, n: 9 },
		top_disturbance: { value: null, n: 0 },
		skipped_meal_rate: { value: 0.5, n: 40 },
		worst_weekday: { value: null, n: 0 },
		followed_rate_by_action: {},
		known_days_of_last_14: 9,
		days_since_last_checkin: 1
	};

	it('names the window each block was written for, at every quarter hour of the day', () => {
		let seen = 0;
		for (const mess of [HOSTEL, FLAT, OFFICE]) {
			for (let now = 0; now < 1440; now += 15) {
				// meal blocks are only written for a meal she is known not to have had, so say so for each
				for (const missed of ['b', 'l', 'd'] as const) {
					const today: TodayInfo = {
						classes: [],
						deadline_notes: null,
						sleep_so_far_hours: null,
						meals_so_far: { b: null, l: null, s: null, d: null, [missed]: false },
						caffeine_last_at: null
					};
					const plan = templatePlan({ ...profile, mess }, stats, today, now);
					for (const b of plan.blocks.filter((x) => x.action === 'eat_meal')) {
						seen++;
						expect(mealKeyOf(b, mess), `${b.start} (${missed} missed, now ${minToHHMM(now)})`).toBe(missed);
					}
				}
			}
		}
		// not vacuous: the planner did write meal blocks for the sweep to look at
		expect(seen).toBeGreaterThan(20);
	});
});

describe('mealsOwedByMarks: the meals a plan’s ticks say were eaten', () => {
	const blocks = [
		{ start: '08:00', end: '08:30', action: 'eat_meal' },
		{ start: '10:30', end: '10:45', action: 'snack' },
		{ start: '13:00', end: '13:30', action: 'eat_meal' },
		{ start: '20:00', end: '20:30', action: 'eat_meal' },
		{ start: '21:00', end: '21:15', action: 'hydration' },
		{ start: '22:30', end: '23:30', action: 'sleep' }
	];

	it('is every meal or snack block marked done, once each, in the order the day runs', () => {
		expect(
			mealsOwedByMarks(
				blocks,
				{ '20:00-20:30': 'yes', '13:00-13:30': 'yes', '10:30-10:45': 'yes', '08:00-08:30': 'yes' },
				HOSTEL
			)
		).toEqual(['b', 'l', 's', 'd']);
	});

	it('leaves out skipped blocks: a skip says nothing about the meal', () => {
		expect(mealsOwedByMarks(blocks, { '13:00-13:30': 'no', '20:00-20:30': 'yes' }, HOSTEL)).toEqual(['d']);
		expect(mealsOwedByMarks(blocks, { '13:00-13:30': 'no' }, HOSTEL)).toEqual([]);
	});

	it('leaves out blocks that are not meals, and blocks with no mark', () => {
		expect(mealsOwedByMarks(blocks, { '21:00-21:15': 'yes', '22:30-23:30': 'yes' }, HOSTEL)).toEqual([]);
		expect(mealsOwedByMarks(blocks, {}, HOSTEL)).toEqual([]);
		expect(mealsOwedByMarks([], { '13:00-13:30': 'yes' }, HOSTEL)).toEqual([]);
	});

	it('names a meal once when two blocks are the same meal', () => {
		const twice = [
			{ start: '12:45', end: '13:00', action: 'eat_meal' },
			{ start: '13:30', end: '14:00', action: 'eat_meal' }
		];
		expect(mealsOwedByMarks(twice, { '12:45-13:00': 'yes', '13:30-14:00': 'yes' }, HOSTEL)).toEqual(['l']);
	});

	it('matches a mark to its block by the block’s own start and end', () => {
		expect(mealsOwedByMarks(blocks, { '20:00-20:45': 'yes' }, HOSTEL)).toEqual([]);
	});

	it('leaves out a meal block it cannot place', () => {
		expect(mealsOwedByMarks([{ start: '03:00', end: '03:30', action: 'eat_meal' }], { '03:00-03:30': 'yes' }, HOSTEL)).toEqual([]);
	});
});

describe('rowWithMealsEaten: the day’s row with a meal eaten', () => {
	it('makes a row from the tick alone when the day has none, saying where it came from', () => {
		expect(rowWithMealsEaten(null, DAY, ['l'])).toEqual({
			local_date: DAY,
			quick: null,
			sleep_hours: null,
			slept_at: null,
			woke_at: null,
			meals: { b: null, l: true, s: null, d: null },
			mood: null,
			notes: null,
			source: 'followup'
		});
	});

	it('carries everything else on an existing row over as it was', () => {
		const base = row({
			quick: 'okay',
			sleep_hours: 6.5,
			slept_at: '00:30',
			woke_at: '07:00',
			mood: 4,
			notes: 'long day | class at 9',
			source: 'full',
			meals: { b: true, l: null, s: null, d: null }
		});
		expect(rowWithMealsEaten(base, DAY, ['d'])).toEqual({
			local_date: DAY,
			quick: 'okay',
			sleep_hours: 6.5,
			slept_at: '00:30',
			woke_at: '07:00',
			meals: { b: true, l: null, s: null, d: true },
			mood: 4,
			notes: 'long day | class at 9',
			source: 'full'
		});
	});

	it('does not carry the stored row’s own identity into a write', () => {
		const out = rowWithMealsEaten(row({ meals: { b: null, l: null, s: null, d: null } }), DAY, ['b'])!;
		expect(out).not.toHaveProperty('id');
		expect(out).not.toHaveProperty('user_id');
		expect(out).not.toHaveProperty('created_at');
	});

	it('has nothing to write when the meal is already eaten', () => {
		expect(rowWithMealsEaten(row({ meals: { b: null, l: true, s: null, d: null } }), DAY, ['l'])).toBeNull();
		expect(rowWithMealsEaten(row({ meals: { b: true, l: true, s: true, d: true } }), DAY, ['b', 'l', 's', 'd'])).toBeNull();
	});

	it('has nothing to write for no meals at all', () => {
		expect(rowWithMealsEaten(row(), DAY, [])).toBeNull();
		expect(rowWithMealsEaten(null, DAY, [])).toBeNull();
	});

	it('lets a tick overrule a "missed": she has just said otherwise', () => {
		const out = rowWithMealsEaten(row({ meals: { b: null, l: false, s: null, d: null } }), DAY, ['l']);
		expect(out?.meals).toEqual({ b: null, l: true, s: null, d: null });
	});

	it('catching up leaves a "missed" alone, and fills only what nobody has said', () => {
		const base = row({ meals: { b: null, l: false, s: null, d: true } });
		expect(rowWithMealsEaten(base, DAY, ['l'], 'unknown')).toBeNull();
		expect(rowWithMealsEaten(base, DAY, ['b', 'l', 'd'], 'unknown')?.meals).toEqual({ b: true, l: false, s: null, d: true });
	});

	it('adds several meals in one row, keeping the ones already there', () => {
		const out = rowWithMealsEaten(row({ meals: { b: true, l: null, s: false, d: null } }), DAY, ['l', 'd']);
		expect(out?.meals).toEqual({ b: true, l: true, s: false, d: true });
	});

	it('reads a stored row with a meals object missing keys, or none at all', () => {
		const partial = row({ meals: { b: true } as unknown as Checkin['meals'] });
		expect(rowWithMealsEaten(partial, DAY, ['d'])?.meals).toEqual({ b: true, l: null, s: null, d: true });
		expect(rowWithMealsEaten(row({ meals: null }), DAY, ['d'])?.meals).toEqual({ b: null, l: null, s: null, d: true });
	});

	it('does not touch the row it was given', () => {
		const base = row({ meals: { b: null, l: null, s: null, d: null } });
		const before = JSON.stringify(base);
		rowWithMealsEaten(base, DAY, ['l']);
		expect(JSON.stringify(base)).toBe(before);
	});
});

describe('recordMealsEaten, against the real local storage', () => {
	let n = 0;
	function setup() {
		const storage = new LocalStorage();
		const userId = `meal-marks-user-${++n}`;
		const deps: MealDeps = { storage, userId };
		return { storage, userId, deps };
	}

	it('puts a ticked meal on a day that had no check-in, and gives back the row it saved', async () => {
		const { storage, userId, deps } = setup();
		const saved = await recordMealsEaten(deps, DAY, ['l']);
		expect(saved?.meals).toEqual({ b: null, l: true, s: null, d: null });
		expect(saved?.source).toBe('followup');
		const stored = await storage.listCheckins(userId, DAY);
		expect(stored).toHaveLength(1);
		expect(stored[0]).toMatchObject({ local_date: DAY, meals: { l: true } });
	});

	it('keeps the meals already on the day when another is ticked', async () => {
		const { storage, userId, deps } = setup();
		await recordMealsEaten(deps, DAY, ['b']);
		await recordMealsEaten(deps, DAY, ['d']);
		const [stored] = await storage.listCheckins(userId, DAY);
		expect(stored.meals).toEqual({ b: true, l: null, s: null, d: true });
	});

	it('keeps what the day already knew: sleep, notes, a "missed" on another meal', async () => {
		const { storage, userId, deps } = setup();
		await storage.upsertCheckin(userId, {
			local_date: DAY,
			quick: 'rough',
			sleep_hours: 4.5,
			slept_at: '03:00',
			woke_at: '07:30',
			meals: { b: false, l: null, s: null, d: null },
			mood: 2,
			notes: 'slept at 3, no breakfast',
			source: 'note'
		});
		await recordMealsEaten(deps, DAY, ['l']);
		const [stored] = await storage.listCheckins(userId, DAY);
		expect(stored).toMatchObject({
			quick: 'rough',
			sleep_hours: 4.5,
			slept_at: '03:00',
			woke_at: '07:30',
			mood: 2,
			notes: 'slept at 3, no breakfast',
			source: 'note',
			meals: { b: false, l: true, s: null, d: null }
		});
	});

	it('writes nothing when the meal is already there', async () => {
		const { storage, userId, deps } = setup();
		await recordMealsEaten(deps, DAY, ['l']);
		const upsert = vi.spyOn(storage, 'upsertCheckin');
		expect(await recordMealsEaten(deps, DAY, ['l'])).toBeNull();
		expect(upsert).not.toHaveBeenCalled();
		expect(await storage.listCheckins(userId, DAY)).toHaveLength(1);
	});

	it('reads only the day it was asked about and the days after it, never the whole history', async () => {
		const { storage, userId, deps } = setup();
		const list = vi.spyOn(storage, 'listCheckins');
		await recordMealsEaten(deps, DAY, ['l']);
		expect(list).toHaveBeenCalledTimes(1);
		expect(list).toHaveBeenCalledWith(userId, DAY);
	});

	it('does not even read storage for no meals', async () => {
		const { storage, deps } = setup();
		const list = vi.spyOn(storage, 'listCheckins');
		const upsert = vi.spyOn(storage, 'upsertCheckin');
		expect(await recordMealsEaten(deps, DAY, [])).toBeNull();
		expect(list).not.toHaveBeenCalled();
		expect(upsert).not.toHaveBeenCalled();
	});

	it('writes only to the day it was asked about', async () => {
		const { storage, userId, deps } = setup();
		await storage.upsertCheckin(userId, {
			local_date: '2026-03-09',
			quick: null,
			sleep_hours: 7,
			slept_at: null,
			woke_at: null,
			meals: { b: false, l: false, s: null, d: false },
			mood: null,
			notes: null,
			source: 'quick'
		});
		await recordMealsEaten(deps, DAY, ['b']);
		const rows = await storage.listCheckins(userId, '2026-03-09');
		expect(rows.map((r) => r.local_date)).toEqual(['2026-03-09', DAY]);
		expect(rows[0]!.meals).toEqual({ b: false, l: false, s: null, d: false });
		expect(rows[1]!.meals).toEqual({ b: true, l: null, s: null, d: null });
	});

	it('puts a tick on the day the plan was for, even when a later day already has a row', async () => {
		const { storage, userId, deps } = setup();
		// a tab left open past midnight: the new day has its own row, and yesterday's plan is still on screen
		await storage.upsertCheckin(userId, {
			local_date: '2026-03-11',
			quick: null,
			sleep_hours: 7,
			slept_at: null,
			woke_at: null,
			meals: { b: true, l: null, s: null, d: null },
			mood: null,
			notes: null,
			source: 'note'
		});
		await recordMealsEaten(deps, DAY, ['d']);
		const rows = await storage.listCheckins(userId, DAY);
		expect(rows.map((r) => [r.local_date, r.meals])).toEqual([
			[DAY, { b: null, l: null, s: null, d: true }],
			['2026-03-11', { b: true, l: null, s: null, d: null }]
		]);
		expect(rows[1]!.sleep_hours).toBe(7);
	});

	it('catching up fills what is unknown and leaves a meal she called missed', async () => {
		const { storage, userId, deps } = setup();
		await storage.upsertCheckin(userId, {
			local_date: DAY,
			quick: null,
			sleep_hours: null,
			slept_at: null,
			woke_at: null,
			meals: { b: null, l: false, s: null, d: null },
			mood: null,
			notes: null,
			source: 'note'
		});
		await recordMealsEaten(deps, DAY, ['b', 'l', 'd'], 'unknown');
		const [stored] = await storage.listCheckins(userId, DAY);
		expect(stored.meals).toEqual({ b: true, l: false, s: null, d: true });
	});

	describe('two ticks close together', () => {
		/** storage that takes a moment between reading the day and answering, as a network does */
		function slow(storage: LocalStorage): MealDeps['storage'] {
			return {
				listCheckins: async (...args) => {
					const rows = await storage.listCheckins(...args);
					await new Promise((r) => setTimeout(r, 5));
					return rows;
				},
				upsertCheckin: (...args) => storage.upsertCheckin(...args)
			};
		}

		it('lose a meal when they run side by side, which is why they take turns', async () => {
			const { storage, userId } = setup();
			const deps = { storage: slow(storage), userId };
			await Promise.all([recordMealsEaten(deps, DAY, ['l']), recordMealsEaten(deps, DAY, ['d'])]);
			const [stored] = await storage.listCheckins(userId, DAY);
			const eaten = (['l', 'd'] as const).filter((k) => stored.meals?.[k] === true);
			expect(eaten).toHaveLength(1);
		});

		it('keep both when they take turns', async () => {
			const { storage, userId } = setup();
			const deps = { storage: slow(storage), userId };
			const turn = inTurn();
			await Promise.all([
				turn(() => recordMealsEaten(deps, DAY, ['l'])),
				turn(() => recordMealsEaten(deps, DAY, ['d'])),
				turn(() => recordMealsEaten(deps, DAY, ['b']))
			]);
			const [stored] = await storage.listCheckins(userId, DAY);
			expect(stored.meals).toEqual({ b: true, l: true, s: null, d: true });
		});
	});
});

describe('inTurn', () => {
	const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

	it('hands back what each job returns', async () => {
		const turn = inTurn();
		expect(await turn(async () => 1)).toBe(1);
		expect(await turn(async () => 'two')).toBe('two');
	});

	it('starts a job only when the one before it has finished, and keeps their order', async () => {
		const turn = inTurn();
		const log: string[] = [];
		let running = 0;
		let most = 0;
		const job = (name: string, ms: number) => async () => {
			running++;
			most = Math.max(most, running);
			log.push(`start ${name}`);
			await later(ms);
			log.push(`end ${name}`);
			running--;
			return name;
		};
		const out = await Promise.all([turn(job('slow', 20)), turn(job('quick', 1)), turn(job('last', 5))]);
		expect(out).toEqual(['slow', 'quick', 'last']);
		expect(most).toBe(1);
		expect(log).toEqual(['start slow', 'end slow', 'start quick', 'end quick', 'start last', 'end last']);
	});

	it('gives a failing job’s error to its own caller and carries on with the rest', async () => {
		const turn = inTurn();
		const failing = turn(async () => {
			await later(2);
			throw new Error('no connection');
		});
		const after = turn(async () => 'still ran');
		await expect(failing).rejects.toThrow('no connection');
		await expect(after).resolves.toBe('still ran');
		// and the queue is as good as new afterwards
		await expect(turn(async () => 'again')).resolves.toBe('again');
	});

	it('is one queue per call: two of them do not wait for each other', async () => {
		const a = inTurn();
		const b = inTurn();
		const order: string[] = [];
		const slow = a(async () => {
			await later(20);
			order.push('a');
		});
		const quick = b(async () => {
			order.push('b');
		});
		await Promise.all([slow, quick]);
		expect(order).toEqual(['b', 'a']);
	});
});
