import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_NUDGE_PREFS,
	DEFAULT_WIND_DOWN_MIN,
	MAX_NUDGES_PER_DAY,
	MEAL_LEAD_MIN,
	NUDGE_COPY,
	NUDGE_TEST_LINE,
	NUDGE_TITLE,
	WIND_DOWN_GRACE_MIN,
	dueNudges,
	normalizePrefs,
	nudgeBody,
	nudgeId,
	type NudgeInput,
	type NudgePrefs
} from './nudges';
import { deScorekeep } from '../llm/dialogue';
import { validateMomProse } from '../llm/guard';

const DATE = '2026-03-10';
const ALL: NudgePrefs = { meals: true, bedtime: true };

/** 07:30-09:30 breakfast, 12:30-14:30 lunch, 19:30-21:30 dinner, bed 23:30, up 07:00 */
const profile = {
	target_bed: '23:30',
	target_wake: '07:00',
	mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' }
};

const at = (hhmm: string): number => {
	const [h, m] = hhmm.split(':').map(Number);
	return h * 60 + m;
};

function input(over: Partial<NudgeInput> & { time: string }): NudgeInput {
	const { time, ...rest } = over;
	return {
		date: DATE,
		minutes: at(time),
		profile,
		blocks: [],
		marked: [],
		meals: null,
		prefs: ALL,
		sent: [],
		...rest
	};
}

const ids = (n: ReturnType<typeof dueNudges>) => n.map((x) => x.id);

describe('what is off by default', () => {
	it('says nothing until somebody turns it on', () => {
		expect(DEFAULT_NUDGE_PREFS).toEqual({ meals: false, bedtime: false });
		for (const time of ['09:10', '13:50', '21:10', '22:50']) {
			expect(dueNudges(input({ time, prefs: DEFAULT_NUDGE_PREFS }))).toEqual([]);
		}
	});

	it('respects each kind on its own', () => {
		expect(ids(dueNudges(input({ time: '09:10', prefs: { meals: false, bedtime: true } })))).toEqual([]);
		expect(ids(dueNudges(input({ time: '22:50', prefs: { meals: true, bedtime: false } })))).toEqual([]);
		expect(ids(dueNudges(input({ time: '09:10', prefs: { meals: true, bedtime: false } })))).toEqual([`${DATE}:meal:b`]);
		expect(ids(dueNudges(input({ time: '22:50', prefs: { meals: false, bedtime: true } })))).toEqual([`${DATE}:wind_down`]);
	});
});

