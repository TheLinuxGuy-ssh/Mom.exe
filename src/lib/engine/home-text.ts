/**
 * Text home: the part that needs no model, no network and no account.
 *
 * The app's one steady piece of advice is "the warmest voice you have is not in here" (the cat says
 * it every day), and the commonest reason a student does not call home is not that they do not want
 * to, it is that the first sentence is hard. This writes the first sentence.
 *
 * What lives here is everything that must work with the signal gone: a pool of ready-made messages
 * for every person and language, a deterministic way to walk through them, the facts about today that
 * are safe to hand to the model for a better one, and the two links that carry a finished text out
 * of the app. The model's version (`$lib/llm/home-text`) is an upgrade on top of this, never a
 * requirement, and anything it says is held to the same gate these messages pass.
 *
 * Two things this deliberately never does:
 *
 *   - It never holds a name or a number. The text is addressed to "mum", not to anyone in a contact
 *     list, and the person it goes to is chosen in the messaging app the student sends it from. The
 *     only things remembered on this device are who it is for and which language.
 *   - It never writes anything that sounds like a report. Every message here is the kind a person
 *     sends to the people they live far from: small, specific and ending with a reason to answer.
 */
import type { QuickBand } from '../storage/types';
import type { KV } from '../prefs';
import { hash } from './cat-visit';

export type Relation = 'mum' | 'dad' | 'parents' | 'sibling' | 'grandparent' | 'home';
export type Language = 'english' | 'hinglish';

export const RELATIONS: readonly { value: Relation; label: string }[] = [
	{ value: 'mum', label: 'mum' },
	{ value: 'dad', label: 'dad' },
	{ value: 'parents', label: 'both of them' },
	{ value: 'sibling', label: 'sibling' },
	{ value: 'grandparent', label: 'grandparent' },
	{ value: 'home', label: 'someone back home' }
];

export const LANGUAGES: readonly { value: Language; label: string }[] = [
	{ value: 'english', label: 'English' },
	{ value: 'hinglish', label: 'Hinglish' }
];

/** The longest a draft may be. A text, not a letter, and short enough for any messaging app's preview. */
export const MAX_DRAFT_CHARS = 280;
export const MIN_DRAFT_CHARS = 20;

/** The longest line the student may add for the model to work in. */
export const MAX_NOTE_CHARS = 140;

/**
 * How many times one opening of the dialog may ask the model. Each ask is a metered call on the
 * operator's key, and "another one" is a button a person can press thirty times in a row; past this
 * the ready-made messages carry on by themselves, and nothing is lost but variety.
 */
export const DRAFTS_PER_OPENING = 6;

export const isRelation = (v: unknown): v is Relation => RELATIONS.some((r) => r.value === v);
export const isLanguage = (v: unknown): v is Language => LANGUAGES.some((l) => l.value === v);

/**
 * The ready-made messages. Written to be read aloud and to be true of nearly anyone's Tuesday: no
 * digits, no names, no claim about what happened that the student has not lived. Hinglish avoids
 * verb forms that give away the writer's gender, because the app does not know it and a text that
 * announces the wrong one is worse than one that is a little plain.
 */
