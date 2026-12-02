import type { Checkin, Followup } from '../storage/types';
import { hash } from './cat-visit';
import { GOOD_SLEEP_HOURS } from './home-text';
import { computeStats, weekdayOf } from './stats';
import { daysBetween, localDateInTz } from './time';

/**
 * The Sunday note: up to two good things from the week, each with how many days it is about.
 *
 * This is the one place in the app that adds the week up, which is the thing a wellness app usually
 * does worst: a tally of what you did, set against what you were meant to do, is a report card with a
 * friendly font. So the rules here are narrower than "be positive", and each one is tested:
 *
 *   - Strengths only. Nothing about a night that was short, a meal that did not happen, a day that was
 *     not told. A line exists only when the week gave her something to be glad about, and when it did
 *     not, there is no note rather than a note about the rest.
 *   - Every line says how many days it is about, in the line, so it cannot be mistaken for the whole
 *     week. "5 of the 6 days i know about" is honest about what she was told and does not pretend to
 *     know about the days she was not.
 *   - Never a streak, a score, a comparison with anyone, or a target. The only comparison is with
 *     the student's own week before, and only when it went the right way.
 *   - Quiet when thin. Under four days of check-ins there is nothing to read, and a note built on two
 *     nights would be a guess in her voice.
 *   - Fixed words. The lines are a small pool in her voice, picked by the week, so the same week reads
 *     the same on every reload, and every line can be held to the same filters as her replies.
 *
 * Pure and dependency-light on purpose: the page decides when to show it, this decides what it says.
 */

/** the week is the seven days ending today, today included */
export const WEEK_DAYS = 7;
/** fewer days than this and there is nothing to read */
export const MIN_KNOWN_DAYS = 4;
/** the note is short: two things, and they are about different parts of the week */
export const MAX_LINES = 2;

/** enough nights to call it a week, and not a night or two */
const MIN_NIGHTS = 3;
/** a strength has to have happened this many times, and on most of the days it is about */
const MIN_GOOD_DAYS = 3;
/** the longest night has to be this much longer than the week before's, which is more than a rounding error */
const BEST_NIGHT_GAIN_HOURS = 0.5;
/** bedtime has to have moved this much earlier before it is worth saying */
const BEDTIME_GAIN_HOURS = 0.5;
const MIN_WIND_DOWNS = 2;
/** fewer than this many meals told on a day and "every meal happened" says very little */
const MIN_MEALS_TOLD = 2;

export type StrengthKind = 'sleep' | 'best_night' | 'meals' | 'wind_down' | 'bedtime';
type Family = 'sleep' | 'food' | 'evening';

export interface Strength {
	kind: StrengthKind;
	/** the line as it is shown, with its numbers in it */
	text: string;
	/** how many days, nights or evenings the line is about. Always printed in `text` */
	n: number;
	/** how many of them were the good ones, for the lines that say "k of n". Printed too */
	k?: number;
}

export interface WeeklyNote {
	/** the day the week ends on, which is also what putting the note away is remembered against */
	week: string;
	lines: Strength[];
	/** the lines as one block, one per row */
	text: string;
}

/**
 * Her words for each kind of strength. `{k}` of `{n}` are the counts, `{h}` the hours that make a good
 * night, `{x}` the longest night and `{m}` how far bedtime moved.
 *
 * What these must never say is what the tests hold them to: nothing that implies a gap (no "only", no
 * "but", no "not"), no counting words from a scoreboard, and nothing the scorekeeping filter would
 * rewrite. They are all about what happened.
 */
export const LINE_POOLS: Record<StrengthKind, readonly string[]> = {
	sleep: [
		'{k} of the {n} nights i know about, you slept {h} hours or more. i noticed.',
		'{h} hours or more on {k} of the {n} nights i know about. good. that is what a body wants.',
		'you got {h} hours or more on {k} of the {n} nights i know about. look at you.'
	],
	best_night: [
		'your best night this week was {x} hours, out of the {n} i know about. longer than the week before. good.',
		'{x} hours on your best night, out of the {n} i know about. that beats the week before.',
		'one night was {x} hours, the longest of the {n} i know about, and longer than your best the week before.'
	],
	meals: [
		'every meal you told me about happened on {k} of the {n} days i know about. i noticed.',
		'on {k} of the {n} days i know about, every meal you told me about happened. good.',
		'you ate everything you told me about on {k} of the {n} days i know about. i am pleased.'
	],
	wind_down: [
		'you marked the wind-down done on {k} evenings this week. i saw.',
		'{k} evenings this week, the wind-down got done. i am pleased.',
		'wind-down done on {k} evenings this week. your pillow noticed, and so did i.'
	],
	bedtime: [
		'your bedtime crept about {m} earlier across the {n} nights i know about. slowly is fine.',
		'bed got about {m} earlier across the {n} nights i know about. i noticed.',
		'about {m} earlier to bed, across the {n} nights i know about. keep going slowly.'
	]
};