describe('meal nudges: before a window shuts', () => {
	it('opens half an hour before the window shuts, and is gone when it has', () => {
		expect(MEAL_LEAD_MIN).toBe(30);
		expect(dueNudges(input({ time: '08:59' }))).toEqual([]);
		expect(ids(dueNudges(input({ time: '09:00' })))).toEqual([`${DATE}:meal:b`]);
		expect(ids(dueNudges(input({ time: '09:29' })))).toEqual([`${DATE}:meal:b`]);
		// the window has shut: a nudge now would be a reminder of something that is over
		expect(dueNudges(input({ time: '09:30' }))).toEqual([]);
	});

	it('does the same for lunch and dinner, and names when it shuts', () => {
		const lunch = dueNudges(input({ time: '14:10' }));
		expect(lunch).toHaveLength(1);
		expect(lunch[0]).toMatchObject({ kind: 'meal', slot: 'l', id: `${DATE}:meal:l`, title: NUDGE_TITLE, url: '/dashboard' });
		expect(lunch[0]!.body).toContain('14:30');

		const dinner = dueNudges(input({ time: '21:05' }));
		expect(dinner[0]).toMatchObject({ slot: 'd' });
		expect(dinner[0]!.body).toContain('21:30');
	});

	it('is not due in the middle of a long window, only at the end of it', () => {
		for (const time of ['07:30', '08:00', '08:45']) expect(dueNudges(input({ time }))).toEqual([]);
	});

	it('starts when a short window opens, if that is later than half an hour before', () => {
		const short = { ...profile, mess: { ...profile.mess, breakfast: '09:00-09:20' } };
		expect(dueNudges(input({ time: '08:59', profile: short }))).toEqual([]);
		expect(ids(dueNudges(input({ time: '09:00', profile: short })))).toEqual([`${DATE}:meal:b`]);
		expect(dueNudges(input({ time: '09:20', profile: short }))).toEqual([]);
	});

	it('handles a window that runs past midnight', () => {
		const late = { ...profile, target_bed: '03:00', target_wake: '11:00', mess: { ...profile.mess, dinner: '22:00-00:30' } };
		expect(dueNudges(input({ time: '23:45', profile: late }))).toEqual([]);
		expect(ids(dueNudges(input({ time: '00:10', profile: late })))).toEqual([`${DATE}:meal:d`]);
		expect(dueNudges(input({ time: '00:30', profile: late }))).toEqual([]);
	});

	describe('does not mention what she already knows', () => {
		it('a meal she has been told about, whichever way', () => {
			expect(dueNudges(input({ time: '09:10', meals: { b: true, l: null, s: null, d: null } }))).toEqual([]);
			// "skipped breakfast" is information too. Telling them to eat it now helps nobody
			expect(dueNudges(input({ time: '09:10', meals: { b: false, l: null, s: null, d: null } }))).toEqual([]);
		});

		it('but not a different meal', () => {
			expect(ids(dueNudges(input({ time: '09:10', meals: { b: null, l: true, s: null, d: true } })))).toEqual([`${DATE}:meal:b`]);
		});

		it('unknown is not zero: an unrecorded meal is not a skipped one, so she can still ask', () => {
			expect(ids(dueNudges(input({ time: '09:10', meals: { b: null, l: null, s: null, d: null } })))).toEqual([`${DATE}:meal:b`]);
			expect(ids(dueNudges(input({ time: '09:10', meals: {} })))).toEqual([`${DATE}:meal:b`]);
		});

		it('a meal block in today\'s plan that was marked, done or skipped', () => {
			const blocks = [{ start: '08:00', end: '08:30', action: 'eat_meal' }];
			expect(dueNudges(input({ time: '09:10', blocks, marked: ['08:00-08:30'] }))).toEqual([]);
			// not marked: still worth asking
			expect(ids(dueNudges(input({ time: '09:10', blocks, marked: [] })))).toEqual([`${DATE}:meal:b`]);
		});

		it('only a marked meal block that is in that window', () => {
			// the marked block is lunch; breakfast is still open
			const blocks = [{ start: '13:00', end: '13:30', action: 'eat_meal' }];
			expect(ids(dueNudges(input({ time: '09:10', blocks, marked: ['13:00-13:30'] })))).toEqual([`${DATE}:meal:b`]);
			// and a marked block that is not a meal does not stand in for one
			const study = [{ start: '08:00', end: '08:30', action: 'study_block' }];
			expect(ids(dueNudges(input({ time: '09:10', blocks: study, marked: ['08:00-08:30'] })))).toEqual([`${DATE}:meal:b`]);
		});
	});
});

describe('the wind-down nudge', () => {
	const blocks = [{ start: '22:45', end: '23:15', action: 'wind_down' }];

	it('is for the start of the block, for a few minutes', () => {
		expect(WIND_DOWN_GRACE_MIN).toBe(20);
		expect(dueNudges(input({ time: '22:44', blocks }))).toEqual([]);
		expect(ids(dueNudges(input({ time: '22:45', blocks })))).toEqual([`${DATE}:wind_down`]);
		expect(ids(dueNudges(input({ time: '23:04', blocks })))).toEqual([`${DATE}:wind_down`]);
		// twenty minutes in, it is no longer the start of the evening
		expect(dueNudges(input({ time: '23:05', blocks }))).toEqual([]);
	});

	it('does not outlast a block that is shorter than that', () => {
		const brief = [{ start: '22:45', end: '22:55', action: 'wind_down' }];
		expect(ids(dueNudges(input({ time: '22:54', blocks: brief })))).toEqual([`${DATE}:wind_down`]);
		expect(dueNudges(input({ time: '22:55', blocks: brief }))).toEqual([]);
	});

	it('is dropped once the block has been marked', () => {
		expect(dueNudges(input({ time: '22:50', blocks, marked: ['22:45-23:15'] }))).toEqual([]);
	});

	it('falls back to forty-five minutes before target bed when there is no plan', () => {
		expect(DEFAULT_WIND_DOWN_MIN).toBe(45);
		// 23:30 - 45 = 22:45
		expect(dueNudges(input({ time: '22:44' }))).toEqual([]);
		expect(ids(dueNudges(input({ time: '22:45' })))).toEqual([`${DATE}:wind_down`]);
	});

	it('follows the plan rather than the target when the plan has moved it', () => {
		const earlier = [{ start: '21:30', end: '22:00', action: 'wind_down' }];
		expect(ids(dueNudges(input({ time: '21:40', blocks: earlier })))).toEqual([`${DATE}:wind_down`]);
		// and the default time is not also said
		expect(dueNudges(input({ time: '22:50', blocks: earlier }))).toEqual([]);
	});

	it('has a body that is hers and does not name a time', () => {
		const [n] = dueNudges(input({ time: '22:50', blocks }));
		expect(NUDGE_COPY.wind_down).toContain(n!.body);
		expect(n!.kind).toBe('wind_down');
		expect(n!.slot).toBeUndefined();
	});
});

