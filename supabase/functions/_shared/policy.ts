/**
 * The edge function's request policy, kept pure so it can be unit tested without Deno.
 *
 * Nothing here touches the network, the environment or the clock. `index.ts` does the I/O and asks
 * this file what to do. It has no imports on purpose: it runs on Deno in production and on Vitest
 * in CI, and the canonical prompts are passed in rather than imported so both can use it as it is.
 */

export interface Msg {
	role: string;
	content: string;
}

/** What the call is, in the vocabulary of `usage_events.kind`. */
export type CallKind = 'oneshot' | 'classify' | 'repair' | 'draft';

export interface Pins {
	/** the exact system messages of the one-shot prompt, in order */
	oneShot: Msg[];
	/** the router's single system message */
	classifier: string;
	/** the single system message of the text-home drafter */
	draft: string;
}

/** A repair retry appends one assistant and one user message. Two rounds is the most the app does. */
const MAX_REPAIR_ROUNDS = 2;

/**
 * Names the call, or returns null when it is not a call this app would make.
 *
 * The hosted client only ever sends one of four shapes: the router prompt plus one user message,
 * the one-shot system block plus one user message, that same call with repair turns appended, or the
 * drafter's prompt plus one user message of a fixed shape (`parseDraftRequest`). Pinning the system
 * block byte for byte means a signed-in user who profiles the endpoint can reach the model as Mom.exe
 * and never with a system prompt of their own, which is the difference between a coach and a free
 * general-purpose model billed to the operator's key.
 */
export function classifyCall(messages: Msg[], pins: Pins): CallKind | null {
	let i = 0;
	while (i < messages.length && messages[i]!.role === 'system') i++;
	const system = messages.slice(0, i);
	const rest = messages.slice(i);

	// a system message anywhere after the first non-system one is an attempt to smuggle one in
	if (rest.some((m) => m.role === 'system')) return null;
	if (rest.length === 0 || rest[0]!.role !== 'user') return null;

	if (system.length === 1 && system[0]!.content === pins.classifier) {
		return rest.length === 1 ? 'classify' : null;
	}

	if (system.length === 1 && system[0]!.content === pins.draft) {
		// One question and one answer: a text has nothing to repair. The question's shape is pinned as
		// well as the prompt, because the abuse gate reads `note` and nothing else, so free text anywhere
		// but there would be free text the gate never sees.
		return rest.length === 1 && parseDraftRequest(rest[0]!.content) !== null ? 'draft' : null;
	}

	const matchesOneShot =
		system.length === pins.oneShot.length && system.every((m, n) => m.content === pins.oneShot[n]!.content);
	if (!matchesOneShot) return null;

	if (rest.length === 1) return 'oneshot';

	// repair: user, then strictly alternating assistant / user pairs
	const pairs = rest.slice(1);
	if (pairs.length % 2 !== 0 || pairs.length / 2 > MAX_REPAIR_ROUNDS) return null;
	for (let n = 0; n < pairs.length; n++) {
		if (pairs[n]!.role !== (n % 2 === 0 ? 'assistant' : 'user')) return null;
	}
	return 'repair';
}

/** The words a draft request may use. Copies of the app's (`engine/home-text.ts`); a test holds the two together. */
export const DRAFT_RELATIONS = ['mum', 'dad', 'parents', 'sibling', 'grandparent', 'home'] as const;
export const DRAFT_LANGUAGES = ['english', 'hinglish'] as const;
export const DRAFT_MEALS = ['breakfast', 'lunch', 'snack', 'dinner'] as const;
export const DRAFT_FEELINGS = ['okay', 'great'] as const;

/** The app sends at most 140 characters of the student's own line; this leaves room and no more. */
export const DRAFT_NOTE_MAX = 200;

/**
 * The most a draft may ask the model to write. A text is under 280 characters, so even with the
 * model thinking first this is generous; it is a ceiling for a caller who is not the app, because a
 * pinned prompt on a cheap call is the one place a client-chosen `max_tokens` would be the whole
 * bill.
 */
