import { describe, expect, it } from 'vitest';
import type { Checkin, Followup, Meals } from '../storage/types';
import { deScorekeep } from '../llm/dialogue';
import { validateMomProse } from '../llm/guard';
import { GOOD_SLEEP_HOURS } from './home-text';
import {
	LINE_POOLS,
	MAX_LINES,
	MIN_KNOWN_DAYS,
	buildWeeklyNote,
	isSunday,
	knownDaysInWeek,
	noNoteMessage,
	weeklyDue,
	type StrengthKind
} from './weekly';
import { localDateInTz, minToHHMM } from './time';
import { PERSONAS } from '../../../dev-fixtures/personas';

const TZ = 'Asia/Kolkata';
/** a Sunday */
const TODAY = '2026-12-06';

/** the local date `ago` days before TODAY */
function day(ago: number): string {
	return new Date(Date.parse(`${TODAY}T00:00:00Z`) - ago * 86400000).toISOString().slice(0, 10);
}

function checkin(ago: number, over: Partial<Checkin> = {}): Checkin {
	return {
		id: `c${ago}`,
		user_id: 'u',
		local_date: day(ago),
		quick: null,
		sleep_hours: null,
		slept_at: null,
		woke_at: null,
		meals: null,
		mood: null,
		notes: null,
		source: 'full',
		created_at: `${day(ago)}T20:00:00Z`,
		...over
	};
}

/** one check-in per entry, entry 0 being today, entry 1 yesterday and so on */
function thisWeek(rows: Partial<Checkin>[]): Checkin[] {
	return rows.map((r, i) => checkin(i, r));
}

/** the week before: entry 0 is seven days ago */
function weekBefore(rows: Partial<Checkin>[]): Checkin[] {
	return rows.map((r, i) => checkin(7 + i, r));
}

function nights(...hours: (number | null)[]): Partial<Checkin>[] {
	return hours.map((h) => ({ sleep_hours: h }));
}

const ALL_MEALS: Meals = { b: true, l: true, s: null, d: true };

let followupId = 0;
/** marked at 21:30 local time, the evening of `ago` days ago */
function windDown(ago: number, over: Partial<Followup> = {}): Followup {
	followupId += 1;
	return {
		id: `f${followupId}`,
		plan_id: `p${ago}`,
		user_id: 'u',
		action: 'wind_down',
		block_ref: '22:00',
		followed: 'yes',
		created_at: `${day(ago)}T16:00:00Z`,
		...over
	};
}

function note(checkins: Checkin[], followups: Followup[] = [], today = TODAY) {
	return buildWeeklyNote(checkins, followups, TZ, today);
}

const kinds = (n: ReturnType<typeof note>): StrengthKind[] => (n ? n.lines.map((l) => l.kind) : []);

describe('isSunday and weeklyDue', () => {
	it('knows a Sunday when it sees one', () => {
		expect(isSunday('2026-12-06')).toBe(true);
		expect(isSunday('2026-11-29')).toBe(true);
		for (const d of ['2026-12-02', '2026-12-05', '2026-12-07', '', 'not a date', '2026-13-45']) {
			expect(isSunday(d), d).toBe(false);
		}
	});

	it('is due on a Sunday that has not been put away', () => {
		expect(weeklyDue({ today: TODAY, on: true, dismissed: null })).toBe(true);
		expect(weeklyDue({ today: TODAY, on: true, dismissed: '2026-11-29' })).toBe(true);
	});

	it('is not due once that Sunday has been put away', () => {
		expect(weeklyDue({ today: TODAY, on: true, dismissed: TODAY })).toBe(false);
	});

	it('is not due on any other day', () => {
		for (const d of ['2026-12-02', '2026-12-05', '2026-12-07']) {
			expect(weeklyDue({ today: d, on: true, dismissed: null }), d).toBe(false);
		}
	});

	it('can be asked for by name on any day, and then ignores having been put away', () => {
		expect(weeklyDue({ today: '2026-12-02', on: true, dismissed: null, preview: true })).toBe(true);
		expect(weeklyDue({ today: TODAY, on: true, dismissed: TODAY, preview: true })).toBe(true);
	});

	it('is never due when it is switched off, whatever else is true', () => {
		expect(weeklyDue({ today: TODAY, on: false, dismissed: null })).toBe(false);
		expect(weeklyDue({ today: TODAY, on: false, dismissed: null, preview: true })).toBe(false);
	});

	it('is not due before the page knows what day it is', () => {
		expect(weeklyDue({ today: '', on: true, dismissed: null, preview: true })).toBe(false);
	});
});