describe('never while she is meant to be asleep', () => {
	it('says nothing inside the sleep block of the plan', () => {
		// a night shift: asleep through the afternoon, so the lunch window is hers to sleep through
		const blocks = [{ start: '08:00', end: '16:00', action: 'sleep' }];
		const shift = { ...profile, mess: { ...profile.mess, lunch: '12:30-14:30' } };
		expect(dueNudges(input({ time: '14:10', blocks, profile: shift }))).toEqual([]);
		// awake again, the same window is fair game
		const awake = [{ start: '20:00', end: '04:00', action: 'sleep' }];
		expect(ids(dueNudges(input({ time: '14:10', blocks: awake, profile: shift })))).toEqual([`${DATE}:meal:l`]);
	});

	it('uses the targets when there is no plan', () => {
		const night = { ...profile, mess: { ...profile.mess, dinner: '22:30-23:50' } };
		// due from 23:20, half an hour before this window shuts at 23:50. 23:35 is after target bed
		expect(dueNudges(input({ time: '23:35', profile: night }))).toEqual([]);
		// 23:25 is due and still before it
		expect(ids(dueNudges(input({ time: '23:25', profile: night })))).toEqual([`${DATE}:meal:d`]);
	});

	it('the sweep: across a whole day, nothing is due between bed and wake', () => {
		const dueMinutes: number[] = [];
		for (let m = 0; m < 1440; m++) {
			if (dueNudges({ ...input({ time: '00:00' }), minutes: m }).length > 0) dueMinutes.push(m);
		}
		for (const m of dueMinutes) {
			const asleep = m >= at('23:30') || m < at('07:00');
			expect(asleep, `${Math.floor(m / 60)}:${m % 60} is inside sleep`).toBe(false);
		}
		expect(dueMinutes.length).toBeGreaterThan(0);
	});
});

describe('a day, minute by minute', () => {
	/** every minute at which this kind of nudge is due, with nothing sent, marked or recorded */
	function dueMinutes(kind: 'meal' | 'wind_down', slot?: string): number[] {
		const out: number[] = [];
		for (let m = 0; m < 1440; m++) {
			const found = dueNudges({ ...input({ time: '00:00' }), minutes: m });
			if (found.some((n) => n.kind === kind && (slot === undefined || n.slot === slot))) out.push(m);
		}
		return out;
	}
	const range = (from: string, to: string): number[] =>
		Array.from({ length: at(to) - at(from) }, (_, i) => at(from) + i);

	it('breakfast is due for the half hour before it shuts, and only then', () => {
		expect(dueMinutes('meal', 'b')).toEqual(range('09:00', '09:30'));
	});

	it('lunch and dinner likewise', () => {
		expect(dueMinutes('meal', 'l')).toEqual(range('14:00', '14:30'));
		expect(dueMinutes('meal', 'd')).toEqual(range('21:00', '21:30'));
	});

	it('wind-down is due for twenty minutes from forty-five before bed', () => {
		expect(dueMinutes('wind_down')).toEqual(range('22:45', '23:05'));
	});

	it('is, in all, a little under two hours a day out of twenty-four', () => {
		let total = 0;
		for (let m = 0; m < 1440; m++) if (dueNudges({ ...input({ time: '00:00' }), minutes: m }).length > 0) total++;
		expect(total).toBe(30 + 30 + 30 + 20);
	});
});

