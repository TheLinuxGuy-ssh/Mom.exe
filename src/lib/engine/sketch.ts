import type { Checkin, Followup, Plan, Profile } from '../storage/types';
import { templatePlan } from '../llm/template';
import { basisFor, buildTodayInfo, type TodayInfo } from './context';
import { heuristicExtract, mergeCheckinRow, mergeUnderstanding } from './extract';
import { computeStats, type Stats } from './stats';
import { localDateInTz, nowMinutesInTz } from './time';

/**
 * The sketch: a day on screen while the real plan is still being written.
 *
 * The model takes 9 to 35 seconds, and for that whole wait the dashboard used to show a skeleton, or
 * an existing plan dimmed to a fifth of its opacity. The deterministic planner takes about a
 * millisecond and already knows how to write a real day from sleep targets, meal windows and recent
 * sleep, so it draws a first draft immediately and the model's plan replaces it when it lands.
 *
 * A sketch is a placeholder, and the rules follow from that:
 *
 *   - it is never saved. It does not exist in storage, in the history, or in the context she is
 *     given next time. Nothing here touches storage at all.
 *   - it cannot be marked done or skipped, so no follow-up can ever point at a plan that was never
 *     real. The timeline hides the buttons for it.
 *   - it carries no flags. The planner raises a flag such as "worth talking to someone" from
 *     patterns in the data, and a placeholder is the wrong thing to say that with. The real plan,
 *     which she wrote having read the note, is.
 *   - it says what it is, in her voice, and is not mistaken for the fallback: its `model_id` is
 *     "sketch", not "template", so the "planned in code, the model was unreachable" banner, which
 *     is true of a fallback and false of this, does not appear.
 */

/** The id (and model id) that marks a plan as a sketch rather than something she wrote. */
export const SKETCH_ID = 'sketch';

/** An idle sketch is built from "now", so it goes stale. Past this age it is made again. */
export const SKETCH_MAX_AGE_MS = 10 * 60 * 1000;

export function isSketch(plan: Pick<Plan, 'id'> | null | undefined): boolean {
	return plan?.id === SKETCH_ID;
}

/**
 * What the sticky note says over a sketch. `reading` is true while a note is actually being read,
 * and false for the idle sketch shown when there is no plan for today and nothing in flight, where
 * claiming she is reading something would be untrue.
 *
 * Fixed lines rather than model text, for the same reason the cat's are: it has to be right on the
 * first frame, in a tone she would use, with no round trip.
 */
export function sketchLine(reading: boolean): string {
	return reading
		? 'a first sketch while i read what you wrote. it will change.'
		: 'a rough sketch from your setup answers. tell me how today is going and i will plan it properly.';
}

export interface SketchArgs {
	profile: Profile;
	stats: Stats;
	today: TodayInfo;
	/** the local date the sketch is for */
	localDate: string;
	now: Date;
}

/**
 * Wraps the deterministic planner as a plan the timeline can draw. Null when there is nothing to
 * draw, so the caller falls back to its empty state rather than a sketch of nothing.
 */
export function buildSketchPlan({ profile, stats, today, localDate, now }: SketchArgs): Plan | null {
	const drafted = templatePlan(profile, stats, today, nowMinutesInTz(profile.timezone, now));
	if (drafted.blocks.length === 0) return null;
	const stamp = now.toISOString();
	return {
		id: SKETCH_ID,
		user_id: profile.id,
		local_date: localDate,
		as_of: stamp,
		context_snapshot: null,
		output: {
			summary: sketchLine(false),
			blocks: drafted.blocks,
			flags: []
		},
		basis: basisFor(stats.known_days_of_last_14),
		model_id: SKETCH_ID,
		fallback_reason: null,
		supersedes_plan_id: null,
		created_at: stamp
	};
}

export interface SketchRequest {
	profile: Profile;
	/** the recent check-ins as the dashboard loaded them */
	checkins: Checkin[];
	followups?: Followup[];
	/** what the student just wrote, already scrubbed, when a note is in flight */
	note?: string | null;
	quick?: string | null;
	removedKeys?: string[];
	now: Date;
}

/**
 * The sketch for right now, from what is already in memory.
 *
 * With a note, the facts the code can read out of it unaided (a deadline, a skipped meal) go into
 * today's picture first, which is the same extraction the real flow runs before the model has
 * answered. So "deadline tomorrow, skipped breakfast" gets a study block and a meal in the draft
 * instead of the same generic day anyone would see. With no note it is simply today as it stands.
 *
 * Reads only. The merged check-in built here is not stored; the real flow writes its own once the
 * model has answered.
 */
export function sketchFor(req: SketchRequest): Plan | null {
	const { profile, checkins, followups = [], note = null, quick = null, removedKeys = [], now } = req;
	const tz = profile.timezone;
	const localDate = localDateInTz(tz, now);
	const saved = checkins.find((c) => c.local_date === localDate) ?? null;

	let todayRow: Checkin | null = saved;
	if (note || quick) {
		// merged whether or not the extraction found a fact, as the real flow does: the planner also
		// reads the note's own words, for a deadline or a coffee that no extractor field captured
		const patch = mergeUnderstanding(heuristicExtract(note ?? ''), null, quick);
		const row = mergeCheckinRow(saved, patch, note ?? '', localDate, removedKeys);
		todayRow = { id: SKETCH_ID, user_id: profile.id, created_at: now.toISOString(), ...row };
	}

	return buildSketchPlan({
		profile,
		stats: computeStats(checkins, followups, tz, localDate),
		today: buildTodayInfo(profile, todayRow, tz),
		localDate,
		now
	});
}

/** Whether an idle sketch has been on screen long enough that "from now" is no longer true. */
export function sketchIsStale(sketch: Pick<Plan, 'created_at'>, now: Date, maxAgeMs = SKETCH_MAX_AGE_MS): boolean {
	const built = Date.parse(sketch.created_at);
	return Number.isNaN(built) || now.getTime() - built >= maxAgeMs;
}