describe('when she has nothing to say', () => {
	it('says nothing with no check-ins at all', () => {
		expect(note([])).toBeNull();
	});

	it('says nothing with fewer than four days to go on, however good they were', () => {
		expect(MIN_KNOWN_DAYS).toBe(4);
		const great = nights(8, 8, 8).map((n, i) => ({ ...n, meals: ALL_MEALS, slept_at: minToHHMM(23 * 60 - i * 20) }));
		expect(note(thisWeek(great))).toBeNull();
		expect(note(thisWeek([...great, { sleep_hours: 8, meals: ALL_MEALS }]))).not.toBeNull();
	});

	it('reads only the seven days ending today', () => {
		// a great week that ended a week ago is last week's, not this one's
		const old = nights(8, 8, 8, 8, 8, 8).map((n, i) => checkin(7 + i, n));
		expect(note(old)).toBeNull();
		// and a day in the future is nobody's
		const future = [checkin(-1, { sleep_hours: 8 }), checkin(-2, { sleep_hours: 8 }), ...thisWeek(nights(8, 8, 8))];
		expect(note(future)).toBeNull();
	});

	it('counts a day told twice once', () => {
		const rows = thisWeek(nights(8, 8, 8));
		expect(note([...rows, ...rows])).toBeNull();
	});

	it('says nothing about a week of short nights and skipped meals, rather than something about that', () => {
		const rough = thisWeek(
			[5, 4.5, 5.5, 6, 6.5, 5, 4].map((h) => ({ sleep_hours: h, meals: { b: false, l: true, s: false, d: false } as Meals }))
		);
		expect(note(rough)).toBeNull();
	});
});

describe('nights of enough sleep', () => {
	it('says how many of the nights she was told about were long enough', () => {
		const n = note(thisWeek(nights(8, 7.5, 7, 7.2, 8.1, 5.5)))!;
		const line = n.lines[0]!;
		expect(line).toMatchObject({ kind: 'sleep', k: 5, n: 6 });
		expect(line.text).toMatch(/\b5\b/);
		expect(line.text).toMatch(/\b6\b/);
		expect(line.text).toMatch(new RegExp(`\\b${GOOD_SLEEP_HOURS} hours\\b`));
	});

	it('counts exactly the good-night threshold and nothing under it', () => {
		expect(note(thisWeek(nights(7, 7, 7, 7)))!.lines[0]).toMatchObject({ kind: 'sleep', k: 4, n: 4 });
		expect(note(thisWeek(nights(6.9, 6.9, 6.9, 6.9)))).toBeNull();
		expect(note(thisWeek(nights(7, 7, 7, 6.9)))!.lines[0]).toMatchObject({ k: 3, n: 4 });
	});

	it('needs three good nights, and more than half of the nights she knows of', () => {
		// 4 days told, only 2 good nights
		expect(note(thisWeek(nights(8, 8, 5, 5)))).toBeNull();
		// 6 nights, 3 good: exactly half is not most
		expect(note(thisWeek(nights(8, 8, 8, 5, 5, 5)))).toBeNull();
		// 6 nights, 4 good
		expect(note(thisWeek(nights(8, 8, 8, 8, 5, 5)))!.lines[0]).toMatchObject({ k: 4, n: 6 });
		// 5 nights, 3 good
		expect(note(thisWeek(nights(8, 8, 8, 5, 5)))!.lines[0]).toMatchObject({ k: 3, n: 5 });
	});

	it('does not count a night she was not told about as a short one', () => {
		// seven days, four with a sleep figure, all long: the denominator is four, not seven
		const rows = thisWeek(nights(8, null, 8, null, 8, null, 8));
		expect(note(rows)!.lines[0]).toMatchObject({ kind: 'sleep', k: 4, n: 4 });
	});

	it('needs three nights to say anything about nights', () => {
		const rows = thisWeek(nights(8, 8, null, null, null).map((r, i) => ({ ...r, quick: (i < 2 ? 'okay' : 'great') as 'okay' })));
		expect(note(rows)).toBeNull();
	});

	it('ignores a sleep figure that cannot be real', () => {
		const rows = thisWeek(nights(8, 8, 8, Number.NaN, -3, 30, 99));
		expect(note(rows)!.lines[0]).toMatchObject({ kind: 'sleep', k: 3, n: 3 });
	});
});