describe('how often', () => {
	it('never says the same thing twice in a day', () => {
		const sent = [`${DATE}:meal:b`];
		expect(dueNudges(input({ time: '09:10', sent }))).toEqual([]);
		// but another day's id is not this day's
		expect(ids(dueNudges(input({ time: '09:10', sent: ['2026-03-09:meal:b'] })))).toEqual([`${DATE}:meal:b`]);
	});

	it('says at most five in a day, however much is due', () => {
		expect(MAX_NUDGES_PER_DAY).toBe(5);
		expect(dueNudges(input({ time: '09:10', sent: ['a', 'b', 'c', 'd', 'e'] }))).toEqual([]);
	});

	it('is still silent, not odd, when more has been sent than the cap allows', () => {
		// three windows all closing at 09:30, so three meal nudges are due at once: the case where a
		// negative allowance would let some through
		const crowded = { ...profile, mess: { breakfast: '08:00-09:30', lunch: '08:00-09:30', dinner: '08:00-09:30' } };
		expect(dueNudges(input({ time: '09:10', profile: crowded }))).toHaveLength(3);
		expect(dueNudges(input({ time: '09:10', profile: crowded, sent: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }))).toEqual([]);
		// and the allowance counts down: three due, two sent, three left
		expect(dueNudges(input({ time: '09:10', profile: crowded, sent: ['a', 'b'] }))).toHaveLength(3);
		expect(dueNudges(input({ time: '09:10', profile: crowded, sent: ['a', 'b', 'c', 'd'] }))).toHaveLength(1);
	});

	it('keeps the oldest first when the cap cuts the rest', () => {
		// dinner shuts at 22:30, so it is due from 22:00 (30 min lead); wind-down starts 22:00
		const evening = { ...profile, mess: { ...profile.mess, dinner: '21:50-22:30' }, target_bed: '22:45' };
		const blocks = [{ start: '22:00', end: '22:30', action: 'wind_down' }];
		const both = dueNudges(input({ time: '22:10', profile: evening, blocks }));
		expect(both.map((n) => n.kind).sort()).toEqual(['meal', 'wind_down']);
		const sentFour = ['1', '2', '3', '4'];
		const one = dueNudges(input({ time: '22:10', profile: evening, blocks, sent: sentFour }));
		expect(one).toHaveLength(1);
	});

	it('puts the one that has waited longest first', () => {
		// dinner became due at 21:00, wind-down at 21:20
		const p = { ...profile, mess: { ...profile.mess, dinner: '20:30-21:30' } };
		const blocks = [{ start: '21:20', end: '21:50', action: 'wind_down' }];
		const both = dueNudges(input({ time: '21:25', profile: p, blocks }));
		expect(both.map((n) => n.kind)).toEqual(['meal', 'wind_down']);
	});
});

describe('bad data', () => {
	it('skips a window it cannot read rather than throwing', () => {
		const broken = {
			...profile,
			mess: { breakfast: 'whenever', lunch: '12:30', dinner: '25:00-26:00' }
		};
		expect(() => dueNudges(input({ time: '09:10', profile: broken }))).not.toThrow();
		expect(dueNudges(input({ time: '09:10', profile: broken }))).toEqual([]);
	});

	it('says nothing for a clock it cannot read', () => {
		expect(dueNudges({ ...input({ time: '09:10' }), minutes: Number.NaN })).toEqual([]);
	});

	it('copes with a profile with no usable bed time', () => {
		const noBed = { ...profile, target_bed: '', target_wake: '' };
		expect(() => dueNudges(input({ time: '22:50', profile: noBed }))).not.toThrow();
		expect(dueNudges(input({ time: '22:50', profile: noBed }))).toEqual([]);
	});
});

describe('prefs', () => {
	it('reads anything, and only ever turns on what is exactly true', () => {
		expect(normalizePrefs({ meals: true, bedtime: false })).toEqual({ meals: true, bedtime: false });
		expect(normalizePrefs(null)).toEqual(DEFAULT_NUDGE_PREFS);
		expect(normalizePrefs('yes')).toEqual(DEFAULT_NUDGE_PREFS);
		expect(normalizePrefs({ meals: 'true', bedtime: 1 })).toEqual(DEFAULT_NUDGE_PREFS);
		expect(normalizePrefs({ meals: true })).toEqual({ meals: true, bedtime: false });
		// a key from the future is dropped, not carried
		expect(normalizePrefs({ meals: true, bedtime: true, weekly: true })).toEqual({ meals: true, bedtime: true });
	});
});