const TEMPLATES: Record<Relation, Record<Language, readonly string[]>> = {
	mum: {
		english: [
			'hey ma, no reason, just thinking of you. what did you cook today?',
			'mum, quick check-in. i ate properly today, promise. did you?',
			'i wanted to hear your voice more than anything. are you free for a call tonight?',
			'hi mum. something small happened today and i thought of you first. can i call you later?',
			'miss you. tell me one thing that happened at home today, anything at all.'
		],
		hinglish: [
			'mummy, kya kar rahi ho? bas aise hi yaad aa gayi. aaj raat call karun?',
			'ma, maine khana kha liya, tension mat lena. aapne kha liya?',
			'aaj ka din achha tha, bas aapko batana tha. free ho toh call karo?',
			'mummy, ek baat batani thi, kuch bada nahi hai. raat ko baat karte hain?',
			'bahut yaad aa rahi ho. aaj ghar pe kya special bana?'
		]
	},
	dad: {
		english: [
			'hi dad, just checking in. how was your day? tell me one good thing.',
			'dad, did you eat on time today? i did. thought i would check on you for a change.',
			'hey dad. nothing urgent, i just felt like telling you about my day. got five minutes tonight?',
			'dad, i have been meaning to say thank you for something. i will call you later.',
			'hi dad. send me a photo of whatever you are up to right now. anything.'
		],
		hinglish: [
			'papa, kaise ho? bas hal-chaal puchna tha. aaj ka din kaisa raha?',
			'papa, khana time pe khaya na aapne? maine kha liya, fikar mat karna.',
			'papa, free ho toh raat ko call karte hain? kuch khaas nahi, bas baat karni hai.',
			'papa, ek chhoti si baat batani thi, achhi wali. baad mein call karun?',
			'aaj aapki yaad aayi. ghar pe kya chal raha hai?'
		]
	},
	parents: {
		english: [
			'hi both of you. no news, just wanted to say hello. how is everyone doing?',
			'hey mum, hey dad. i ate properly today, so please do not ask twice. did you two eat?',
			'just thinking about you both. free for a quick call tonight?',
			'hey you two. tell me what is for dinner at home tonight, i am already jealous.',
			'hi mum and dad. small update: i am doing okay. big update: i miss home food. can i call later?'
		],
		hinglish: [
			'mummy papa, kaise ho dono? bas yaad aa rahi thi aap dono ki.',
			'hi mummy papa, maine khana kha liya, ab aap dono bhi kha lo. aaj raat call karein?',
			'ghar pe aaj kya bana hai? yahan sab theek hai, bas ghar ke khane ki bahut yaad aa rahi hai.',
			'mummy papa, free ho toh thodi der baat karein? kuch khaas nahi, bas aap dono se baat karni hai.',
			'aap dono ka din kaisa raha? ek achhi baat meri taraf se bhi hai, raat ko call par bataate hain.'
		]
	},
	sibling: {
		english: [
			'hey. no reason. just checking you are alive and eating. how is it going?',
			'send me the funniest thing that happened to you this week. i need it.',
			'i just remembered something embarrassing from when we were kids and i am laughing. call me?',
			'how is everything? and by everything i mean mum and dad. report please.',
			'random thought: we should talk more. what are you up to this weekend?'
		],
		hinglish: [
			'oye, kya chal raha hai? bas check karna tha ki zinda hai ya nahi.',
			'is hafte ki sabse funny baat bata. mujhe abhi zarurat hai.',
			'ghar pe sab theek hai? sach batana, mummy toh hamesha "sab theek" hi bolti hain.',
			'aaj raat free hai? thodi der call karte hain, bohot time ho gaya.',
			'kuch random yaad aaya aur hasi aa gayi. call karun?'
		]
	},
	grandparent: {
		english: [
			'hi, it is me. thinking of you today. did you have your tea?',
			'hello! i wanted to hear your voice. are you free for a call soon?',
			'i ate well today, so you do not have to worry. now tell me what you ate.',
			'i remembered the stories you used to tell me. will you tell me one again when we talk?',
			'just saying hi and sending love. how are you feeling today?'
		],
		hinglish: [
			'namaste! aapki bahut yaad aa rahi thi. chai pi li aapne?',
			'aapki awaaz sunni thi. free ho toh abhi call karun?',
			'maine achhe se khana kha liya hai, fikar mat karna. aapne kya khaya?',
			'aapki wo purani kahaniyan yaad aa gayi. agli baar phone par ek phir se sunana.',
			'bas hello bolna tha aur pyaar bhejna tha. tabiyat kaisi hai aaj?'
		]
	},
	home: {
		english: [
			'hey, thinking about home today. what is going on there? tell me all the small things.',
			'random check-in: how are you doing? like actually.',
			'i miss the little things from home. what has changed since i left?',
			'no agenda, just wanted to say hi. free for a call this week?',
			'tell me one thing that happened at home today. it can be tiny.'
		],
		hinglish: [
			'ghar ki yaad aa rahi thi. wahan kya chal raha hai? chhoti chhoti baatein batao.',
			'bas hal-chaal puchna tha. sach mein, kaisa chal raha hai sab?',
			'ghar ki chhoti chhoti cheezon ki bahut yaad aati hai. kuch badla wahan?',
			'koi agenda nahi, bas hello bolna tha. is hafte call karein?',
			'aaj ghar pe kuch hua? chhota sa bhi chalega, batao.'
		]
	}
};

/** How many ready-made messages there are for this person and language. */
export function templateCount(relation: Relation, language: Language): number {
	return TEMPLATES[relation][language].length;
}

/** Every ready-made message, for the tests that hold them all to the same gate as the model's. */
export function allTemplates(): { relation: Relation; language: Language; text: string }[] {
	const out: { relation: Relation; language: Language; text: string }[] = [];
	for (const { value: relation } of RELATIONS) {
		for (const { value: language } of LANGUAGES) {
			for (const text of TEMPLATES[relation][language]) out.push({ relation, language, text });
		}
	}
	return out;
}

/**
 * A ready-made message, chosen from the seed and walked forward by `step`.
 *
 * Deterministic on purpose, for the same reason the cat's lines are: the same day opens on the same
 * first message instead of a different one each time the dialog is opened, and "another one" is a
 * predictable walk through the pool rather than a dice roll that can repeat itself. `seed` is
 * whatever the caller wants it to vary by, in practice the date.
 */
