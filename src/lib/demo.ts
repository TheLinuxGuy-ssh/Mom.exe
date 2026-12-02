import type { Storage } from './storage/types';
import { getStorage } from './storage';
import { clearSession, isHosted, setSession, type Session } from './auth/session';
import { signInAnon, signOut } from './auth/supabase';
import { PERSONAS, seedPersona } from '../../dev-fixtures/personas';

/**
 * The one-tap demo.
 *
 * A stranger opening the live link used to hit an email wall before seeing anything. This lets them
 * be somebody else for a minute instead: pick a persona, get a throwaway account holding a made-up
 * week of that person's life, and land on a populated dashboard talking to the real model.
 *
 * Hosted, the account is an anonymous Supabase user, which the edge function recognises and holds
 * to smaller caps. Without Supabase configured (local development, or a self-hosted copy) it is a
 * fixed local id, so the whole flow works offline too.
 */

export interface DemoPersona {
	/** a key of `PERSONAS` in dev-fixtures, which is what actually seeds the account */
	key: string;
	title: string;
	/** what is in the made-up history, in her tone */
	blurb: string;
	/** a first thing to type, so a demo does not start with an empty box */
	tryNote: string;
}

/**
 * The cards on `/demo`, in the order shown. The night owl is first because it is the clearest
 * picture of what she does: a drifting bedtime and a day planned around it without a lecture.
 */
export const DEMO_PERSONAS: DemoPersona[] = [
	{
		key: 'night-owl',
		title: 'the night owl',
		blurb: 'ten days of bedtimes sliding later, skipped breakfasts, roommates gaming till 2.',
		tryNote: 'slept at 3, class at 9, no breakfast again'
	},
	{
		key: 'exam-crunch',
		title: 'exam week',
		blurb: 'five rough nights, a deadline tomorrow, dinner missed more often than not.',
		tryNote: 'DSA exam tomorrow and i have not started'
	},
	{
		key: 'nine-to-five',
		title: 'nine to five',
		blurb: 'an office job, a late coffee habit, lunch eaten over a client call.',
		tryNote: 'back to back meetings, skipped lunch'
	},
	{
		key: 'ghost',
		title: 'the ghost',
		blurb: 'one check-in, twelve days ago, then nothing. watch her not scold.',
		tryNote: 'ok i am back. what now'
	},
	{
		key: 'steadier',
		title: 'getting steadier',
		blurb: 'ten days of sleep creeping up and bedtime creeping earlier. open settings, ask for this week\'s note, and see what she notices.',
		tryNote: 'slept well, had all three meals'
	}
];

/** The id every local-mode demo uses, so a second demo replaces the first instead of piling up. */
export const LOCAL_DEMO_ID = 'local-demo';

export interface DemoDeps {
	hosted: () => boolean;
	signInAnon: () => Promise<string>;
	signOut: () => Promise<void>;
	setSession: (s: Session) => void;
	clearSession: () => void;
	storage: () => Storage;
	seed: (storage: Storage, userId: string, key: string) => Promise<void>;
}

const liveDeps: DemoDeps = {
	hosted: isHosted,
	signInAnon,
	signOut,
	setSession,
	clearSession,
	storage: getStorage,
	seed: seedPersona
};

/** Whether `key` is a persona the demo page offers. */
export function isDemoPersona(key: string): boolean {
	return DEMO_PERSONAS.some((p) => p.key === key) && PERSONAS.some((p) => p.key === key);
}

/**
 * Signs in as a throwaway account and fills it with the persona's made-up history, then returns the
 * session. On any failure after the account exists the session is dropped again, so a visitor is
 * never left holding a half-seeded demo that the dashboard would bounce to onboarding.
 *
 * The persona is checked before anything else, so an unknown key cannot mint an anonymous account.
 */
export async function startDemo(personaKey: string, deps: DemoDeps = liveDeps): Promise<Session> {
	if (!isDemoPersona(personaKey)) throw new Error(`unknown demo persona: ${personaKey}`);

	const session: Session = deps.hosted()
		? { userId: await deps.signInAnon(), email: null, mode: 'supabase', demo: true }
		: { userId: LOCAL_DEMO_ID, email: null, mode: 'local', demo: true };

	// The session is written before the storage is asked for: `getStorage` reads it to decide
	// whether to talk to Supabase or to this device.
	deps.setSession(session);
	try {
		const storage = deps.storage();
		// A fresh hosted account is empty. The fixed local id is not: a second persona would otherwise
		// inherit whatever days the first one left on the device.
		if (session.mode === 'local') await storage.deleteAll(session.userId);
		await deps.seed(storage, session.userId, personaKey);
	} catch (err) {
		deps.clearSession();
		if (session.mode === 'supabase') await deps.signOut().catch(() => undefined);
		throw err;
	}
	return session;
}
