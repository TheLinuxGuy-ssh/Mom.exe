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
export type CallKind = 'oneshot' | 'classify' | 'repair';

export interface Pins {
	/** the exact system messages of the one-shot prompt, in order */
	oneShot: Msg[];
	/** the router's single system message */
	classifier: string;
}

/** A repair retry appends one assistant and one user message. Two rounds is the most the app does. */
const MAX_REPAIR_ROUNDS = 2;

/**
 * Names the call, or returns null when it is not a call this app would make.
 *
 * The hosted client only ever sends one of three shapes: the router prompt plus one user message,
 * the one-shot system block plus one user message, or that same call with repair turns appended.
 * Pinning the system block byte for byte means a signed-in user who profiles the endpoint can reach
 * the model as Mom.exe and never with a system prompt of their own, which is the difference between
 * a coach and a free general-purpose model billed to the operator's key.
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
