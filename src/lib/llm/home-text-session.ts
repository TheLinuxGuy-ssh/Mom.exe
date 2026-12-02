/**
 * One opening of the text-home dialog, as a state machine with no screen attached.
 *
 * The dialog does three things at once that are each easy and are hard together: it shows a message
 * immediately, asks the model for a better one in the background, and lets the student type over any
 * of it. Left inside a component those collide in ways nobody sees until a demo: a slow answer lands
 * on top of what someone has just typed, an answer to a question that was asked two taps ago replaces
 * the one they are waiting for, a person who taps "another one" thirty times spends thirty requests.
 * So the rules live here, where they can be run with a fake model and a fake clock, and the component
 * is only a shape for what this says.
 *
 * The rules, in one place:
 *
 *   - There is always a message on screen. A ready-made one is placed the moment anything changes, and
 *     the model's version is an upgrade that arrives later or does not arrive.
 *   - The newest question wins. An answer to anything older is dropped, whenever it comes.
 *   - Typing in the box makes the message the student's. A model answer never replaces it, except
 *     for the one answer they asked for by adding a line of their own, and not even that if they typed
 *     again after asking.
 *   - Choosing who it is for, or the language, is quick and a request is not free, so the request
 *     waits until the choosing has stopped. The ready-made message changes straight away, unless the
 *     student has typed in it: their words stay, and only "another one" writes over them.
 *   - One opening may ask the model only so many times. After that "another one" carries on with the
 *     ready-made messages, which is all it needs to.
 */
import {
	DRAFTS_PER_OPENING,
	MAX_NOTE_CHARS,
	templateDraft,
	type HomeFacts,
	type HomePrefs,
	type Language,
	type Relation
} from '../engine/home-text';
import type { DraftArgs, DraftResult } from './home-text';

/** How long choosing has to stop before the model is asked. Short enough to feel instant, long enough for three taps. */
export const SETTLE_MS = 700;

/** Everything the dialog draws, as one value. A new object each time anything changes. */
export interface SessionView {
	relation: Relation;
	language: Language;
	/** the optional line the student wants worked in */
	line: string;
	/** the message on screen, which is also what is sent */
	text: string;
	/** where the message came from, or null while it is still the ready-made one nobody has replaced */
	result: DraftResult | null;
	/** a request is out, or about to be */
	writing: boolean;
	/** the student has typed in the message since it was placed there */
	edited: boolean;
}

export interface SessionDeps {
	draft: (args: DraftArgs) => Promise<DraftResult>;
	/** the signed-in account's token, or nothing when there is no account */
	token: () => Promise<string | undefined>;
	loadPrefs: () => HomePrefs;
	savePrefs: (prefs: HomePrefs) => void;
	/** what the ready-made messages are walked from: in practice today's date */
	seed: () => string;
	/** good news about today, read when a request is made rather than when the dialog opened */
	facts: () => HomeFacts;
	onChange: (view: SessionView) => void;
}

export interface DraftSession {
	view(): SessionView;
	begin(): void;
	end(): void;
	pickRelation(next: Relation): void;
	pickLanguage(next: Language): void;
	another(): void;
	setLine(line: string): void;
	/** write the student's line in, replacing the message with the model's version of it */
	useLine(): void;
	/** the student typed in the message box */
	typed(text: string): void;
}

export function createDraftSession(deps: SessionDeps): DraftSession {
	let relation: Relation = 'mum';
	let language: Language = 'english';
	let line = '';
	let text = '';
	let result: DraftResult | null = null;
	let writing = false;
	let edited = false;

	let step = 0;
	let asked = 0;
	/** every keystroke in the message box, so a request can tell whether it was typed in after it was sent */
	let edits = 0;
	/** every question takes a number, and only the newest may write to the screen */
	let latest = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const view = (): SessionView => ({ relation, language, line, text, result, writing, edited });
	const emit = (): void => deps.onChange(view());

	function showReadyMade(): void {
		text = templateDraft(relation, language, deps.seed(), step);
		result = null;
		edited = false;
	}

	async function token(): Promise<string | undefined> {
		try {
			return await deps.token();
		} catch {
			return undefined;
		}
	}

	/**
	 * Ask the model for a better message. `force` is for the one case where the student asked for
	 * exactly this by adding a line of their own: the answer then replaces what was there, unless they
	 * have typed again since asking.
	 */
	async function write(force: boolean): Promise<void> {
		const mine = ++latest;
		if (asked >= DRAFTS_PER_OPENING) {
			writing = false;
			result = { source: 'ready-made', text, why: 'limit' };
			emit();
			return;
		}
		asked += 1;
		writing = true;
		emit();

		const editsThen = edits;
		let drafted: DraftResult;
		try {
			drafted = await deps.draft({
				relation,
				language,
				facts: deps.facts(),
				note: line,
				authToken: await token(),
				seed: deps.seed(),
				step
			});
		} catch {
			// `draftHomeText` does not throw, but this is the line between a screen that says "writing" and one
			// that says it forever, so it does not rely on that
			drafted = { source: 'ready-made', text, why: 'unreachable' };
		}
		if (mine !== latest) return;

		writing = false;
		result = drafted;
		const replace = force && drafted.source === 'mom' ? edits === editsThen : !edited;
		if (replace) {
			text = drafted.text;
			edited = false;
		}
		emit();
	}

	/** choosing is quick and a request is not free: wait until the choosing has stopped */
	function writeSoon(): void {
		clearTimeout(timer);
		latest += 1;
		writing = true;
		timer = setTimeout(() => {
			timer = undefined;
			void write(false);
		}, SETTLE_MS);
	}

	/**
	 * Who it is for, or the language, has just changed. The ready-made message follows at once and the model
	 * is asked once the choosing settles. Words the student has typed are not touched: a tap on the wrong chip
	 * must not cost them their sentence, and who it is for changes nothing about where their words get sent.
	 * Only "another one", which they ask for by name, writes over their message. An emptied box has nothing to lose.
	 */
	function chose(): void {
		deps.savePrefs({ relation, language });
		step = 0;
		if (edited && text.trim() !== '') {
			// nothing is worth asking for, and an answer to the last question must not land on their words either
			clearTimeout(timer);
			timer = undefined;
			latest += 1;
			writing = false;
		} else {
			showReadyMade();
			writeSoon();
		}
		emit();
	}

	return {
		view,

		begin() {
			const saved = deps.loadPrefs();
			relation = saved.relation;
			language = saved.language;
			line = '';
			step = 0;
			asked = 0;
			clearTimeout(timer);
			timer = undefined;
			showReadyMade();
			// a new opening is a new question, so this also retires anything still in flight from the last
			void write(false);
		},

		end() {
			latest += 1;
			clearTimeout(timer);
			timer = undefined;
			writing = false;
			emit();
		},

		pickRelation(next) {
			if (next === relation) return;
			relation = next;
			chose();
		},

		pickLanguage(next) {
			if (next === language) return;
			language = next;
			chose();
		},

		another() {
			clearTimeout(timer);
			timer = undefined;
			step += 1;
			showReadyMade();
			void write(false);
		},

		setLine(next) {
			line = next.slice(0, MAX_NOTE_CHARS);
			emit();
		},

		useLine() {
			clearTimeout(timer);
			timer = undefined;
			void write(true);
		},

		typed(next) {
			text = next;
			edits += 1;
			edited = true;
			emit();
		}
	};
}
