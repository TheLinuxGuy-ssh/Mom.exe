import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTLE_MS, createDraftSession, type SessionView } from './home-text-session';
import type { DraftArgs, DraftResult } from './home-text';
import {
	DEFAULT_HOME_PREFS,
	DRAFTS_PER_OPENING,
	MAX_NOTE_CHARS,
	templateDraft,
	type HomeFacts,
	type HomePrefs
} from '../engine/home-text';

const SEED = '2026-12-02';
const MOM = 'hey mum, i had lunch and my exam went well. are you free for a call tonight?';

/**
 * A model that answers when the test says so, and a clock that moves when the test says so. Every
 * question the session asks is kept, with the means to answer or fail it, so a test can answer them
 * out of order, which is the interesting case.
 */
function world(initial: Partial<HomePrefs> = {}) {
	const asked: { args: DraftArgs; answer: (r: DraftResult) => void; fail: (e: unknown) => void }[] = [];
	const views: SessionView[] = [];
	const saved: HomePrefs[] = [];
	let prefs: HomePrefs = { ...DEFAULT_HOME_PREFS, ...initial };
	let facts: HomeFacts = { ate: ['lunch'] };
	let tokenFails = false;
	let token: string | undefined = 'jwt';

	const session = createDraftSession({
		draft: (args) =>
			new Promise<DraftResult>((resolve, reject) => {
				asked.push({ args, answer: resolve, fail: reject });
			}),
		token: async () => {
			if (tokenFails) throw new Error('no session');
			return token;
		},
		loadPrefs: () => prefs,
		savePrefs: (p) => {
			prefs = p;
			saved.push(p);
		},
		seed: () => SEED,
		facts: () => facts,
		onChange: (v) => views.push(v)
	});

	const ready = (step = 0, p: Partial<HomePrefs> = {}) =>
		templateDraft(p.relation ?? prefs.relation, p.language ?? prefs.language, SEED, step);
	const mom = (text = MOM): DraftResult => ({ source: 'mom', text });
	const fallback = (step = 0, why: 'unusable' | 'limit' | 'no-account' | 'slow' | 'unreachable' = 'unusable'): DraftResult => ({
		source: 'ready-made',
		text: ready(step),
		why
	});
	/** let the awaits inside the session run, without moving the clock past a pending timer */
	const settle = () => vi.advanceTimersByTimeAsync(0);

	return {
		session,
		asked,
		views,
		saved,
		ready,
		mom,
		fallback,
		settle,
		setFacts: (f: HomeFacts) => (facts = f),
		setToken: (t: string | undefined) => (token = t),
		failToken: () => (tokenFails = true),
		get prefs() {
			return prefs;
		},
		get last() {
			return views[views.length - 1]!;
		}
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('opening the dialog', () => {
	it('shows a ready-made message at once, from the saved choices, and goes to ask for a better one', async () => {
		const w = world({ relation: 'dad', language: 'hinglish' });
		w.session.begin();
		expect(w.last).toMatchObject({
			relation: 'dad',
			language: 'hinglish',
			line: '',
			text: w.ready(0),
			result: null,
			writing: true,
			edited: false
		});
		await w.settle();
		expect(w.asked).toHaveLength(1);
		expect(w.asked[0]!.args).toEqual({
			relation: 'dad',
			language: 'hinglish',
			facts: { ate: ['lunch'] },
			note: '',
			authToken: 'jwt',
			seed: SEED,
			step: 0
		});
	});

	it('starts from the default choices when nothing was saved', async () => {
		const w = world();
		w.session.begin();
		expect(w.last).toMatchObject({ relation: 'mum', language: 'english' });
	});

	it('swaps in the model’s message when it arrives, and says it is hers', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.asked[0]!.answer(w.mom());
		await w.settle();
		expect(w.last).toMatchObject({ text: MOM, writing: false, edited: false, result: { source: 'mom', text: MOM } });
	});

	it('keeps the ready-made message when that is all there was, and still stops saying she is writing', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.asked[0]!.answer(w.fallback(0, 'limit'));
		await w.settle();
		expect(w.last.text).toBe(w.ready(0));
		expect(w.last.writing).toBe(false);
		expect(w.last.result).toEqual(w.fallback(0, 'limit'));
	});

	it('asks with the account’s token, and without one when there is no account', async () => {
		const w = world();
		w.setToken(undefined);
		w.session.begin();
		await w.settle();
		expect(w.asked[0]!.args.authToken).toBeUndefined();
	});

	it('does not wait forever for a token that will not come', async () => {
		const w = world();
		w.failToken();
		w.session.begin();
		await w.settle();
		expect(w.asked).toHaveLength(1);
		expect(w.asked[0]!.args.authToken).toBeUndefined();
	});

	it('reads today’s good news when it asks, not when the dialog was made', async () => {
		const w = world();
		w.setFacts({ feeling: 'great' });
		w.session.begin();
		await w.settle();
		expect(w.asked[0]!.args.facts).toEqual({ feeling: 'great' });
	});

	it('never says it is writing for ever: a model that throws is a ready-made message', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.asked[0]!.fail(new Error('boom'));
		await w.settle();
		expect(w.last.writing).toBe(false);
		expect(w.last.result).toMatchObject({ source: 'ready-made', why: 'unreachable' });
		expect(w.last.text).toBe(w.ready(0));
	});
});