export function templateDraft(relation: Relation, language: Language, seed: string, step = 0): string {
	const pool = TEMPLATES[relation][language];
	const base = Math.abs(hash(`${seed}:${relation}:${language}`));
	const offset = Number.isFinite(step) ? Math.max(0, Math.trunc(step)) : 0;
	return pool[(base + offset) % pool.length]!;
}

/**
 * What about today may be offered to the model, which is to say good news and nothing else.
 *
 * Chosen by construction rather than by instruction. A text home that opens with "i slept three
 * hours and skipped lunch" is not what the student came here to send, and "the prompt says not to
 * mention it" is a promise a model can break. Facts that would worry someone are never put in front
 * of it: sleep is offered only when it was a decent night, meals only the ones that happened, and how
 * the day felt only when it was fine. What the student wants her to know beyond that, they say
 * themselves, in their own line.
 */
export interface HomeFacts {
	slept_hours?: number;
	ate?: ('breakfast' | 'lunch' | 'snack' | 'dinner')[];
	feeling?: 'okay' | 'great';
}

/** The meal slots a check-in records, and what each is called when it is said out loud. */
const MEAL_SLOTS = [
	['b', 'breakfast'],
	['l', 'lunch'],
	['s', 'snack'],
	['d', 'dinner']
] as const;

/** The words a fact may use. The edge function holds a copy of these and a test holds the two together. */
export const FACT_MEALS: readonly string[] = MEAL_SLOTS.map(([, name]) => name);
export const FACT_FEELINGS: readonly string[] = ['okay', 'great'];

/** A night counts as good news from here. Under it, it is simply not mentioned. */
export const GOOD_SLEEP_HOURS = 7;

export interface TodayRead {
	sleep_hours: number | null;
	meals: { b: boolean | null; l: boolean | null; s: boolean | null; d: boolean | null } | null;
	quick: QuickBand | null;
}

export function homeFacts(today: TodayRead | null | undefined): HomeFacts {
	const facts: HomeFacts = {};
	if (!today) return facts;

	const hours = today.sleep_hours;
	if (typeof hours === 'number' && Number.isFinite(hours) && hours >= GOOD_SLEEP_HOURS) {
		// half hours are as precise as anyone says it out loud, and 24 is the most a night can be
		facts.slept_hours = Math.min(24, Math.round(hours * 2) / 2);
	}

	if (today.meals) {
		const meals = today.meals;
		const ate = MEAL_SLOTS.filter(([slot]) => meals[slot] === true).map(([, name]) => name);
		if (ate.length > 0) facts.ate = ate;
	}

	if (today.quick === 'okay' || today.quick === 'great') facts.feeling = today.quick;
	return facts;
}

/**
 * Links that carry a finished message into the app the student actually sends it from. Neither one
 * names a recipient: choosing who it goes to is the point of opening the other app, and it keeps this
 * one from ever holding a number.
 */
export function whatsappUrl(text: string): string {
	return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** `?&` rather than `?` because iOS and Android disagree about which one starts the body, and this is read by both. */
export function smsUrl(text: string): string {
	return `sms:?&body=${encodeURIComponent(text)}`;
}

/** What is remembered between visits: who it is for, and the language. Nothing else, ever. */
export interface HomePrefs {
	relation: Relation;
	language: Language;
}

export const DEFAULT_HOME_PREFS: HomePrefs = { relation: 'mum', language: 'english' };

const PREFS_KEY = 'momexe:home-text';

function defaultStore(): KV | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		// reading the property itself throws in some locked-down browsers
		return null;
	}
}

/** Anything unreadable, missing or from some other version is the default, one field at a time. */
export function loadHomePrefs(store: KV | null = defaultStore()): HomePrefs {
	if (!store) return DEFAULT_HOME_PREFS;
	try {
		const raw = store.getItem(PREFS_KEY);
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown> | null) : null;
		return {
			relation: isRelation(parsed?.['relation']) ? parsed['relation'] : DEFAULT_HOME_PREFS.relation,
			language: isLanguage(parsed?.['language']) ? parsed['language'] : DEFAULT_HOME_PREFS.language
		};
	} catch {
		return DEFAULT_HOME_PREFS;
	}
}

export function saveHomePrefs(prefs: HomePrefs, store: KV | null = defaultStore()): void {
	if (!store) return;
	try {
		// written field by field, so nothing that was ever handed in beyond these two can be stored
		store.setItem(
			PREFS_KEY,
			JSON.stringify({
				relation: isRelation(prefs.relation) ? prefs.relation : DEFAULT_HOME_PREFS.relation,
				language: isLanguage(prefs.language) ? prefs.language : DEFAULT_HOME_PREFS.language
			})
		);
	} catch {
		/* full or blocked: the choice lasts until the page is closed, which is the best that can be done */
	}
}
