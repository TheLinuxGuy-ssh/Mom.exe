import { describe, expect, it, vi } from 'vitest';
import { DEMO_PERSONAS, LOCAL_DEMO_ID, isDemoPersona, startDemo, type DemoDeps } from './demo';
import { PERSONAS, seedPersona } from '../../dev-fixtures/personas';
import { LocalStorage } from './storage/local';
import type { Session } from './auth/session';
import type { Storage } from './storage/types';

/** Deps that record what happened. Every call is a spy so a test can say what must not happen. */
function fakeDeps(over: Partial<DemoDeps> = {}): DemoDeps & { order: string[]; saved: Session[] } {
	const order: string[] = [];
	const saved: Session[] = [];
	const storage = { deleteAll: vi.fn(async () => void order.push('deleteAll')) } as unknown as Storage;
	const deps: DemoDeps = {
		hosted: () => true,
		signInAnon: vi.fn(async () => {
			order.push('signInAnon');
			return 'anon-user-1';
		}),
		signOut: vi.fn(async () => void order.push('signOut')),
		setSession: vi.fn((s: Session) => {
			order.push('setSession');
			saved.push(s);
		}),
		clearSession: vi.fn(() => void order.push('clearSession')),
		storage: vi.fn(() => {
			order.push('storage');
			return storage;
		}),
		seed: vi.fn(async () => void order.push('seed')),
		...over
	};
	return Object.assign(deps, { order, saved });
}

describe('the demo persona list', () => {
	it('only offers personas the fixtures can really seed', () => {
		for (const p of DEMO_PERSONAS) expect(PERSONAS.map((x) => x.key)).toContain(p.key);
	});

	it('has no repeats and no empty copy', () => {
		expect(new Set(DEMO_PERSONAS.map((p) => p.key)).size).toBe(DEMO_PERSONAS.length);
		for (const p of DEMO_PERSONAS) {
			expect(p.title.length).toBeGreaterThan(0);
			expect(p.blurb.length).toBeGreaterThan(0);
			expect(p.tryNote.length).toBeGreaterThan(0);
		}
	});

	it('leads with the night owl', () => {
		expect(DEMO_PERSONAS[0]!.key).toBe('night-owl');
	});

	it('suggests only notes the app would not turn away at the door', async () => {
		// a demo that opens by suggesting a note the triage refuses would be a poor first impression
		const { triageNote } = await import('./llm/guard');
		for (const p of DEMO_PERSONAS) expect(triageNote(p.tryNote).verdict).toBe('ok');
	});

	it('knows which keys are offered', () => {
		expect(isDemoPersona('night-owl')).toBe(true);
		expect(isDemoPersona('nope')).toBe(false);
		expect(isDemoPersona('')).toBe(false);
	});
});

describe('startDemo, hosted', () => {
	it('signs in anonymously, files the session as a demo, then seeds that user', async () => {
		const deps = fakeDeps();
		const session = await startDemo('night-owl', deps);

		expect(session).toEqual({ userId: 'anon-user-1', email: null, mode: 'supabase', demo: true });
		expect(deps.saved).toEqual([session]);
		expect(deps.seed).toHaveBeenCalledWith(expect.anything(), 'anon-user-1', 'night-owl');
		// the session must exist before storage is asked for: getStorage reads it to pick Supabase
		expect(deps.order).toEqual(['signInAnon', 'setSession', 'storage', 'seed']);
	});

	it('does not wipe a fresh anonymous account before seeding it', async () => {
		const deps = fakeDeps();
		await startDemo('night-owl', deps);
		expect(deps.order).not.toContain('deleteAll');
	});

	it('mints no account for a persona it does not offer', async () => {
		const deps = fakeDeps();
		await expect(startDemo('not-a-persona', deps)).rejects.toThrow(/unknown demo persona/);
		expect(deps.signInAnon).not.toHaveBeenCalled();
		expect(deps.setSession).not.toHaveBeenCalled();
	});

	it('leaves no session behind when the sign-in itself fails', async () => {
		const deps = fakeDeps({ signInAnon: vi.fn(async () => Promise.reject(new Error('anonymous sign-ins are disabled'))) });
		await expect(startDemo('night-owl', deps)).rejects.toThrow(/anonymous sign-ins/);
		expect(deps.setSession).not.toHaveBeenCalled();
		expect(deps.seed).not.toHaveBeenCalled();
	});

	it('drops the account again when seeding fails, so nobody is left on a half-built demo', async () => {
		const deps = fakeDeps({ seed: vi.fn(async () => Promise.reject(new Error('rls denied'))) });
		await expect(startDemo('night-owl', deps)).rejects.toThrow(/rls denied/);
		expect(deps.clearSession).toHaveBeenCalledTimes(1);
		expect(deps.signOut).toHaveBeenCalledTimes(1);
	});

	it('still reports the seeding error when the clean-up sign-out fails too', async () => {
		const deps = fakeDeps({
			seed: vi.fn(async () => Promise.reject(new Error('rls denied'))),
			signOut: vi.fn(async () => Promise.reject(new Error('network down')))
		});
		await expect(startDemo('night-owl', deps)).rejects.toThrow(/rls denied/);
		expect(deps.clearSession).toHaveBeenCalledTimes(1);
	});
});

describe('startDemo, local', () => {
	const local = (over: Partial<DemoDeps> = {}) => fakeDeps({ hosted: () => false, ...over });

	it('uses one fixed local id and never touches Supabase', async () => {
		const deps = local();
		const session = await startDemo('exam-crunch', deps);
		expect(session).toEqual({ userId: LOCAL_DEMO_ID, email: null, mode: 'local', demo: true });
		expect(deps.signInAnon).not.toHaveBeenCalled();
		expect(deps.signOut).not.toHaveBeenCalled();
	});

	it("wipes the id first, so a second persona does not inherit the first one's days", async () => {
		const deps = local();
		await startDemo('exam-crunch', deps);
		expect(deps.order).toEqual(['setSession', 'storage', 'deleteAll', 'seed']);
	});

	it('clears the session when seeding fails, without a Supabase sign-out', async () => {
		const deps = local({ seed: vi.fn(async () => Promise.reject(new Error('quota exceeded'))) });
		await expect(startDemo('exam-crunch', deps)).rejects.toThrow(/quota/);
		expect(deps.clearSession).toHaveBeenCalledTimes(1);
		expect(deps.signOut).not.toHaveBeenCalled();
	});
});

describe('seeding a persona for real', () => {
	// The unit tests above stub the seeding. This one runs it, against the real local storage, so the
	// demo is checked end to end rather than only up to the boundary.
	for (const p of DEMO_PERSONAS) {
		it(`leaves "${p.key}" with a profile, check-ins and a plan for today`, async () => {
			const storage = new LocalStorage();
			const userId = `test-${p.key}`;
			await storage.deleteAll(userId);
			await seedPersona(storage, userId, p.key);

			expect(await storage.getProfile(userId)).not.toBeNull();
			const checkins = await storage.listCheckins(userId, '1970-01-01');
			expect(checkins.length).toBeGreaterThan(0);
			const tz = (await storage.getProfile(userId))!.timezone;
			const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
			expect(await storage.getActivePlan(userId, today)).not.toBeNull();
			await storage.deleteAll(userId);
		});
	}
});
