import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	DEFAULT_ANON_LIMITS,
	DEFAULT_LIMITS,
	classifyCall,
	extractNote,
	isUuid,
	limitsFor,
	overLimit,
	parseContentRangeTotal,
	parseLimit,
	replyAdvice
} from '../../../supabase/functions/_shared/policy';
import {
	GUARD_DEST,
	MARKS_DEST,
	NUDGES_DEST,
	PROMPT_DEST,
	renderGuard,
	renderMarks,
	renderNudges,
	renderPrompt
} from '../../../scripts/sync-edge-lib';
import { buildClassifyFirstMessages, buildOneShotMessages, buildRepairMessages, CANONICAL_ONE_SHOT_SYSTEM, CLASSIFY_SYSTEM_PROMPT } from './prompt';
import type { ContextPayload } from '$lib/engine/context';

const pins = { oneShot: CANONICAL_ONE_SHOT_SYSTEM, classifier: CLASSIFY_SYSTEM_PROMPT };
const payload = { conversation: { recent: [] } } as unknown as ContextPayload;

/**
 * Fails when the committed copies the edge function imports have drifted from the app. This is the
 * test that makes "the function pins the prompt the app really sends" a property of CI rather than
 * of someone remembering to run a script.
 */
describe('the files the edge function borrows from the app', () => {
	it('guard.ts is a verbatim copy of the app guard', () => {
		expect(readFileSync(GUARD_DEST, 'utf8')).toBe(renderGuard());
	});

	it('prompt.ts matches the system prompts the app sends. fix: npm run sync-edge', () => {
		expect(readFileSync(PROMPT_DEST, 'utf8')).toBe(renderPrompt());
	});

	it('nudges.ts is a verbatim copy of the rules for what she says unprompted. fix: npm run sync-edge', () => {
		expect(readFileSync(NUDGES_DEST, 'utf8')).toBe(renderNudges());
	});

	it('marks.ts is a verbatim copy of what counts as a block dealt with. fix: npm run sync-edge', () => {
		expect(readFileSync(MARKS_DEST, 'utf8')).toBe(renderMarks());
	});

	it('the generated module really exports both pins', async () => {
		const mod = (await import(/* @vite-ignore */ resolve(PROMPT_DEST))) as {
			CANONICAL_ONE_SHOT_SYSTEM: unknown;
			CLASSIFY_SYSTEM_PROMPT: unknown;
		};
		expect(mod.CANONICAL_ONE_SHOT_SYSTEM).toEqual(CANONICAL_ONE_SHOT_SYSTEM);
		expect(mod.CLASSIFY_SYSTEM_PROMPT).toBe(CLASSIFY_SYSTEM_PROMPT);
	});
});