describe('the newest question wins', () => {
	it('drops an answer to a question that was asked before another one', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.another();
		await w.settle();
		expect(w.asked).toHaveLength(2);

		w.asked[1]!.answer(w.mom('second. hey mum, the exam went well and i ate lunch. call tonight?'));
		await w.settle();
		expect(w.last.text).toBe('second. hey mum, the exam went well and i ate lunch. call tonight?');

		// the first one limps in afterwards and is ignored
		w.asked[0]!.answer(w.mom('first. hey mum, this is the stale one, call me later please.'));
		await w.settle();
		expect(w.last.text).toBe('second. hey mum, the exam went well and i ate lunch. call tonight?');
		expect(w.last.result).toEqual({ source: 'mom', text: 'second. hey mum, the exam went well and i ate lunch. call tonight?' });
	});

	it('drops the older answer when it arrives first, too, and keeps waiting for the newer', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.another();
		await w.settle();

		w.asked[0]!.answer(w.mom('first. hey mum, this is the stale one, call me later please.'));
		await w.settle();
		expect(w.last.text).toBe(w.ready(1));
		expect(w.last.writing).toBe(true);

		w.asked[1]!.answer(w.mom());
		await w.settle();
		expect(w.last).toMatchObject({ text: MOM, writing: false });
	});

	it('drops an answer that arrives after the dialog was closed, and stays quiet', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.end();
		const quiet = w.views.length;
		w.asked[0]!.answer(w.mom());
		await w.settle();
		expect(w.views).toHaveLength(quiet);
		expect(w.last.writing).toBe(false);
		expect(w.last.text).toBe(w.ready(0));
	});

	it('does not let a question from the last time it was open answer this time', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.end();
		w.session.begin();
		await w.settle();
		expect(w.asked).toHaveLength(2);
		w.asked[0]!.answer(w.mom('old. hey mum, this came from the last opening, call me later.'));
		await w.settle();
		expect(w.last.text).toBe(w.ready(0));
		w.asked[1]!.answer(w.mom());
		await w.settle();
		expect(w.last.text).toBe(MOM);
	});

	it('starts each opening from nothing: step, count, typing and line', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.another();
		w.session.another();
		w.session.setLine('my exam went well');
		w.session.typed('mine');
		w.session.end();
		w.session.begin();
		await w.settle();
		expect(w.last).toMatchObject({ line: '', edited: false, text: w.ready(0) });
		expect(w.asked.at(-1)!.args.step).toBe(0);
	});
});

describe('typing in the message makes it the student’s', () => {
	it('is not overwritten by a model answer that arrives afterwards', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.typed('hi ma, i am typing my own thing here');
		w.asked[0]!.answer(w.mom());
		await w.settle();
		expect(w.last.text).toBe('hi ma, i am typing my own thing here');
		expect(w.last.edited).toBe(true);
		expect(w.last.writing).toBe(false);
	});

	it('marks the message as edited, and shows what was typed', () => {
		const w = world();
		w.session.begin();
		w.session.typed('x');
		expect(w.last).toMatchObject({ text: 'x', edited: true });
	});

	it('lets the ready-made one go on being replaced until someone types', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.asked[0]!.answer(w.mom());
		await w.settle();
		expect(w.last.text).toBe(MOM);
		w.session.typed(`${MOM} and i love you`);
		expect(w.last.edited).toBe(true);
	});

	it('is replaced on purpose by "another one", which they asked for by name', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.typed('mine');
		w.session.another();
		expect(w.last).toMatchObject({ text: w.ready(1), edited: false });
	});

	describe('and is not lost to a tap on the wrong chip', () => {
		it('stays when they choose someone else, and the choice is still saved', async () => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.session.typed('mine again');
			w.session.pickRelation('dad');
			expect(w.last).toMatchObject({ relation: 'dad', text: 'mine again', edited: true, writing: false });
			expect(w.prefs).toEqual({ relation: 'dad', language: 'english' });
		});

		it('stays when they choose the other language', async () => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.session.typed('mine');
			w.session.pickLanguage('hinglish');
			expect(w.last).toMatchObject({ language: 'hinglish', text: 'mine', edited: true, writing: false });
			expect(w.prefs).toEqual({ relation: 'mum', language: 'hinglish' });
		});

		it('asks nothing more, and drops the answer to the question that was already out', async () => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.session.typed('mine');
			w.session.pickRelation('dad');
			await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
			expect(w.asked).toHaveLength(1);
			w.asked[0]!.answer(w.mom());
			await w.settle();
			// the answer was written for someone else: it is not kept anywhere, not even as where the message came from
			expect(w.last).toMatchObject({ text: 'mine', edited: true, writing: false, result: null });
		});

		it('also cancels a question that was only waiting for the choosing to stop', async () => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.asked[0]!.answer(w.fallback());
			await w.settle();
			w.session.pickRelation('dad');
			w.session.typed('mine');
			w.session.pickLanguage('hinglish');
			await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
			expect(w.asked).toHaveLength(1);
			expect(w.last).toMatchObject({ text: 'mine', edited: true, writing: false });
		});

		it('leaves "another one" to walk the ready-made messages of the new choice', async () => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.session.typed('mine');
			w.session.pickRelation('dad');
			w.session.another();
			expect(w.last).toMatchObject({ text: w.ready(1, { relation: 'dad' }), edited: false });
		});

		it.each(['', '   ', '\n ', '\t'])('is not kept when nothing is left of it (%j)', async (left) => {
			const w = world();
			w.session.begin();
			await w.settle();
			w.session.typed('mine');
			w.session.typed(left);
			w.session.pickRelation('dad');
			expect(w.last).toMatchObject({ text: w.ready(0, { relation: 'dad' }), edited: false, writing: true });
		});
	});
});