describe('a longer best night than the week before', () => {
	// four nights this week with no run of good ones, so the only thing to say is the best of them
	const thin = (best: number) => thisWeek(nights(best, 5.5, 6, 6.2));

	it('says it when the longest night beat the week before and was a good night', () => {
		const n = note([...thin(8.5), ...weekBefore(nights(7.5, 6, 6.5))])!;
		expect(n.lines).toHaveLength(1);
		expect(n.lines[0]).toMatchObject({ kind: 'best_night', n: 4 });
		expect(n.lines[0]!.text).toContain('8.5');
	});

	it('wants at least half an hour more, after rounding', () => {
		expect(kinds(note([...thin(8), ...weekBefore(nights(7.5, 6, 6.5))]))).toEqual(['best_night']);
		expect(kinds(note([...thin(7.9), ...weekBefore(nights(7.5, 6, 6.5))]))).toEqual([]);
		// 7.7 - 7.2 is 0.5000000000000004 or 0.4999999999999996 depending on the sums: it is half an hour
		expect(kinds(note([...thin(7.7), ...weekBefore(nights(7.2, 6, 6.5))]))).toEqual(['best_night']);
		// 8.2 - 7.7 comes out as 0.4999999999999991, and is half an hour all the same
		expect(kinds(note([...thin(8.2), ...weekBefore(nights(7.7, 6, 6.5))]))).toEqual(['best_night']);
	});

	it('is not said about a night that was long for a week and still short', () => {
		expect(note([...thin(6.5), ...weekBefore(nights(5.5, 5, 5))])).toBeNull();
	});

	it('needs three nights in each week to compare', () => {
		expect(note([...thin(8.5), ...weekBefore(nights(7.5, 6))])).toBeNull();
		// four days told but only two with a sleep figure: two nights are not a week to take the best of
		const twoNights = thisWeek([{ sleep_hours: 8.5 }, { sleep_hours: 5.5 }, { quick: 'okay' }, { quick: 'okay' }]);
		expect(note([...twoNights, ...weekBefore(nights(6, 6, 6))])).toBeNull();
	});

	it('says nothing when there is no week before to compare with', () => {
		expect(note(thin(9))).toBeNull();
	});

	it('shows the hours with a single decimal', () => {
		expect(note([...thin(8.25), ...weekBefore(nights(7, 6, 6))])!.lines[0]!.text).toMatch(/\b8\.3\b|\b8\.2\b/);
		expect(note([...thin(8), ...weekBefore(nights(7, 6, 6))])!.lines[0]!.text).toMatch(/\b8 hours\b/);
	});
});

describe('days on which every meal she was told about happened', () => {
	const whole: Partial<Checkin> = { meals: { b: true, l: true, s: null, d: true } };
	const missing: Partial<Checkin> = { meals: { b: false, l: true, s: null, d: true } };

	it('counts the days, out of the days she was told meals for', () => {
		const rows = thisWeek([whole, whole, whole, whole, whole, missing]);
		expect(note(rows)!.lines[0]).toMatchObject({ kind: 'meals', k: 5, n: 6 });
	});

	it('ignores meals she was not told about, rather than counting them against anyone', () => {
		const rows = thisWeek([
			{ meals: { b: true, l: null, s: null, d: true } },
			{ meals: { b: true, l: true, s: true, d: null } },
			{ meals: { b: null, l: true, s: null, d: true } },
			{ meals: { b: true, l: true, s: null, d: null } }
		]);
		expect(note(rows)!.lines[0]).toMatchObject({ kind: 'meals', k: 4, n: 4 });
	});

	it('skips a day with fewer than two meals told, which says very little', () => {
		const rows = thisWeek([
			whole,
			whole,
			whole,
			{ meals: { b: true, l: null, s: null, d: null } },
			{ meals: null },
			{ meals: { b: null, l: null, s: null, d: null } }
		]);
		expect(note(rows)!.lines[0]).toMatchObject({ kind: 'meals', k: 3, n: 3 });
	});

	it('needs three whole days, and most of the days she knows of', () => {
		expect(note(thisWeek([whole, whole, missing, missing]))).toBeNull();
		expect(note(thisWeek([whole, whole, whole, missing, missing, missing]))).toBeNull();
		expect(note(thisWeek([whole, whole, whole, whole, missing, missing]))!.lines[0]).toMatchObject({ k: 4, n: 6 });
	});
});