export const DRAFT_MAX_TOKENS = 600;

export interface ParsedDraft {
	relation: (typeof DRAFT_RELATIONS)[number];
	language: (typeof DRAFT_LANGUAGES)[number];
	facts: {
		slept_hours?: number;
		ate?: (typeof DRAFT_MEALS)[number][];
		feeling?: (typeof DRAFT_FEELINGS)[number];
	};
	note: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && (list as readonly string[]).includes(value);
}

/**
 * The question a draft asks, or null when it is anything else.
 *
 * Strict on purpose: exactly the four keys the app sends or fewer, every value from a short list or a
 * bounded number, and the one piece of free text capped. A key that is not one of ours is refused
 * rather than ignored, because an ignored key is a place to put words the gate never reads.
 */
export function parseDraftRequest(content: string): ParsedDraft | null {
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch {
		return null;
	}
	if (!isRecord(raw)) return null;
	if (Object.keys(raw).some((k) => !['relation', 'language', 'facts', 'note'].includes(k))) return null;

	const { relation, language, facts, note } = raw;
	if (!oneOf(DRAFT_RELATIONS, relation) || !oneOf(DRAFT_LANGUAGES, language)) return null;

	const parsedFacts: ParsedDraft['facts'] = {};
	if (facts !== undefined) {
		if (!isRecord(facts)) return null;
		if (Object.keys(facts).some((k) => !['slept_hours', 'ate', 'feeling'].includes(k))) return null;
		if (facts['slept_hours'] !== undefined) {
			const hours = facts['slept_hours'];
			if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > 24) return null;
			parsedFacts.slept_hours = hours;
		}
		if (facts['ate'] !== undefined) {
			const ate = facts['ate'];
			if (!Array.isArray(ate) || ate.length > DRAFT_MEALS.length) return null;
			if (!ate.every((m) => oneOf(DRAFT_MEALS, m)) || new Set(ate).size !== ate.length) return null;
			parsedFacts.ate = ate as (typeof DRAFT_MEALS)[number][];
		}
		if (facts['feeling'] !== undefined) {
			if (!oneOf(DRAFT_FEELINGS, facts['feeling'])) return null;
			parsedFacts.feeling = facts['feeling'];
		}
	}

	if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > DRAFT_NOTE_MAX)) return null;

	return {
		relation,
		language,
		facts: parsedFacts,
		note: typeof note === 'string' && note.trim().length > 0 ? note : null
	};
}

/** Whether a draft's `max_tokens` is one the app could have sent. Absent is fine: the function fills in its own. */
export function draftWithinBounds(maxTokens: number | undefined): boolean {
	return maxTokens === undefined || maxTokens <= DRAFT_MAX_TOKENS;
}

/**
 * The note the person actually typed, pulled out of the first user message.
 *
 * Both prompts wrap it as `JSON.stringify({ note, ... })`. Returns null for a missing or empty note
 * (a plan with no note is legitimate) and for anything that does not parse, so a malformed body can
 * only ever skip triage, never crash the function.
 */
export function extractNote(messages: Msg[]): string | null {
	const user = messages.find((m) => m.role === 'user');
	if (!user) return null;
	try {
		const parsed: unknown = JSON.parse(user.content);
		if (parsed && typeof parsed === 'object') {
			const note = (parsed as Record<string, unknown>)['note'];
			if (typeof note === 'string' && note.trim().length > 0) return note;
		}
	} catch {
		/* not the app's shape; nothing to triage */
	}
	return null;
}

/**
 * The prose she would say, pulled out of the model's reply for the voice check.
 *
 * Tolerant of a code fence or a preamble, because the client is too. Null when there is no
 * `advice` string to check, which is the normal case for a pure plan reply.
 */