/** which part of the week a strength is about: two lines about the same part say the same thing twice */
const FAMILY: Record<StrengthKind, Family> = {
	sleep: 'sleep',
	best_night: 'sleep',
	bedtime: 'sleep',
	meals: 'food',
	wind_down: 'evening'
};

/** when two strengths weigh the same, this order decides, so the same week always gives the same note */
const PRIORITY: StrengthKind[] = ['sleep', 'meals', 'wind_down', 'best_night', 'bedtime'];

/** a clear change for the better is worth a line, but never outranks a week that was good all the way through */
const CHANGE_WEIGHT = 0.8;

interface Candidate {
	kind: StrengthKind;
	/** higher is said first */
	weight: number;
	n: number;
	k?: number;
	fill: Record<string, string | number>;
}

export function isSunday(date: string): boolean {
	return weekdayOf(date) === 'sunday';
}

/**
 * Whether the page should look for a note at all. Sundays only, unless asked for by name; off when the
 * student has switched it off, which nothing overrides; and not again once it has been put away for
 * that week. Kept apart from `buildWeeklyNote` so the page can decide before it reads anything.
 */
export function weeklyDue(o: { today: string; on: boolean; dismissed: string | null; preview?: boolean }): boolean {
	if (!o.on || !o.today) return false;
	if (o.preview) return true;
	return isSunday(o.today) && o.dismissed !== o.today;
}

/** how many different days of the week ending `today` she was told anything about */
export function knownDaysInWeek(checkins: Checkin[], today: string): number {
	return new Set(checkins.filter((c) => inWindow(c, today, 0, WEEK_DAYS - 1)).map((c) => c.local_date)).size;
}

/**
 * What to say when the note was asked for by name and there is none to show. Silence would look like a
 * broken link, and neither answer is a verdict: one is about how many days she has, the other is just
 * that there is no note this week.
 */
export function noNoteMessage(knownDays: number): string {
	return knownDays < MIN_KNOWN_DAYS
		? 'i need a few more of your days before i can say anything about your week.'
		: 'i have no note for this week. there is another one next sunday.';
}

function hoursOf(c: Checkin): number | null {
	const h = c.sleep_hours;
	return typeof h === 'number' && Number.isFinite(h) && h >= 0 && h <= 24 ? h : null;
}

function inWindow(c: Checkin, today: string, from: number, to: number): boolean {
	const ago = daysBetween(c.local_date, today);
	return ago >= from && ago <= to;
}

function oneDecimal(x: number): string {
	return String(Math.round(x * 10) / 10);
}

/** how far bedtime moved, in the words a person would use: minutes up to an hour and a half, then hours */
function span(minutes: number): string {
	return minutes >= 90 ? `${Math.round(minutes / 30) / 2} hours` : `${minutes} minutes`;
}

function windDownDays(followups: Followup[], tz: string, today: string): number {
	const days = new Set<string>();
	for (const f of followups) {
		if (f.action !== 'wind_down' || f.followed !== 'yes') continue;
		const at = Date.parse(f.created_at);
		if (!Number.isFinite(at)) continue;
		const day = localDateInTz(tz, new Date(at));
		const ago = daysBetween(day, today);
		if (ago >= 0 && ago < WEEK_DAYS) days.add(day);
	}
	return days.size;
}

function phrase(kind: StrengthKind, week: string, fill: Record<string, string | number>): string {
	const pool = LINE_POOLS[kind];
	const template = pool[Math.abs(hash(`${week}:${kind}`)) % pool.length]!;
	return template.replace(/\{(\w+)\}/g, (_, key: string) => String(fill[key]));
}

/**
 * What she would say about the week ending `today`, or nothing.
 *
 * `checkins` and `followups` are whatever the page already holds; anything outside the week is ignored,
 * and the week before is read only to say that a night was longer than the ones that came before it.
 */