describe('wind-downs marked done', () => {
	const base = thisWeek([{ quick: 'okay' }, { quick: 'okay' }, { quick: 'okay' }, { quick: 'okay' }]);

	it('counts the evenings', () => {
		const n = note(base, [windDown(0), windDown(1), windDown(3)])!;
		expect(n.lines[0]).toMatchObject({ kind: 'wind_down', n: 3 });
		expect(n.lines[0]!.text).toMatch(/\b3 evenings\b/);
	});

	it('counts an evening once however many times it was marked', () => {
		expect(note(base, [windDown(0), windDown(0), windDown(0)])).toBeNull();
		expect(note(base, [windDown(0), windDown(0), windDown(1)])!.lines[0]).toMatchObject({ n: 2 });
	});

	it('counts only what was marked done, and only for the wind-down', () => {
		const marks = [
			windDown(0),
			windDown(1, { followed: 'no' }),
			windDown(2, { followed: 'na' }),
			windDown(3, { action: 'sleep' }),
			windDown(4, { action: 'hydrate' })
		];
		expect(note(base, marks)).toBeNull();
		expect(note(base, [...marks, windDown(5)])!.lines[0]).toMatchObject({ n: 2 });
	});

	it('needs two evenings', () => {
		expect(note(base, [windDown(0)])).toBeNull();
		expect(note(base, [windDown(0), windDown(1)])).not.toBeNull();
	});

	it('reads the evening in the student’s own timezone, not the server’s', () => {
		// 20:00 UTC is 01:30 the next morning in Kolkata, so a mark made then belongs to the next local day
		const late = (ago: number) => windDown(ago, { created_at: `${day(ago)}T20:00:00Z` });
		// marks made at 20:00Z on the 4th and 3rd days back land on the 3rd and 2nd, and the ones from
		// today's evening would land tomorrow, which is outside the week
		const n = note(base, [late(4), late(3)])!;
		expect(n.lines[0]).toMatchObject({ n: 2 });
		expect(note(base, [late(0), late(-1)])).toBeNull();
		// and the edge of the week: 20:00Z seven days ago is the sixth day back locally, so it counts
		expect(note(base, [late(7), late(1)])!.lines[0]).toMatchObject({ n: 2 });
		// while 20:00Z eight days ago is the seventh day back, which is last week
		expect(note(base, [late(8), late(1)])).toBeNull();
	});

	it('ignores marks from before the week and after it', () => {
		expect(note(base, [windDown(7), windDown(8), windDown(9)])).toBeNull();
		expect(note(base, [windDown(-1), windDown(-2)])).toBeNull();
	});

	it('ignores a mark with no usable time', () => {
		expect(note(base, [windDown(0, { created_at: 'garbage' }), windDown(1, { created_at: '' })])).toBeNull();
	});
});

describe('bedtime moving earlier', () => {
	/** nights of the same bedtime: this many recent ones, then the rest, as the stats read them */
	function bedtimes(recent: string, older: string, n = 6): Partial<Checkin>[] {
		return Array.from({ length: n }, (_, i) => ({ slept_at: i < Math.min(3, Math.ceil(n / 2)) ? recent : older }));
	}

	it('says how far, in minutes', () => {
		// 23:20 against midnight is forty minutes earlier, across midnight
		const n = note(thisWeek(bedtimes('23:20', '00:00')))!;
		expect(n.lines[0]).toMatchObject({ kind: 'bedtime', n: 6 });
		expect(n.lines[0]!.text).toContain('40 minutes');
	});

	it('says it in hours once it is a long way, to the half hour', () => {
		expect(note(thisWeek(bedtimes('22:30', '00:00')))!.lines[0]!.text).toContain('1.5 hours');
		expect(note(thisWeek(bedtimes('22:00', '00:00')))!.lines[0]!.text).toContain('2 hours');
		expect(note(thisWeek(bedtimes('23:00', '00:00')))!.lines[0]!.text).toContain('60 minutes');
	});

	it('is not said when bedtime moved later, or hardly moved', () => {
		expect(note(thisWeek(bedtimes('00:30', '23:30')))).toBeNull();
		expect(note(thisWeek(bedtimes('23:40', '00:00')))).toBeNull();
		expect(note(thisWeek(bedtimes('00:00', '00:00')))).toBeNull();
	});

	it('wants half an hour, and no less', () => {
		expect(kinds(note(thisWeek(bedtimes('23:30', '00:00'))))).toEqual(['bedtime']);
		expect(kinds(note(thisWeek(bedtimes('23:35', '00:00'))))).toEqual([]);
	});

	it('needs four bedtimes to see a direction', () => {
		expect(note(thisWeek(bedtimes('22:00', '00:00', 3)))).toBeNull();
		expect(note(thisWeek(bedtimes('22:00', '00:00', 4)))).not.toBeNull();
	});

	it('rounds a long way to the half hour', () => {
		// 22:18 against midnight is 102 minutes earlier, which she says as an hour and a half
		expect(note(thisWeek(bedtimes('22:18', '00:00')))!.lines[0]!.text).toContain('1.5 hours');
	});

	it('does not treat midnight as a cliff', () => {
		// 00:30 then 23:50 is forty minutes earlier, not twenty-three hours
		const n = note(thisWeek(bedtimes('23:50', '00:30')))!;
		expect(n.lines[0]!.text).toContain('40 minutes');
	});
});