describe('classifyCall: every call the app can make is accepted, and nothing else is', () => {
	it('names the one-shot call the app builds', () => {
		expect(classifyCall(buildOneShotMessages('slept 4 hrs', payload), pins)).toBe('oneshot');
	});

	it('names the router call the app builds', () => {
		expect(classifyCall(buildClassifyFirstMessages('slept 4 hrs', payload), pins)).toBe('classify');
	});

	it('names a repair retry built from the real one-shot messages', () => {
		const first = buildOneShotMessages('slept 4 hrs', payload);
		const repaired = buildRepairMessages(first, 'prose, not json', 'invalid json', 'shape');
		expect(classifyCall(repaired, pins)).toBe('repair');
	});

	it('accepts a second repair round and refuses a third', () => {
		const first = buildOneShotMessages('slept 4 hrs', payload);
		const once = buildRepairMessages(first, 'a', 'b', 'shape');
		const twice = buildRepairMessages(once, 'c', 'd', 'plan');
		const thrice = buildRepairMessages(twice, 'e', 'f', 'advice');
		expect(classifyCall(twice, pins)).toBe('repair');
		expect(classifyCall(thrice, pins)).toBeNull();
	});

	it('refuses the router prompt with extra turns, which the app never sends', () => {
		const msgs = [...buildClassifyFirstMessages('hi', payload), { role: 'assistant', content: 'x' }, { role: 'user', content: 'y' }];
		expect(classifyCall(msgs, pins)).toBeNull();
	});

	it('refuses no system block, a missing user turn, and a leading assistant turn', () => {
		expect(classifyCall([{ role: 'user', content: 'hi' }], pins)).toBeNull();
		expect(classifyCall([...CANONICAL_ONE_SHOT_SYSTEM], pins)).toBeNull();
		expect(classifyCall([...CANONICAL_ONE_SHOT_SYSTEM, { role: 'assistant', content: 'x' }], pins)).toBeNull();
	});

	it('refuses a partial system block', () => {
		const partial = [CANONICAL_ONE_SHOT_SYSTEM[0]!, { role: 'user', content: '{}' }];
		expect(classifyCall(partial, pins)).toBeNull();
	});

	it('refuses repair turns that do not alternate', () => {
		const first = buildOneShotMessages('hi', payload);
		const bad = [...first, { role: 'user', content: 'a' }, { role: 'user', content: 'b' }];
		expect(classifyCall(bad, pins)).toBeNull();
	});

	it('refuses the right prompts in the wrong order', () => {
		const reversed = [...CANONICAL_ONE_SHOT_SYSTEM].reverse();
		expect(classifyCall([...reversed, { role: 'user', content: '{}' }], pins)).toBeNull();
	});
});

describe('extractNote', () => {
	it('reads the note from both prompt shapes', () => {
		expect(extractNote(buildOneShotMessages('slept 4 hrs', payload))).toBe('slept 4 hrs');
		expect(extractNote(buildClassifyFirstMessages('slept 4 hrs', payload))).toBe('slept 4 hrs');
	});

	it('is null for an empty or missing note, which is a legitimate plan request', () => {
		expect(extractNote(buildOneShotMessages(null, payload))).toBeNull();
		expect(extractNote(buildOneShotMessages('   ', payload))).toBeNull();
	});

	it('is null, not an exception, for a body that is not the app shape', () => {
		expect(extractNote([{ role: 'user', content: 'not json' }])).toBeNull();
		expect(extractNote([{ role: 'user', content: '[1,2]' }])).toBeNull();
		expect(extractNote([{ role: 'user', content: '{"note":5}' }])).toBeNull();
		expect(extractNote([])).toBeNull();
	});
});

describe('replyAdvice', () => {
	it('reads advice from a plain envelope', () => {
		expect(replyAdvice('{"intent":"chat","advice":"eat something"}')).toBe('eat something');
	});

	it('reads it through a code fence and a preamble', () => {
		expect(replyAdvice('Sure!\n```json\n{"advice":"drink water"}\n```')).toBe('drink water');
	});

	it('is null for a plan reply, a router reply, and garbage', () => {
		expect(replyAdvice('{"intent":"plan","advice":null}')).toBeNull();
		expect(replyAdvice('{"intent":"chat"}')).toBeNull();
		expect(replyAdvice('no braces at all')).toBeNull();
		expect(replyAdvice('')).toBeNull();
	});
});

