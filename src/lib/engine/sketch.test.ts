import { describe, expect, it } from 'vitest';
import {
	SKETCH_ID,
	SKETCH_MAX_AGE_MS,
	buildSketchPlan,
	isSketch,
	sketchFor,
	sketchIsStale,
	sketchLine
} from './sketch';
import { templatePlan } from '../llm/template';
import { deScorekeep } from '../llm/dialogue';
import { validateMomProse } from '../llm/guard';
import { PERSONAS } from '../../../dev-fixtures/personas';
import type { Checkin, Profile } from '../storage/types';
import type { Stats } from './stats';
import type { TodayInfo } from './context';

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
	mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' },
	diet_pref: 'veg',
	allergies: [],
	caffeine: 'low',
	timezone: 'UTC',
	created_at: ''
};

function stats(over: Partial<Stats> = {}): Stats {
	return {
		avg_sleep_hours_7d: { value: 5.5, n: 5 },
		sleep_debt_hours_7d: { value: 8, n: 5 },
		bedtime_drift_hours: { value: 1.2, n: 5 },
		nights_under_5h_14d: { value: 3, n: 9 },
		top_disturbance: { value: 'roommate_noise', n: 4 },
		skipped_meal_rate: { value: 0.6, n: 40 },
		worst_weekday: { value: 'wednesday', n: 3 },
		followed_rate_by_action: {},
		known_days_of_last_14: 9,
		days_since_last_checkin: 1,
		...over
	};
}

const noToday: TodayInfo = {
	classes: [],
	deadline_notes: null,
	sleep_so_far_hours: null,
	meals_so_far: { b: null, l: null, s: null, d: null },
	caffeine_last_at: null
};

/** a Tuesday, 09:00 UTC: inside the breakfast window, which is where a meal block can appear */
const NINE = new Date('2026-03-10T09:00:00Z');
const TODAY = '2026-03-10';