describe('choosing who it is for, and the language', () => {
	it('changes the ready-made message at once and saves the choice', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.pickRelation('grandparent');
		expect(w.last).toMatchObject({ relation: 'grandparent', text: w.ready(0, { relation: 'grandparent' }), writing: true, result: null });
		expect(w.saved.at(-1)).toEqual({ relation: 'grandparent', language: 'english' });
		w.session.pickLanguage('hinglish');
		expect(w.last).toMatchObject({ language: 'hinglish', text: w.ready(0, { relation: 'grandparent', language: 'hinglish' }) });
		expect(w.saved.at(-1)).toEqual({ relation: 'grandparent', language: 'hinglish' });
	});

	it('does not ask the model until the choosing has stopped', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		expect(w.asked).toHaveLength(1);

		w.session.pickRelation('dad');
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
		expect(w.asked).toHaveLength(1);
		w.session.pickRelation('sibling');
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
		w.session.pickLanguage('hinglish');
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
		// three choices in a row, each inside the last one's window: still only the first question
		expect(w.asked).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(2);
		expect(w.asked).toHaveLength(2);
		expect(w.asked[1]!.args).toMatchObject({ relation: 'sibling', language: 'hinglish', step: 0 });
	});

	it('forgets the older question when it is changed, so the first answer does not land on the second choice', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.pickRelation('dad');
		w.asked[0]!.answer(w.mom('for mum. hey mum, this was asked before you changed your mind, call me.'));
		await w.settle();
		expect(w.last.text).toBe(w.ready(0, { relation: 'dad' }));
		expect(w.last.writing).toBe(true);
	});

	it('does nothing when the choice has not changed', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		const before = w.views.length;
		w.session.pickRelation('mum');
		w.session.pickLanguage('english');
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
		expect(w.views).toHaveLength(before);
		expect(w.asked).toHaveLength(1);
		expect(w.saved).toHaveLength(0);
	});

	it('restarts the ready-made messages from the first when someone else is chosen', async () => {
		const w = world();
		w.session.begin();
		w.session.another();
		w.session.another();
		expect(w.last.text).toBe(w.ready(2));
		w.session.pickRelation('dad');
		expect(w.last.text).toBe(w.ready(0, { relation: 'dad' }));
	});

	it('stops a pending question when the dialog is closed', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.pickRelation('dad');
		w.session.end();
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
		expect(w.asked).toHaveLength(1);
		expect(w.last.writing).toBe(false);
	});
});