describe('limits', () => {
	it('refuses once a window is full and not before', () => {
		expect(overLimit({ hour: 59, day: 59 }, DEFAULT_LIMITS)).toBeNull();
		expect(overLimit({ hour: 60, day: 60 }, DEFAULT_LIMITS)).toBe('hour');
		expect(overLimit({ hour: 0, day: 300 }, DEFAULT_LIMITS)).toBe('day');
	});

	it('reports the hour first when both are exhausted, since it clears sooner', () => {
		expect(overLimit({ hour: 99, day: 999 }, DEFAULT_LIMITS)).toBe('hour');
	});

	describe('demo accounts', () => {
		const noEnv = () => undefined;
		const fromMap = (m: Record<string, string>) => (key: string) => m[key];

		it('gives a full account the ordinary caps and no shared ceiling', () => {
			expect(limitsFor(false, noEnv)).toEqual({ perHour: 60, perDay: 300 });
			expect(limitsFor(false, noEnv).globalPerDay).toBeUndefined();
		});

		it('gives a demo account smaller caps and one shared daily ceiling', () => {
			expect(limitsFor(true, noEnv)).toEqual({ perHour: 20, perDay: 40, globalPerDay: 600 });
		});

		it('keeps every demo default below the full-account default it replaces', () => {
			expect(DEFAULT_ANON_LIMITS.perHour).toBeLessThan(DEFAULT_LIMITS.perHour);
			expect(DEFAULT_ANON_LIMITS.perDay).toBeLessThan(DEFAULT_LIMITS.perDay);
		});

		it('reads each kind of account from its own secrets and ignores the other kind', () => {
			const env = fromMap({
				USAGE_LIMIT_HOUR: '7',
				USAGE_LIMIT_DAY: '70',
				USAGE_LIMIT_ANON_HOUR: '3',
				USAGE_LIMIT_ANON_DAY: '9',
				USAGE_LIMIT_ANON_GLOBAL_DAY: '123'
			});
			expect(limitsFor(false, env)).toEqual({ perHour: 7, perDay: 70 });
			expect(limitsFor(true, env)).toEqual({ perHour: 3, perDay: 9, globalPerDay: 123 });
		});

		it('falls back on a mistyped secret instead of switching the cap off', () => {
			const env = fromMap({ USAGE_LIMIT_ANON_HOUR: 'lots', USAGE_LIMIT_ANON_DAY: '0', USAGE_LIMIT_ANON_GLOBAL_DAY: '-5' });
			expect(limitsFor(true, env)).toEqual({ ...DEFAULT_ANON_LIMITS });
		});

		it('refuses at the shared ceiling and not before', () => {
			const limits = limitsFor(true, noEnv);
			expect(overLimit({ hour: 0, day: 0, global: 599 }, limits)).toBeNull();
			expect(overLimit({ hour: 0, day: 0, global: 600 }, limits)).toBe('global');
		});

		it("reports the caller's own windows before the shared one", () => {
			const limits = limitsFor(true, noEnv);
			expect(overLimit({ hour: 20, day: 0, global: 9999 }, limits)).toBe('hour');
			expect(overLimit({ hour: 0, day: 40, global: 9999 }, limits)).toBe('day');
		});

		it('has no shared ceiling to hit for a full account, or when no shared count was taken', () => {
			expect(overLimit({ hour: 0, day: 0, global: 9999 }, limitsFor(false, noEnv))).toBeNull();
			expect(overLimit({ hour: 0, day: 0 }, limitsFor(true, noEnv))).toBeNull();
		});
	});

	it('parseLimit takes a positive integer and falls back on anything else', () => {
		expect(parseLimit('25', 60)).toBe(25);
		for (const bad of [undefined, null, '', '0', '-3', '1.5', 'abc', 'Infinity']) expect(parseLimit(bad, 60)).toBe(60);
	});

	it('parseContentRangeTotal reads PostgREST and refuses to guess', () => {
		expect(parseContentRangeTotal('0-0/42')).toBe(42);
		expect(parseContentRangeTotal('*/0')).toBe(0);
		expect(parseContentRangeTotal('0-0/*')).toBeNull();
		expect(parseContentRangeTotal('garbage')).toBeNull();
		expect(parseContentRangeTotal(null)).toBeNull();
	});

	it('isUuid accepts a uuid and nothing that could alter a filter', () => {
		expect(isUuid('11111111-2222-4333-8444-555555555555')).toBe(true);
		expect(isUuid('1; drop table usage_events')).toBe(false);
		expect(isUuid('11111111-2222-4333-8444-555555555555&user_id=neq.x')).toBe(false);
		expect(isUuid(undefined)).toBe(false);
	});
});