describe('which two it says', () => {
	const goodNights = nights(8, 8, 8, 8, 8, 8);
	const whole: Partial<Checkin> = { meals: { b: true, l: true, s: null, d: true } };

	it('says at most two, about different parts of the week', () => {
		expect(MAX_LINES).toBe(2);
		const rows = thisWeek(goodNights.map((r, i) => ({ ...r, ...whole, slept_at: minToHHMM(23 * 60 + (i < 3 ? 0 : 40)) })));
		const n = note(rows, [windDown(0), windDown(1), windDown(2), windDown(3), windDown(4)])!;
		expect(n.lines).toHaveLength(2);
		const [a, b] = n.lines;
		expect(a!.kind).not.toBe(b!.kind);
	});

	it('does not say two things about sleep', () => {
		// long nights, a longest night that beat the week before, and an earlier bedtime: all sleep
		const rows = [
			...thisWeek(goodNights.map((r, i) => ({ ...r, slept_at: i < 3 ? '22:30' : '00:00' }))),
			...weekBefore(nights(6.5, 6, 6))
		];
		const n = note(rows)!;
		expect(n.lines).toHaveLength(1);
		expect(n.lines[0]!.kind).toBe('sleep');
	});

	it('leads with whatever was good most of the time, then the best of another part', () => {
		// meals went well on 4 of 4 days, nights on 3 of 5: the meals come first
		const rows = thisWeek([
			{ sleep_hours: 8, ...whole },
			{ sleep_hours: 8, ...whole },
			{ sleep_hours: 8, ...whole },
			{ sleep_hours: 5, ...whole },
			{ sleep_hours: 5 }
		]);
		expect(kinds(note(rows))).toEqual(['meals', 'sleep']);
	});

	it('puts a clear change after a week that was good all the way through', () => {
		const rows = [...thisWeek(goodNights), ...weekBefore(nights(6.5, 6, 6))];
		expect(kinds(note(rows, [windDown(0), windDown(1)]))).toEqual(['sleep', 'wind_down']);
	});

	it('never lets wind-downs outrank a week of long nights, however many evenings were marked', () => {
		const marks = [0, 1, 2, 3, 4, 5, 6].map((ago) => windDown(ago));
		expect(kinds(note(thisWeek(goodNights), marks))).toEqual(['sleep', 'wind_down']);
	});

	it('puts a clear change before a strength that held on most days but not all of them', () => {
		const missing: Partial<Checkin> = { meals: { b: false, l: true, s: null, d: true } };
		// meals went well on 3 of 5 days, and the longest night beat the week before by a whole hour
		const rows = [
			...thisWeek([
				{ sleep_hours: 8.5, ...whole },
				{ sleep_hours: 5.5, ...whole },
				{ sleep_hours: 6, ...whole },
				{ sleep_hours: 6.2, ...missing },
				{ sleep_hours: 6.4, ...missing }
			]),
			...weekBefore(nights(7.5, 6, 6.5))
		];
		expect(kinds(note(rows))).toEqual(['best_night', 'meals']);
	});

	it('breaks a tie the same way every time', () => {
		// four wind-downs weigh the same as a change for the better; the wind-down is listed first
		const rows = [...thisWeek(nights(8.5, 5.5, 6, 6.2)), ...weekBefore(nights(7.5, 6, 6.5))];
		const marks = [windDown(0), windDown(1), windDown(2), windDown(3)];
		expect(kinds(note(rows, marks))).toEqual(['wind_down', 'best_night']);
		expect(kinds(note(rows, marks.slice().reverse()))).toEqual(['wind_down', 'best_night']);
	});

	it('is the same note for the same week, every time it is asked', () => {
		const rows = [...thisWeek(goodNights.map((r) => ({ ...r, ...whole }))), ...weekBefore(nights(6, 6, 6))];
		expect(note(rows)).toEqual(note(rows));
	});

	it('joins its lines one to a row, and names the week it is for', () => {
		const rows = thisWeek(goodNights.map((r) => ({ ...r, ...whole })));
		const n = note(rows)!;
		expect(n.week).toBe(TODAY);
		expect(n.text).toBe(n.lines.map((l) => l.text).join('\n'));
		expect(n.text.split('\n')).toHaveLength(n.lines.length);
	});
});