describe('ids', () => {
	it('are per day and per thing', () => {
		expect(nudgeId(DATE, 'meal', 'b')).toBe('2026-03-10:meal:b');
		expect(nudgeId(DATE, 'wind_down')).toBe('2026-03-10:wind_down');
		expect(nudgeId('2026-03-11', 'meal', 'b')).not.toBe(nudgeId(DATE, 'meal', 'b'));
	});
});

describe('what she says', () => {
	const lines: { key: keyof typeof NUDGE_COPY | 'test'; line: string }[] = [
		...(Object.entries(NUDGE_COPY) as [keyof typeof NUDGE_COPY, readonly string[]][]).flatMap(([key, pool]) =>
			pool.map((line) => ({ key, line }))
		),
		// the line "send me a test" uses is held to the same rules as the real ones
		{ key: 'test', line: NUDGE_TEST_LINE }
	];

	it('is the same for the same day and thing, and not always the same across days', () => {
		expect(nudgeBody('b', DATE, '09:30')).toBe(nudgeBody('b', DATE, '09:30'));
		const seen = new Set<string>();
		for (let d = 1; d <= 60; d++) seen.add(nudgeBody('wind_down', `2026-03-${String((d % 28) + 1).padStart(2, '0')}-${d}`));
		// every line in the pool gets said sometime, or the pool has dead lines in it
		expect(seen.size).toBe(NUDGE_COPY.wind_down.length);
	});

	it('always fills in the time a window shuts', () => {
		for (const slot of ['b', 'l', 'd'] as const) {
			for (let d = 1; d <= 30; d++) {
				const body = nudgeBody(slot, `2026-03-${String(d).padStart(2, '0')}`, '09:30');
				expect(body).not.toContain('{t}');
				expect(body).toContain('09:30');
			}
		}
	});

	it('every meal line names the time, and nothing else does', () => {
		for (const { key, line } of lines) {
			if (key === 'wind_down' || key === 'test') expect(line).not.toContain('{t}');
			else expect(line).toContain('{t}');
		}
	});

	it('is lowercase, short, and in her register', () => {
		for (const { line } of lines) {
			const spoken = line.replace('{t}', '09:30');
			expect(spoken, spoken).toBe(spoken.toLowerCase());
			expect(spoken.length, spoken).toBeLessThanOrEqual(90);
			expect(spoken.length, spoken).toBeGreaterThan(20);
			// the same filter her model replies go through
			expect(deScorekeep(spoken), spoken).toBe(spoken);
			expect(validateMomProse(spoken).ok, spoken).toBe(true);
		}
	});

	it('never counts, scolds, compares or assumes', () => {
		for (const { line } of lines) {
			const spoken = line.replace('{t}', 'xx:xx');
			expect(spoken, spoken).not.toMatch(/streak|missed|miss\b|failed|behind|overdue|late\b|again|still|haven'?t|didn'?t|forgot|should have|only|\bscore/i);
			// no numbers of its own: the time is the only one, and it comes from the student's setup
			expect(spoken.replace('xx:xx', ''), spoken).not.toMatch(/\d/);
		}
	});

	it('does not ask for more than a small thing', () => {
		for (const { line } of lines) expect(line, line).not.toMatch(/\bevery\b|\ball\b|\bmust\b|\bhave to\b/i);
	});
});

describe('portability', () => {
	// the push function runs this same file, copied into a Deno bundle where `../anything` is nothing
	const source = readFileSync(resolve(import.meta.dirname, 'nudges.ts'), 'utf8');

	it('has no imports', () => {
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(source).not.toMatch(/\brequire\(/);
		expect(source).not.toMatch(/\bimport\(/);
	});

	it('reaches for no browser or node global', () => {
		// prose is allowed to say "window" (a food window); code is not allowed to use one
		const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
		for (const banned of [/\b(window|document|navigator|globalThis|self)\b\./, /\blocalStorage\b/, /\bprocess\./, /\bBuffer\b/, /\bDeno\b/]) {
			expect(code, String(banned)).not.toMatch(banned);
		}
	});
});
