/**
 * The model's half of "text home": ask for a better message than the ready-made one, and take it
 * only if it is something a person could actually send.
 *
 * This is an upgrade and never a dependency. The dialog shows a ready-made message the instant it
 * opens (`engine/home-text.ts`), and this either replaces it with the model's or hands back the
 * ready-made one with the reason it did. It does not throw: no signal, no account, a spent quota, a
 * slow model and a reply that is not a text are all the same outcome from the caller's side, which is
 * "here is a message you can send".
 *
 * What it will not pass on is as important as what it asks for, because this text goes to someone's
 * mother. A reply that is a JSON envelope (which is what the edge function's canned lines look like,
 * and nothing here may ever send one to a parent), a list of options, a preface, a code block, a
 * message with a placeholder still in it, or anything that talks about being an assistant is refused
 * and replaced with a ready-made one. The same checks run on the ready-made messages in the tests, so
 * what the model is held to is exactly what is already known to be fine.
 */
import { chat, LLMError, type ChatMessage } from './client';
import { getLLMConfig, type LLMConfig } from './config';
import { triageNote, validateDraftText } from './guard';
import { buildDraftMessages } from './prompt';
import {
	MAX_DRAFT_CHARS,
	MIN_DRAFT_CHARS,
	templateDraft,
	type HomeFacts,
	type Language,
	type Relation
} from '../engine/home-text';

/**
 * Warmer than the 0.5 the plans use, and the reason is the opposite of theirs: a plan has to survive
 * a JSON schema and a text does not, and "another one" should be a different message, not the same
 * one twice.
 */
export const DRAFT_TEMPERATURE = 0.8;

/**
 * Room for the model to think and then write about seventy tokens. The edge function caps this at 600
 * for anyone who is not the app, and a test holds the two together. Too small a budget is the real
 * risk with a reasoning model: it spends it all on thinking and answers with nothing.
 */
export const DRAFT_MAX_TOKENS = 512;

/** Shorter than a plan's, because a ready-made message is already on the screen while this runs. */
export const DRAFT_TIMEOUT_MS = 25_000;

export type DraftOutcome =
	| { ok: true; text: string }
	| { ok: false; reason: string };