describe('her words', () => {
	/** what the tests hold every line to: a gap, a score, a streak or a verdict has no place in it */
	const BANNED =
		/\b(streak|score|scores|points?|goals?|targets?|miss|missed|missing|skip|skipped|fail|failed|failure|behind|lazy|waste|wasted|worse|worst|poor|bad|late|only|but|except|however|unfortunately|not|no|never|nothing|none|less|fewer|short|low|gap|gaps|lack|yet|should|must|need|try|improve|improvement|better|average|rank|record|compared)\b/i;

	const FILL: Record<StrengthKind, Record<string, string | number>[]> = {
		sleep: [
			{ k: 3, n: 3, h: GOOD_SLEEP_HOURS },
			{ k: 5, n: 6, h: GOOD_SLEEP_HOURS },
			{ k: 7, n: 7, h: GOOD_SLEEP_HOURS }
		],
		best_night: [{ x: '7', n: 3 }, { x: '8.5', n: 6 }, { x: '10', n: 7 }],
		meals: [{ k: 3, n: 3 }, { k: 5, n: 6 }, { k: 7, n: 7 }],
		wind_down: [{ k: 2 }, { k: 4 }, { k: 7 }],
		bedtime: [
			{ m: '30 minutes', n: 4 },
			{ m: '40 minutes', n: 6 },
			{ m: '1.5 hours', n: 7 }
		]
	};

	const REQUIRED: Record<StrengthKind, string[]> = {
		sleep: ['k', 'n', 'h'],
		best_night: ['x', 'n'],
		meals: ['k', 'n'],
		wind_down: ['k'],
		bedtime: ['m', 'n']
	};

	const fill = (template: string, values: Record<string, string | number>): string =>
		template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));

	it('has a few ways of saying each thing, and none twice', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			const pool = LINE_POOLS[kind];
			expect(pool.length, kind).toBeGreaterThanOrEqual(3);
			expect(new Set(pool).size, kind).toBe(pool.length);
		}
	});

	it('puts every number it needs in every way of saying it', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			for (const template of LINE_POOLS[kind]) {
				for (const key of REQUIRED[kind]) expect(template, `${kind}: ${template}`).toContain(`{${key}}`);
				const used = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
				for (const key of used) expect(REQUIRED[kind], `${kind}: ${template}`).toContain(key);
			}
		}
	});

	it('is lowercase and ends in a full stop, like everything else she says', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			for (const template of LINE_POOLS[kind]) {
				expect(template, template).toBe(template.toLowerCase());
				expect(template, template).toMatch(/\.$/);
				expect(template, template).not.toMatch(/\s{2,}| [.,!?]/);
			}
		}
	});

	it('survives the scorekeeping filter unchanged, and the check on her prose, in every way of saying it', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			for (const template of LINE_POOLS[kind]) {
				for (const values of FILL[kind]) {
					const line = fill(template, values);
					expect(deScorekeep(line), line).toBe(line);
					expect(validateMomProse(line).ok, line).toBe(true);
				}
			}
		}
	});

	it('says nothing about a gap, a score, a streak or a verdict, in any way of saying it', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			for (const template of LINE_POOLS[kind]) {
				expect(template, template).not.toMatch(BANNED);
			}
		}
	});

	it('leaves no placeholder, and no undefined or NaN, once filled', () => {
		for (const kind of Object.keys(LINE_POOLS) as StrengthKind[]) {
			for (const template of LINE_POOLS[kind]) {
				for (const values of FILL[kind]) {
					expect(fill(template, values), template).not.toMatch(/[{}]|undefined|NaN|null/);
				}
			}
		}
	});

	it('picks its words by the week, so a week reads the same on every reload and other weeks can read differently', () => {
		const rows = (today: string) =>
			thisWeek(nights(8, 8, 8, 8, 8, 8)).map((c) => ({ ...c, local_date: new Date(Date.parse(`${today}T00:00:00Z`) - (Number(c.id.slice(1))) * 86400000).toISOString().slice(0, 10) }));
		const texts = new Set<string>();
		for (let week = 0; week < 30; week++) {
			const sunday = new Date(Date.parse(`${TODAY}T00:00:00Z`) - week * 7 * 86400000).toISOString().slice(0, 10);
			const a = note(rows(sunday), [], sunday)!.text;
			expect(note(rows(sunday), [], sunday)!.text).toBe(a);
			texts.add(a.replace(/\d+/g, '#'));
		}
		// three ways to say it, and thirty weeks, so all three turn up
		expect(texts.size).toBe(LINE_POOLS.sleep.length);
	});
});