export function buildWeeklyNote(
	checkins: Checkin[],
	followups: Followup[],
	tz: string,
	today: string
): WeeklyNote | null {
	// one row per day, the last one winning, so a day told twice is still one day
	const byDate = new Map<string, Checkin>();
	for (const c of checkins) byDate.set(c.local_date, c);
	const rows = [...byDate.values()];

	const week = rows.filter((c) => inWindow(c, today, 0, WEEK_DAYS - 1));
	if (week.length < MIN_KNOWN_DAYS) return null;
	const before = rows.filter((c) => inWindow(c, today, WEEK_DAYS, 2 * WEEK_DAYS - 1));

	const candidates: Candidate[] = [];

	// nights of the hours that make a good night, on most of the nights she was told about
	const nights = week.map(hoursOf).filter((h): h is number => h !== null);
	const good = nights.filter((h) => h >= GOOD_SLEEP_HOURS).length;
	// (three good nights is already three nights, so there is no separate minimum to check)
	if (good >= MIN_GOOD_DAYS && good * 2 > nights.length) {
		candidates.push({
			kind: 'sleep',
			weight: good / nights.length,
			n: nights.length,
			k: good,
			fill: { k: good, n: nights.length, h: GOOD_SLEEP_HOURS }
		});
	}

	// a longest night that beats the week before's, and is a good night in its own right
	const earlier = before.map(hoursOf).filter((h): h is number => h !== null);
	if (nights.length >= MIN_NIGHTS && earlier.length >= MIN_NIGHTS) {
		const best = Math.max(...nights);
		const gain = Math.round((best - Math.max(...earlier)) * 10) / 10;
		if (best >= GOOD_SLEEP_HOURS && gain >= BEST_NIGHT_GAIN_HOURS) {
			candidates.push({
				kind: 'best_night',
				weight: CHANGE_WEIGHT,
				n: nights.length,
				fill: { x: oneDecimal(best), n: nights.length }
			});
		}
	}

	// days on which every meal she was told about happened
	let mealDays = 0;
	let wholeDays = 0;
	for (const c of week) {
		const told = [c.meals?.b, c.meals?.l, c.meals?.s, c.meals?.d].filter((v): v is boolean => typeof v === 'boolean');
		if (told.length < MIN_MEALS_TOLD) continue;
		mealDays += 1;
		if (told.every((v) => v)) wholeDays += 1;
	}
	if (wholeDays >= MIN_GOOD_DAYS && wholeDays * 2 > mealDays) {
		candidates.push({
			kind: 'meals',
			weight: wholeDays / mealDays,
			n: mealDays,
			k: wholeDays,
			fill: { k: wholeDays, n: mealDays }
		});
	}

	// wind-downs marked done, counted by evening so a replan that repeats the block counts once
	const winds = windDownDays(followups, tz, today);
	if (winds >= MIN_WIND_DOWNS) {
		candidates.push({ kind: 'wind_down', weight: Math.min(1, winds / 5), n: winds, fill: { k: winds } });
	}

	// bedtime moving earlier, which the stats already work out on a circle so that midnight is not a cliff,
	// and only report at all from four bedtimes, so there is no minimum to repeat here
	const drift = computeStats(rows, followups, tz, today).bedtime_drift_hours;
	if (typeof drift.value === 'number' && drift.value <= -BEDTIME_GAIN_HOURS) {
		const minutes = Math.round((-drift.value * 60) / 5) * 5;
		candidates.push({ kind: 'bedtime', weight: CHANGE_WEIGHT, n: drift.n, fill: { m: span(minutes), n: drift.n } });
	}

	if (candidates.length === 0) return null;

	candidates.sort((a, b) => b.weight - a.weight || PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind));
	// the best one, then the best of a different part of the week: two lines about sleep say one thing twice
	const first = candidates[0]!;
	const second = candidates.find((c) => c !== first && FAMILY[c.kind] !== FAMILY[first.kind]);
	const chosen = (second ? [first, second] : [first]).slice(0, MAX_LINES);

	const lines: Strength[] = chosen.map((c) => ({
		kind: c.kind,
		text: phrase(c.kind, today, c.fill),
		n: c.n,
		...(c.k !== undefined ? { k: c.k } : {})
	}));
	return { week: today, lines, text: lines.map((l) => l.text).join('\n') };
}