/** The lines the model puts around a message when it forgets it is only supposed to write the message. */
const PREFACE = /^(?:(?:sure|certainly|absolutely|of course)\b[\s,!.:-]|here(?:'|’)?s\b|here is\b|(?:message|draft|text|reply|option\s*\d+|version\s*\d+)\s*\d*\s*:)/i;

/**
 * Words that mean the text is talking about the thing that wrote it. A message to someone's mother
 * has no business mentioning an AI, an assistant or this app, unless the student said so first.
 */
const SELF_REFERENCE = /\bmom\.exe\b|\b(?:ai|chatbot|assistant|language model)\b/i;

const QUOTE_PAIRS: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '«': '»' };

/** Takes off one pair of quotation marks wrapped round the whole message, which models add out of habit. */
function unquote(text: string): string {
	const close = QUOTE_PAIRS[text[0] ?? ''];
	if (!close || text.length < 2 || text[text.length - 1] !== close) return text;
	return text.slice(1, -1).trim();
}

/**
 * Tidies what the model said into what would be sent, or says why it cannot be.
 *
 * Order matters. Structure, and the leak and code checks, are judged on the text as it came, with its
 * line breaks, because a list, a pair of options or a code listing is only visible as lines. Then it is
 * flattened to one paragraph, because a text is one, and only then measured.
 *
 * `note` is the student's own line. A word they chose to say is theirs to have in the message, so the
 * one check that would refuse it, the one for a text that talks about being an assistant, stands
 * down for it. The leak patterns do not: "as an AI language model" is wrong in anyone's mouth.
 */
export function checkDraft(raw: string | null | undefined, opts: { note?: string | null } = {}): DraftOutcome {
	if (typeof raw !== 'string' || raw.trim().length === 0) return { ok: false, reason: 'empty' };

	let text = raw.replace(/\r\n?/g, '\n').trim();
	// the envelope the edge function answers a refused chat call with, or any other JSON: never a text
	if (/^[{[]/.test(text) || /"(?:advice|intent|plan|understanding|handoff|digest)"\s*:/.test(text)) {
		return { ok: false, reason: 'a JSON envelope, not a text' };
	}

	// a lead-in line that ends in a colon, with the message after it: drop the line, keep the message
	const lines = text.split('\n');
	if (lines.length > 1 && lines[0]!.trim().length <= 80 && lines[0]!.trim().endsWith(':') && PREFACE.test(lines[0]!.trim())) {
		text = lines.slice(1).join('\n').trim();
	}
	text = unquote(text);

	if (PREFACE.test(text)) return { ok: false, reason: 'a preface, not a text' };
	if (/`/.test(text)) return { ok: false, reason: 'markdown, not a text' };
	if (/^\s*(?:[-*•]\s|#{1,6}\s|\d+[.)]\s)/m.test(text)) return { ok: false, reason: 'a list, not a text' };
	if (/\boption\s*(?:\d|a\b|b\b)/i.test(text)) return { ok: false, reason: 'options, not a text' };
	// a placeholder left unfilled would go to a parent as the literal "[name]"
	if (/\[[^\]]{1,40}\]|\{[^}]{1,40}\}|<[^>]{1,40}>/.test(text)) return { ok: false, reason: 'a placeholder left in' };

	// the same check the edge function runs on the reply, on the same text, with its line breaks
	const gate = validateDraftText(text);
	if (!gate.ok) return { ok: false, reason: gate.reason ?? 'failed the reply check' };

	text = text.replace(/\s+/g, ' ').trim();
	if (text.length < MIN_DRAFT_CHARS) return { ok: false, reason: 'too short to be a text' };
	if (text.length > MAX_DRAFT_CHARS) return { ok: false, reason: 'too long to be a text' };

	if (SELF_REFERENCE.test(text) && !(opts.note && SELF_REFERENCE.test(opts.note))) {
		return { ok: false, reason: 'talks about being an assistant' };
	}

	return { ok: true, text };
}

export interface DraftArgs {
	relation: Relation;
	language: Language;
	facts: HomeFacts;
	/** the student's own line, or null. Triaged here and again at the edge, like every note */
	note: string | null;
	/** the signed-in account's token. With none the model is out of reach and the ready-made text stands */
	authToken?: string | undefined;
	/** what the ready-made fallback is chosen from, and how far into the pool it has walked */
	seed: string;
	step: number;
}

/** Why a draft is a ready-made one, in the terms the dialog needs to say so. */
export type ReadyMadeWhy = 'no-account' | 'limit' | 'slow' | 'unreachable' | 'unusable';

export type DraftResult =
	| { source: 'mom'; text: string }
	| { source: 'ready-made'; text: string; why: ReadyMadeWhy };

export interface DraftDeps {
	chat?: (config: LLMConfig, messages: ChatMessage[], opts: Parameters<typeof chat>[2]) => Promise<string>;
	config?: LLMConfig;
}

function whyItFailed(e: unknown): ReadyMadeWhy {
	if (e instanceof LLMError) {
		if (e.status === 429) return 'limit';
		if (e.status === 401 || e.status === 403) return 'no-account';
		if (/took too long/.test(e.message)) return 'slow';
	}
	return 'unreachable';
}

/**
 * A message to send, from the model when it can and from the ready-made pool when it cannot. Never
 * throws and always resolves with something that passes `checkDraft`.
 */
export async function draftHomeText(args: DraftArgs, deps: DraftDeps = {}): Promise<DraftResult> {
	const readyMade = (why: ReadyMadeWhy): DraftResult => ({
		source: 'ready-made',
		text: templateDraft(args.relation, args.language, args.seed, args.step),
		why
	});

	if (!args.authToken) return readyMade('no-account');
	// The same free check every note gets, before a request is made: a line that would be refused at
	// the edge is not worth the round trip, and it costs nothing here to know.
	if (triageNote(args.note).verdict !== 'ok') return readyMade('unusable');

	const ask = deps.chat ?? chat;
	let raw: string;
	try {
		raw = await ask(deps.config ?? getLLMConfig(), buildDraftMessages(args), {
			temperature: DRAFT_TEMPERATURE,
			maxTokens: DRAFT_MAX_TOKENS,
			timeoutMs: DRAFT_TIMEOUT_MS,
			authToken: args.authToken
		});
	} catch (e) {
		return readyMade(whyItFailed(e));
	}

	const checked = checkDraft(raw, { note: args.note });
	return checked.ok ? { source: 'mom', text: checked.text } : readyMade('unusable');
}

/**
 * The one line under a draft that says where it came from. Plain about it: a text that mom wrote and
 * one that came out of a pool are the same to the person who gets it, but not to the person sending
 * it, who should know which one they are about to edit.
 */
export function captionFor(result: DraftResult | null, writing: boolean): string {
	if (writing) return 'mom is writing a fresh one...';
	if (!result) return 'ready-made';
	if (result.source === 'mom') return 'written by mom just now. change anything you like.';
	switch (result.why) {
		case 'limit':
			return 'ready-made. mom has written plenty for now.';
		case 'slow':
			return 'ready-made. mom was taking too long.';
		case 'unreachable':
			return 'ready-made. mom could not be reached.';
		case 'unusable':
			return 'ready-made. change anything you like.';
		case 'no-account':
			return 'ready-made. change anything you like.';
	}
}