/** a small seeded generator, so a failure here is a week that can be written down */
function prng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomWeeks(seed: number): { checkins: Checkin[]; followups: Followup[] } {
	const r = prng(seed);
	const good = r() < 0.6;
	const slot = (): boolean | null => (r() < 0.25 ? null : r() < (good ? 0.9 : 0.5));
	const checkins: Checkin[] = [];
	for (let ago = 0; ago < 14; ago++) {
		if (r() < 0.2) continue;
		checkins.push(
			checkin(ago, {
				sleep_hours: r() < 0.15 ? null : Math.round((good ? 5.5 + r() * 4 : 3.5 + r() * 4) * 10) / 10,
				slept_at: r() < 0.2 ? null : minToHHMM(Math.floor(r() * 1440)),
				meals: r() < 0.2 ? null : { b: slot(), l: slot(), s: slot(), d: slot() }
			})
		);
	}
	const followups: Followup[] = [];
	for (let ago = 0; ago < 10; ago++) {
		if (r() < 0.5) followups.push(windDown(ago, { followed: r() < 0.6 ? 'yes' : r() < 0.5 ? 'no' : 'na' }));
	}
	return { checkins, followups };
}

describe('over hundreds of different weeks', () => {
	const BANNED =
		/\b(streak|score|scores|points?|goals?|targets?|miss|missed|missing|skip|skipped|fail|failed|failure|behind|lazy|waste|wasted|worse|worst|poor|bad|late|only|but|except|however|unfortunately|not|no|never|nothing|none|less|fewer|short|low|gap|gaps|lack|yet|should|must|need|try|improve|improvement|better|average|rank|record|compared)\b/i;
	const weeks = Array.from({ length: 600 }, (_, seed) => ({ seed, ...randomWeeks(seed) }));
	const notes = weeks.map((w) => ({ ...w, note: note(w.checkins, w.followups) }));

	it('is not vacuous: some weeks have something to say and some do not', () => {
		const said = notes.filter((n) => n.note).length;
		expect(said).toBeGreaterThan(60);
		expect(said).toBeLessThan(540);
	});

	it('says something only about a week she knows at least four days of', () => {
		for (const { seed, checkins, note: n } of notes) {
			const known = new Set(checkins.filter((c) => c.local_date >= day(6)).map((c) => c.local_date)).size;
			if (n) expect(known, `seed ${seed}`).toBeGreaterThanOrEqual(MIN_KNOWN_DAYS);
		}
	});

	it('says one or two things, about different parts of the week', () => {
		for (const { seed, note: n } of notes) {
			if (!n) continue;
			expect(n.lines.length, `seed ${seed}`).toBeGreaterThanOrEqual(1);
			expect(n.lines.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_LINES);
			expect(new Set(n.lines.map((l) => l.kind)).size, `seed ${seed}`).toBe(n.lines.length);
		}
	});

	it('shows, in every line, the number of days it is about, and how many of them were good', () => {
		for (const { seed, note: n } of notes) {
			for (const line of n?.lines ?? []) {
				expect(line.text, `seed ${seed}: ${line.text}`).toMatch(new RegExp(`(^|[^\\d.])${line.n}([^\\d]|$)`));
				if (line.k !== undefined) {
					expect(line.text, `seed ${seed}: ${line.text}`).toMatch(new RegExp(`(^|[^\\d.])${line.k}([^\\d]|$)`));
					expect(line.k, `seed ${seed}`).toBeLessThanOrEqual(line.n);
					expect(line.k, `seed ${seed}`).toBeGreaterThan(0);
				}
				expect(line.n, `seed ${seed}`).toBeGreaterThanOrEqual(2);
			}
		}
	});

	it('never lets a line through that the scorekeeping filter would change, or her prose check would refuse', () => {
		for (const { seed, note: n } of notes) {
			for (const line of n?.lines ?? []) {
				expect(deScorekeep(line.text), `seed ${seed}`).toBe(line.text);
				expect(validateMomProse(line.text).ok, `seed ${seed}: ${line.text}`).toBe(true);
			}
			if (n) expect(deScorekeep(n.text), `seed ${seed}`).toBe(n.text);
		}
	});

	it('never says a word from the list of things it must not say', () => {
		for (const { seed, note: n } of notes) {
			for (const line of n?.lines ?? []) expect(line.text, `seed ${seed}`).not.toMatch(BANNED);
		}
	});

	it('is the same note twice, for the same week', () => {
		for (const { seed, checkins, followups, note: n } of notes.slice(0, 120)) {
			expect(note(checkins, followups), `seed ${seed}`).toEqual(n);
		}
	});

	it('is the same note whatever order the rows arrive in', () => {
		for (const { seed, checkins, followups, note: n } of notes.slice(0, 120)) {
			expect(note(checkins.slice().reverse(), followups.slice().reverse()), `seed ${seed}`).toEqual(n);
		}
	});

	it('never leaves a placeholder or a broken number in', () => {
		for (const { seed, note: n } of notes) {
			if (n) expect(n.text, `seed ${seed}`).not.toMatch(/[{}]|undefined|NaN|null|Infinity/);
		}
	});
});