describe('another one', () => {
	it('walks the ready-made messages and asks again straight away', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.another();
		expect(w.last).toMatchObject({ text: w.ready(1), result: null, writing: true, edited: false });
		await w.settle();
		expect(w.asked).toHaveLength(2);
		expect(w.asked[1]!.args.step).toBe(1);
		w.session.another();
		await w.settle();
		expect(w.asked[2]!.args.step).toBe(2);
	});

	it('does not wait for the settling pause the choices do', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.pickRelation('dad');
		w.session.another();
		await w.settle();
		expect(w.asked).toHaveLength(2);
		// and the choice's own pending question is gone, not left to fire a second time
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
		expect(w.asked).toHaveLength(2);
	});

	it('stops asking the model after a few goes, and carries on with the ready-made ones', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		for (let i = 1; i < DRAFTS_PER_OPENING; i++) {
			w.session.another();
			await w.settle();
		}
		expect(w.asked).toHaveLength(DRAFTS_PER_OPENING);

		w.session.another();
		await w.settle();
		expect(w.asked).toHaveLength(DRAFTS_PER_OPENING);
		expect(w.last).toMatchObject({ text: w.ready(DRAFTS_PER_OPENING), writing: false });
		expect(w.last.result).toEqual({ source: 'ready-made', text: w.ready(DRAFTS_PER_OPENING), why: 'limit' });

		w.session.another();
		await w.settle();
		expect(w.asked).toHaveLength(DRAFTS_PER_OPENING);
		expect(w.last.text).toBe(w.ready(DRAFTS_PER_OPENING + 1));
	});

	it('counts the choices’ questions against the same few, so tapping through them is not a way round it', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		const people = ['dad', 'parents', 'sibling', 'grandparent', 'home', 'mum', 'dad', 'parents'] as const;
		for (const person of people) {
			w.session.pickRelation(person);
			await vi.advanceTimersByTimeAsync(SETTLE_MS + 1);
		}
		expect(w.asked.length).toBe(DRAFTS_PER_OPENING);
	});

	it('gives a new opening a fresh few', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		for (let i = 1; i < DRAFTS_PER_OPENING + 2; i++) {
			w.session.another();
			await w.settle();
		}
		w.session.end();
		const before = w.asked.length;
		w.session.begin();
		await w.settle();
		expect(w.asked.length).toBe(before + 1);
	});
});

describe('adding a line of their own', () => {
	it('is sent as the note, and cut to what a note may be', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.setLine('my exam went well');
		expect(w.last.line).toBe('my exam went well');
		w.session.useLine();
		await w.settle();
		expect(w.asked[1]!.args.note).toBe('my exam went well');

		w.session.setLine('x'.repeat(MAX_NOTE_CHARS + 50));
		expect(w.last.line).toHaveLength(MAX_NOTE_CHARS);
	});

	it('replaces the message with the model’s version of it, even over what they had typed', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.typed('something i started typing');
		w.session.setLine('my exam went well');
		w.session.useLine();
		await w.settle();
		w.asked[1]!.answer(w.mom());
		await w.settle();
		expect(w.last).toMatchObject({ text: MOM, edited: false, writing: false });
	});

	it('but not over words typed after they asked', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.setLine('my exam went well');
		w.session.useLine();
		await w.settle();
		w.session.typed('i changed my mind and wrote this');
		w.asked[1]!.answer(w.mom());
		await w.settle();
		expect(w.last).toMatchObject({ text: 'i changed my mind and wrote this', edited: true });
	});

	it('and leaves what they had typed alone when the model had nothing better to say', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.typed('my own message to her');
		w.session.setLine('my exam went well');
		w.session.useLine();
		await w.settle();
		w.asked[1]!.answer(w.fallback(0, 'unreachable'));
		await w.settle();
		expect(w.last).toMatchObject({ text: 'my own message to her', edited: true, writing: false });
	});

	it('does not wait for the settling pause either, since they pressed the button', async () => {
		const w = world();
		w.session.begin();
		await w.settle();
		w.session.pickRelation('dad');
		w.session.setLine('my exam went well');
		w.session.useLine();
		await w.settle();
		expect(w.asked).toHaveLength(2);
		expect(w.asked[1]!.args).toMatchObject({ relation: 'dad', note: 'my exam went well' });
	});
});

describe('whatever happens, it ends in a message to send', () => {
	it('is never empty after opening, whichever way the model goes', async () => {
		for (const outcome of ['answer-mom', 'answer-fallback', 'throw', 'never'] as const) {
			const w = world();
			w.session.begin();
			await w.settle();
			if (outcome === 'answer-mom') w.asked[0]!.answer(w.mom());
			if (outcome === 'answer-fallback') w.asked[0]!.answer(w.fallback(0, 'slow'));
			if (outcome === 'throw') w.asked[0]!.fail('x');
			await w.settle();
			expect(w.last.text.trim().length, outcome).toBeGreaterThan(0);
		}
	});

	it('is every ready-made message there is, for every person, in both languages, on every step', async () => {
		const w = world();
		w.session.begin();
		for (const relation of ['mum', 'dad', 'parents', 'sibling', 'grandparent', 'home'] as const) {
			w.session.pickRelation(relation);
			for (const language of ['english', 'hinglish'] as const) {
				w.session.pickLanguage(language);
				for (let i = 0; i < 6; i++) {
					expect(w.last.text).toBe(w.ready(i, { relation, language }));
					w.session.another();
				}
				w.session.pickLanguage(language === 'english' ? 'hinglish' : 'english');
				w.session.pickLanguage(language);
			}
		}
	});
});