export function replyAdvice(content: string): string | null {
	const tryParse = (text: string): string | null => {
		try {
			const parsed: unknown = JSON.parse(text);
			if (parsed && typeof parsed === 'object') {
				const advice = (parsed as Record<string, unknown>)['advice'];
				if (typeof advice === 'string' && advice.trim().length > 0) return advice;
			}
		} catch {
			/* fall through */
		}
		return null;
	};
	const trimmed = content.trim();
	const direct = tryParse(trimmed);
	if (direct) return direct;
	const first = trimmed.indexOf('{');
	const last = trimmed.lastIndexOf('}');
	return first >= 0 && last > first ? tryParse(trimmed.slice(first, last + 1)) : null;
}

export interface Limits {
	perHour: number;
	perDay: number;
	/**
	 * A ceiling across every account of this kind, set only for anonymous demo accounts. Per-account
	 * caps alone are not enough there: anyone can mint a new anonymous account, so the per-account
	 * number bounds one visitor and this one bounds the operator's bill.
	 */
	globalPerDay?: number;
}

export const DEFAULT_LIMITS: Limits = { perHour: 60, perDay: 300 };

/** Demo accounts get a taste, not a day's work: enough for a handful of notes and a chat or two. */
export const DEFAULT_ANON_LIMITS: Required<Limits> = { perHour: 20, perDay: 40, globalPerDay: 600 };

/**
 * The caps that apply to this caller, read through a getter so the secrets can be changed without a
 * redeploy and the logic stays testable without Deno.
 */
export function limitsFor(isAnonymous: boolean, env: (key: string) => string | undefined): Limits {
	if (!isAnonymous) {
		return {
			perHour: parseLimit(env('USAGE_LIMIT_HOUR'), DEFAULT_LIMITS.perHour),
			perDay: parseLimit(env('USAGE_LIMIT_DAY'), DEFAULT_LIMITS.perDay)
		};
	}
	return {
		perHour: parseLimit(env('USAGE_LIMIT_ANON_HOUR'), DEFAULT_ANON_LIMITS.perHour),
		perDay: parseLimit(env('USAGE_LIMIT_ANON_DAY'), DEFAULT_ANON_LIMITS.perDay),
		globalPerDay: parseLimit(env('USAGE_LIMIT_ANON_GLOBAL_DAY'), DEFAULT_ANON_LIMITS.globalPerDay)
	};
}

/** A positive integer from an env string, or the fallback. A typo must not silently disable a cap. */
export function parseLimit(raw: string | undefined | null, fallback: number): number {
	if (!raw) return fallback;
	const n = Number(raw);
	return Number.isInteger(n) && n > 0 ? n : fallback;
}

export type LimitHit = 'hour' | 'day' | 'global';

/**
 * Which window, if any, has been used up. `used` counts calls already made, so a call is refused
 * once it would be the (limit + 1)th. The caller's own windows are checked before the global one,
 * so a person who has simply used their share is told that, not that the demo is full.
 */
export function overLimit(used: { hour: number; day: number; global?: number }, limits: Limits): LimitHit | null {
	if (used.hour >= limits.perHour) return 'hour';
	if (used.day >= limits.perDay) return 'day';
	if (limits.globalPerDay !== undefined && used.global !== undefined && used.global >= limits.globalPerDay) {
		return 'global';
	}
	return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guards the one place a value from outside is interpolated into a PostgREST filter. */
export function isUuid(value: unknown): value is string {
	return typeof value === 'string' && UUID.test(value);
}

/**
 * Reads `Content-Range: 0-0/123` (or `*\/0` for an empty result) from a PostgREST count response.
 * Returns null when it cannot be read, so the caller can fail loudly instead of treating an
 * unreadable count as zero and quietly switching the limit off.
 */
export function parseContentRangeTotal(header: string | null): number | null {
	if (!header) return null;
	const total = header.split('/')[1];
	if (total === undefined || total === '*') return null;
	const n = Number(total);
	return Number.isInteger(n) && n >= 0 ? n : null;
}
