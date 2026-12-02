import { describe, expect, it } from 'vitest';
import {
	DEFAULT_HOME_PREFS,
	GOOD_SLEEP_HOURS,
	LANGUAGES,
	MAX_DRAFT_CHARS,
	MIN_DRAFT_CHARS,
	RELATIONS,
	allTemplates,
	homeFacts,
	isLanguage,
	isRelation,
	loadHomePrefs,
	saveHomePrefs,
	smsUrl,
	templateCount,
	templateDraft,
	whatsappUrl,
	type Language,
	type Relation
} from './home-text';
import { checkDraft } from '../llm/home-text';
import type { KV } from '../prefs';

function memoryStore(initial: Record<string, string> = {}): KV & { data: Record<string, string> } {
	const data = { ...initial };
	return {
		data,
		getItem: (k) => (k in data ? data[k]! : null),
		setItem: (k, v) => {
			data[k] = v;
		}
	};
}

describe('the ready-made messages', () => {
	const all = allTemplates();

	it('cover every person in both languages, with enough that "another one" is not the same one', () => {
		for (const { value: relation } of RELATIONS) {
			for (const { value: language } of LANGUAGES) {
				expect(templateCount(relation, language), `${relation}/${language}`).toBeGreaterThanOrEqual(5);
			}
		}
		expect(all).toHaveLength(RELATIONS.length * LANGUAGES.length * 5);
	});

	it('are all different from each other', () => {
		expect(new Set(all.map((t) => t.text)).size).toBe(all.length);
	});

	it('all pass the very gate the model is held to, unchanged', () => {
		for (const { relation, language, text } of all) {
			const checked = checkDraft(text);
			expect(checked.ok, `${relation}/${language}: ${text}`).toBe(true);
			if (checked.ok) expect(checked.text, text).toBe(text);
		}
	});

	it('are texts, not letters', () => {
		for (const { text } of all) {
			expect(text.length).toBeGreaterThanOrEqual(MIN_DRAFT_CHARS);
			expect(text.length).toBeLessThanOrEqual(MAX_DRAFT_CHARS);
			expect(text).not.toMatch(/\n/);
		}
	});

	it('hold no digit, address, link or placeholder: nothing in them is a fact the student has not lived', () => {
		for (const { text } of all) {
			expect(text, text).not.toMatch(/\d/);
			expect(text, text).not.toMatch(/@|https?:|www\./i);
			expect(text, text).not.toMatch(/[[\]{}<>]/);
		}
	});

	it('do not sound like the app: no assistant, no service desk, no emoji', () => {
		for (const { text } of all) {
			expect(text, text).not.toMatch(/\b(?:ai|assistant|app|mom\.exe|chatbot)\b/i);
			expect(text, text).not.toMatch(/let me know if|feel free to|is there anything else/i);
			// eslint-disable-next-line no-misleading-character-class
			expect(text, text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
		}
	});

	it('say something a person would answer: each one asks or invites', () => {
		for (const { text } of all) {
			const invites = /\?|call|baat|batao|bata|tell|send|sunana|bolna/i.test(text);
			expect(invites, text).toBe(true);
		}
	});
});

describe('templateDraft', () => {
	it('gives the same message for the same day, so reopening the dialog does not reshuffle it', () => {
		expect(templateDraft('mum', 'english', '2026-12-02')).toBe(templateDraft('mum', 'english', '2026-12-02'));
		expect(templateDraft('mum', 'english', '2026-12-02', 0)).toBe(templateDraft('mum', 'english', '2026-12-02'));
	});

	it('walks the whole pool, once each, before it comes round again', () => {
		for (const { value: relation } of RELATIONS) {
			for (const { value: language } of LANGUAGES) {
				const n = templateCount(relation, language);
				const seen = Array.from({ length: n }, (_, step) => templateDraft(relation, language, '2026-12-02', step));
				expect(new Set(seen).size, `${relation}/${language}`).toBe(n);
				expect(templateDraft(relation, language, '2026-12-02', n)).toBe(seen[0]);
			}
		}
	});

	it('answers in the language and to the person that was asked for', () => {
		const pools = new Map<string, Set<string>>();
		for (const { relation, language, text } of allTemplates()) {
			const key = `${relation}/${language}`;
			pools.set(key, (pools.get(key) ?? new Set()).add(text));
		}
		for (const { value: relation } of RELATIONS) {
			for (const { value: language } of LANGUAGES) {
				for (let step = 0; step < 8; step++) {
					const text = templateDraft(relation, language, 'any day', step);
					expect(pools.get(`${relation}/${language}`)!.has(text)).toBe(true);
				}
			}
		}
	});

	it('does not always begin in the same place: a different day can open on a different message', () => {
		const firsts = new Set<string>();
		for (let day = 1; day <= 28; day++) firsts.add(templateDraft('mum', 'english', `2026-11-${String(day).padStart(2, '0')}`));
		expect(firsts.size).toBeGreaterThan(1);
	});

	it('treats a step that is not a whole number at or above zero as the start', () => {
		const start = templateDraft('dad', 'hinglish', 'seed', 0);
		expect(templateDraft('dad', 'hinglish', 'seed', -3)).toBe(start);
		expect(templateDraft('dad', 'hinglish', 'seed', Number.NaN)).toBe(start);
		expect(templateDraft('dad', 'hinglish', 'seed', Number.POSITIVE_INFINITY)).toBe(start);
		expect(templateDraft('dad', 'hinglish', 'seed', 1.9)).toBe(templateDraft('dad', 'hinglish', 'seed', 1));
	});
});

describe('isRelation and isLanguage', () => {
	it('accept exactly the listed values', () => {
		for (const { value } of RELATIONS) expect(isRelation(value)).toBe(true);
		for (const { value } of LANGUAGES) expect(isLanguage(value)).toBe(true);
		for (const bad of ['', 'Mum', 'friend', 'english', null, undefined, 3, {}, ['mum']]) expect(isRelation(bad)).toBe(false);
		for (const bad of ['', 'English', 'hindi', 'mum', null, undefined, 3, {}, ['english']]) expect(isLanguage(bad)).toBe(false);
	});
});

describe('homeFacts: good news only', () => {
	const day = (over: Partial<Parameters<typeof homeFacts>[0] & object> = {}) => ({
		sleep_hours: null,
		meals: null,
		quick: null,
		...over
	});

	it('is nothing at all when there is nothing, or nothing that is good news', () => {
		expect(homeFacts(null)).toEqual({});
		expect(homeFacts(undefined)).toEqual({});
		expect(homeFacts(day())).toEqual({});
		expect(homeFacts(day({ meals: { b: null, l: null, s: null, d: null } }))).toEqual({});
	});

	it('offers a night only when it was a decent one', () => {
		expect(homeFacts(day({ sleep_hours: 4 }))).toEqual({});
		expect(homeFacts(day({ sleep_hours: GOOD_SLEEP_HOURS - 0.1 }))).toEqual({});
		expect(homeFacts(day({ sleep_hours: GOOD_SLEEP_HOURS }))).toEqual({ slept_hours: 7 });
		expect(homeFacts(day({ sleep_hours: 8.2 }))).toEqual({ slept_hours: 8 });
		expect(homeFacts(day({ sleep_hours: 8.3 }))).toEqual({ slept_hours: 8.5 });
	});

	it('cannot offer more hours than a night has, or a number that is not one', () => {
		expect(homeFacts(day({ sleep_hours: 40 }))).toEqual({ slept_hours: 24 });
		expect(homeFacts(day({ sleep_hours: Number.NaN }))).toEqual({});
		expect(homeFacts(day({ sleep_hours: Number.POSITIVE_INFINITY }))).toEqual({});
		expect(homeFacts(day({ sleep_hours: '8' as unknown as number }))).toEqual({});
	});

	it('names the meals that happened and never the ones that did not', () => {
		expect(homeFacts(day({ meals: { b: true, l: false, s: null, d: true } }))).toEqual({ ate: ['breakfast', 'dinner'] });
		expect(homeFacts(day({ meals: { b: false, l: false, s: false, d: false } }))).toEqual({});
		expect(homeFacts(day({ meals: { b: true, l: true, s: true, d: true } }))).toEqual({
			ate: ['breakfast', 'lunch', 'snack', 'dinner']
		});
	});

	it('says how the day felt only when it felt fine', () => {
		expect(homeFacts(day({ quick: 'rough' }))).toEqual({});
		expect(homeFacts(day({ quick: 'okay' }))).toEqual({ feeling: 'okay' });
		expect(homeFacts(day({ quick: 'great' }))).toEqual({ feeling: 'great' });
	});

	it('puts a rough day, skipped meals and a short night out of reach of the model altogether', () => {
		const rough = homeFacts(day({ sleep_hours: 3, quick: 'rough', meals: { b: false, l: false, s: false, d: false } }));
		expect(rough).toEqual({});
		expect(JSON.stringify(rough)).not.toMatch(/rough|skip|false|3/);
	});

	it('only ever has the keys the edge function accepts', () => {
		const everything = homeFacts(day({ sleep_hours: 9, quick: 'great', meals: { b: true, l: true, s: true, d: true } }));
		expect(Object.keys(everything).sort()).toEqual(['ate', 'feeling', 'slept_hours']);
	});
});

describe('the links that carry a text out of the app', () => {
	const nasty = 'hey ma & dad? ok #1 / 100% — "quotes" and a\nnew line, chai ☕ ~!*()\'';

	it('hand the text to WhatsApp, whole and encoded, with no one to send it to', () => {
		const url = whatsappUrl(nasty);
		expect(url.startsWith('https://wa.me/?text=')).toBe(true);
		const parsed = new URL(url);
		expect(parsed.origin + parsed.pathname).toBe('https://wa.me/');
		expect(parsed.searchParams.get('text')).toBe(nasty);
		expect([...parsed.searchParams.keys()]).toEqual(['text']);
		expect(url).not.toMatch(/[\s"]/);
	});

	it('hand the text to the messages app, whole and encoded, with no one to send it to', () => {
		const url = smsUrl(nasty);
		expect(url.startsWith('sms:?&body=')).toBe(true);
		expect(decodeURIComponent(url.slice('sms:?&body='.length))).toBe(nasty);
		expect(url).not.toMatch(/[\s"]/);
		// a recipient would sit between "sms:" and the "?", and nothing does
		expect(url.slice(0, 'sms:?'.length)).toBe('sms:?');
	});

	it('survive the longest text there can be', () => {
		const longest = 'a'.repeat(MAX_DRAFT_CHARS);
		expect(new URL(whatsappUrl(longest)).searchParams.get('text')).toBe(longest);
		expect(whatsappUrl(longest).length).toBeLessThan(2000);
	});
});

describe('what is remembered between visits', () => {
	const KEY = 'momexe:home-text';

	it('is the default until something is saved', () => {
		expect(loadHomePrefs(memoryStore())).toEqual(DEFAULT_HOME_PREFS);
		expect(DEFAULT_HOME_PREFS).toEqual({ relation: 'mum', language: 'english' });
	});

	it('is exactly the two choices, and comes back as saved', () => {
		const store = memoryStore();
		saveHomePrefs({ relation: 'grandparent', language: 'hinglish' }, store);
		expect(loadHomePrefs(store)).toEqual({ relation: 'grandparent', language: 'hinglish' });
		expect(JSON.parse(store.data[KEY]!)).toEqual({ relation: 'grandparent', language: 'hinglish' });
	});

	it('holds nothing else, however much it is handed: no name, no number, no draft', () => {
		const store = memoryStore();
		const handed = {
			relation: 'mum',
			language: 'english',
			name: 'Asha Sharma',
			phone: '+91 98765 43210',
			draft: 'hey ma',
			note: 'tell her about the exam'
		} as unknown as { relation: Relation; language: Language };
		saveHomePrefs(handed, store);
		const raw = store.data[KEY]!;
		expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['language', 'relation']);
		expect(raw).not.toMatch(/Asha|98765|hey ma|exam/);
		expect(Object.keys(store.data)).toEqual([KEY]);
	});

	it('takes what it can read and defaults the rest, one field at a time', () => {
		expect(loadHomePrefs(memoryStore({ [KEY]: JSON.stringify({ relation: 'dad', language: 'klingon' }) }))).toEqual({
			relation: 'dad',
			language: 'english'
		});
		expect(loadHomePrefs(memoryStore({ [KEY]: JSON.stringify({ relation: 'boss', language: 'hinglish' }) }))).toEqual({
			relation: 'mum',
			language: 'hinglish'
		});
	});

	it('shrugs off anything stored that is not what it wrote', () => {
		for (const junk of ['', 'not json', 'null', '[]', '3', '"mum"', '{"relation":{"x":1}}']) {
			expect(loadHomePrefs(memoryStore({ [KEY]: junk })), junk).toEqual(DEFAULT_HOME_PREFS);
		}
	});

	it('does not throw when the browser will not let it read or write', () => {
		const angry: KV = {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('full');
			}
		};
		expect(loadHomePrefs(angry)).toEqual(DEFAULT_HOME_PREFS);
		expect(() => saveHomePrefs({ relation: 'dad', language: 'english' }, angry)).not.toThrow();
		expect(loadHomePrefs(null)).toEqual(DEFAULT_HOME_PREFS);
		expect(() => saveHomePrefs({ relation: 'dad', language: 'english' }, null)).not.toThrow();
	});

	it('refuses to store a value it was not given a list for', () => {
		const store = memoryStore();
		saveHomePrefs({ relation: 'boss' as Relation, language: 'klingon' as Language }, store);
		expect(loadHomePrefs(store)).toEqual(DEFAULT_HOME_PREFS);
	});
});