describe('a week that only has bad news in it', () => {
	it('is never turned into a note, in any of a thousand shapes', () => {
		const r = prng(7);
		for (let i = 0; i < 1000; i++) {
			const rows = Array.from({ length: 7 }, (_, ago) =>
				checkin(ago, {
					sleep_hours: Math.round((3 + r() * 3.9) * 10) / 10,
					// a bedtime that wobbles by ten minutes either way and goes nowhere
					slept_at: minToHHMM(120 + Math.floor(r() * 21) - 10),
					meals: { b: r() < 0.5 ? false : null, l: false, s: r() < 0.5 ? false : null, d: false }
				})
			);
			expect(note(rows), `shape ${i}`).toBeNull();
		}
	});

	it('still finds the one good thing in a rough week, and says only that', () => {
		// short nights and skipped dinners, and a bedtime that has crept earlier: that part is true and kind to say
		const rows = thisWeek(
			[0, 1, 2, 3, 4, 5].map((i) => ({
				sleep_hours: 5,
				slept_at: i < 3 ? '01:20' : '02:10',
				meals: { b: false, l: true, s: null, d: false } as Meals
			}))
		);
		const n = note(rows)!;
		expect(kinds(n)).toEqual(['bedtime']);
		expect(n.text).not.toMatch(/\b(5|five)\b hours|sleep/);
	});
});

describe('the demo personas', () => {
	function noteFor(key: string) {
		const built = PERSONAS.find((p) => p.key === key)!.build(TZ);
		const rows: Checkin[] = built.checkins.map((c) => ({
			id: `${key}-${c.local_date}`,
			user_id: 'demo',
			created_at: `${c.local_date}T20:00:00Z`,
			...c
		}));
		return buildWeeklyNote(rows, [], TZ, localDateInTz(TZ));
	}

	it('gives the one that is getting steadier a note, with the two things that are true of that week', () => {
		const n = noteFor('steadier')!;
		expect(kinds(n)).toEqual(['sleep', 'meals']);
		expect(n.lines[0]).toMatchObject({ k: 6, n: 6 });
		expect(n.lines[1]).toMatchObject({ k: 5, n: 6 });
	});

	it('gives none of the others one, which is the point of them', () => {
		for (const key of ['fresh', 'night-owl', 'exam-crunch', 'ghost', 'nine-to-five']) {
			expect(noteFor(key), key).toBeNull();
		}
	});
});

describe('asking for a note that is not there', () => {
	it('counts the days of the week she was told about, each once, and none from outside it', () => {
		const rows = [...thisWeek(nights(8, 8, 8)), checkin(2, { sleep_hours: 6 }), ...weekBefore(nights(8, 8, 8, 8)), checkin(-1)];
		expect(knownDaysInWeek(rows, TODAY)).toBe(3);
		expect(knownDaysInWeek([], TODAY)).toBe(0);
		expect(knownDaysInWeek(thisWeek(nights(8, 8, 8, 8, 8, 8, 8)), TODAY)).toBe(7);
	});

	it('says one thing when there are too few days, and another when there is simply no note', () => {
		expect(noNoteMessage(0)).toMatch(/few more of your days/);
		expect(noNoteMessage(MIN_KNOWN_DAYS - 1)).toMatch(/few more of your days/);
		expect(noNoteMessage(MIN_KNOWN_DAYS)).toMatch(/no note for this week/);
		expect(noNoteMessage(7)).toMatch(/next sunday/);
	});

	it('does not pass a verdict either way', () => {
		for (const known of [0, 3, 4, 7]) {
			const message = noNoteMessage(known);
			expect(deScorekeep(message)).toBe(message);
			expect(validateMomProse(message).ok).toBe(true);
			expect(message).not.toMatch(/\b(streak|score|miss(?:ed)?|skip(?:ped)?|fail(?:ed)?|bad|poor|worse|nothing good|only)\b/i);
		}
	});
});