function checkin(over: Partial<Checkin> = {}): Checkin {
	return {
		id: 'c1',
		user_id: 'u1',
		local_date: TODAY,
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

describe('buildSketchPlan', () => {
	const args = { profile, stats: stats(), today: noToday, localDate: TODAY, now: NINE };

	it('wraps the deterministic planner: the sketch has exactly the blocks it would write', () => {
		const sketch = buildSketchPlan(args)!;
		expect(sketch.output.blocks).toEqual(templatePlan(profile, stats(), noToday, 9 * 60).blocks);
		expect(sketch.output.blocks.length).toBeGreaterThan(0);
	});

	it('is marked as a sketch, for the user it belongs to, on the day asked for', () => {
		const sketch = buildSketchPlan(args)!;
		expect(sketch.id).toBe(SKETCH_ID);
		expect(isSketch(sketch)).toBe(true);
		expect(sketch.user_id).toBe('u1');
		expect(sketch.local_date).toBe(TODAY);
		expect(sketch.as_of).toBe(NINE.toISOString());
	});

	it('does not look like the fallback, whose banner says the model was unreachable', () => {
		const sketch = buildSketchPlan(args)!;
		// the timeline prints that banner for exactly `template`
		expect(sketch.model_id).not.toBe('template');
		expect(sketch.model_id).toBe(SKETCH_ID);
		expect(sketch.fallback_reason).toBeNull();
	});

	it('says what it is, as the idle sketch, with no data note', () => {
		const sketch = buildSketchPlan(args)!;
		expect(sketch.output.summary).toBe(sketchLine(false));
		expect(sketch.output.data_note).toBeUndefined();
		expect(sketch.output.advice).toBeUndefined();
	});

	it('carries no flags, even when the planner would raise the heaviest one', () => {
		// the planner flags a rough fortnight with skipped meals as "worth talking to someone". that is
		// something for the plan she wrote having read the note, not for a placeholder to say
		const drafted = templatePlan(profile, stats(), noToday, 9 * 60);
		expect(drafted.flags).toContain('suggest_professional_help');
		expect(buildSketchPlan(args)!.output.flags).toEqual([]);
	});

	it('takes its basis from how much history there is', () => {
		const basisOf = (known: number) => buildSketchPlan({ ...args, stats: stats({ known_days_of_last_14: known }) })!.basis;
		expect(basisOf(0)).toBe('priors');
		expect(basisOf(3)).toBe('partial');
		expect(basisOf(9)).toBe('full');
	});

	it('is never saved by accident: it has no snapshot and supersedes nothing', () => {
		const sketch = buildSketchPlan(args)!;
		expect(sketch.context_snapshot).toBeNull();
		expect(sketch.supersedes_plan_id).toBeNull();
	});

	it('still draws something late at night, when only the tail of the day is left', () => {
		for (const at of ['2026-03-10T23:50:00Z', '2026-03-11T02:00:00Z']) {
			const sketch = buildSketchPlan({ ...args, now: new Date(at) })!;
			expect(sketch.output.blocks.map((b) => b.action)).toContain('sleep');
		}
	});

	it('is deterministic', () => {
		expect(buildSketchPlan(args)).toEqual(buildSketchPlan(args));
	});
});

describe('isSketch', () => {
	it('is true only for the sketch id', () => {
		expect(isSketch({ id: SKETCH_ID })).toBe(true);
		expect(isSketch({ id: 'a-real-uuid' })).toBe(false);
		expect(isSketch(null)).toBe(false);
		expect(isSketch(undefined)).toBe(false);
	});
});

describe('sketchFor', () => {
	it('reads what is already saved for today when there is no note', () => {
		const plain = sketchFor({ profile, checkins: [], now: NINE })!;
		expect(plain.output.blocks.some((b) => b.action === 'study_block')).toBe(false);

		const withDeadline = sketchFor({
			profile,
			checkins: [checkin({ notes: 'assignment due tomorrow' })],
			now: NINE
		})!;
		expect(withDeadline.output.blocks.some((b) => b.action === 'study_block')).toBe(true);
	});

	it('puts a note that is still being read into the draft', () => {
		const sketch = sketchFor({ profile, checkins: [], note: 'exam tomorrow and i have not started', now: NINE })!;
		expect(sketch.output.blocks.some((b) => b.action === 'study_block')).toBe(true);
	});

	it('plans a skipped meal that the note admits to', () => {
		const without = sketchFor({ profile, checkins: [], now: NINE })!;
		expect(without.output.blocks.some((b) => b.action === 'eat_meal')).toBe(false);

		const sketch = sketchFor({ profile, checkins: [], note: 'skipped breakfast again', now: NINE })!;
		const meal = sketch.output.blocks.find((b) => b.action === 'eat_meal');
		expect(meal).toBeDefined();
		expect(meal!.detail).toMatch(/breakfast/i);
	});

	it('plans around the recent sleep it can see, not around a blank slate', () => {
		const short = ['2026-03-09', '2026-03-08', '2026-03-07', '2026-03-06', '2026-03-05'].map((d, i) =>
			checkin({ id: `h${i}`, local_date: d, sleep_hours: 4.5 })
		);
		const sketch = sketchFor({ profile, checkins: short, now: NINE })!;
		expect(sketch.output.blocks.some((b) => b.action === 'light_exposure')).toBe(true);
		expect(sketch.basis).toBe('partial');

		const blank = sketchFor({ profile, checkins: [], now: NINE })!;
		expect(blank.output.blocks.some((b) => b.action === 'light_exposure')).toBe(false);
		expect(blank.basis).toBe('priors');
	});

	it('takes a quick answer without any note at all', () => {
		const sketch = sketchFor({ profile, checkins: [], quick: 'rough', now: NINE });
		expect(isSketch(sketch)).toBe(true);
	});

	it('is always a sketch, never a plan with a real id', () => {
		const sketch = sketchFor({ profile, checkins: [checkin()], note: 'slept 4 hrs', now: NINE })!;
		expect(sketch.id).toBe(SKETCH_ID);
		expect(sketch.model_id).toBe(SKETCH_ID);
	});

	it('does not touch what it was given', () => {
		const checkins = [checkin({ notes: 'quiz tomorrow', meals: { b: true, l: null, s: null, d: null } })];
		const before = JSON.stringify(checkins);
		sketchFor({ profile, checkins, note: 'skipped lunch', removedKeys: ['meals.b'], now: NINE });
		expect(JSON.stringify(checkins)).toBe(before);
	});

	it('is a draft for the same day the saved check-ins are filed under', () => {
		expect(sketchFor({ profile, checkins: [], now: NINE })!.local_date).toBe(TODAY);
	});

	for (const persona of PERSONAS) {
		it(`draws a day with a sleep block for the "${persona.key}" persona, and flags nothing`, () => {
			const { profile: seeded, checkins } = persona.build('UTC');
			const full: Profile = { id: 'u1', created_at: '', ...seeded, timezone: 'UTC' };
			const rows: Checkin[] = checkins.map((c, i) => ({
				id: `c${i}`,
				user_id: 'u1',
				created_at: `${c.local_date}T20:00:00Z`,
				...c
			}));
			const sketch = sketchFor({ profile: full, checkins: rows, now: new Date() })!;
			expect(sketch).not.toBeNull();
			expect(sketch.output.blocks.map((b) => b.action)).toContain('sleep');
			expect(sketch.output.flags).toEqual([]);
		});
	}
});

describe('sketchIsStale', () => {
	const built = new Date('2026-03-10T09:00:00Z');
	const sketch = { created_at: built.toISOString() };

	it('is fresh for the first ten minutes and stale from then on', () => {
		expect(sketchIsStale(sketch, new Date(built.getTime() + SKETCH_MAX_AGE_MS - 1))).toBe(false);
		expect(sketchIsStale(sketch, new Date(built.getTime() + SKETCH_MAX_AGE_MS))).toBe(true);
		expect(sketchIsStale(sketch, new Date(built.getTime() + 3 * 60 * 60 * 1000))).toBe(true);
	});

	it('treats a timestamp it cannot read as stale rather than fresh forever', () => {
		expect(sketchIsStale({ created_at: 'not a date' }, built)).toBe(true);
	});

	it('takes the age as a parameter', () => {
		expect(sketchIsStale(sketch, new Date(built.getTime() + 61_000), 60_000)).toBe(true);
	});
});

describe('sketchLine', () => {
	const lines = [sketchLine(true), sketchLine(false)];

	it('says something different while a note is being read and while none is', () => {
		expect(sketchLine(true)).not.toBe(sketchLine(false));
		// reading only when it is true: claiming she is reading something that is not there would lie
		expect(sketchLine(true)).toMatch(/read/);
		expect(sketchLine(false)).not.toMatch(/reading/);
	});

	it('is in her register: lowercase, first person, and passes the checks her real replies do', () => {
		for (const line of lines) {
			expect(line).toBe(line.toLowerCase());
			expect(line).toMatch(/\bi\b/);
			expect(deScorekeep(line)).toBe(line);
			expect(validateMomProse(line).ok).toBe(true);
		}
	});

	it('never tallies, scolds or promises to be right', () => {
		for (const line of lines) {
			expect(line).not.toMatch(/streak|missed|failed|behind|score|unreachable|in code/i);
			expect(line).not.toMatch(/\d/);
		}
	});

	it('tells the student it will change, or what to do about it', () => {
		expect(sketchLine(true)).toMatch(/will change/);
		expect(sketchLine(false)).toMatch(/tell me/);
	});
});
