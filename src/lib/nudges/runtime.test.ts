import { describe, expect, it, vi } from 'vitest';
import {
	DATA_TTL_MS,
	createNudgeRuntime,
	loadNudgeData,
	storageLedger,
	type Delivery,
	type Ledger,
	type NudgeDeps,
	type NudgeSource
} from './runtime';
import type { KV } from '../prefs';
import type { Checkin, Followup, Plan, Profile } from '../storage/types';
import type { Nudge, NudgePrefs } from '../engine/nudges';

const USER = 'u1';
const DATE = '2026-03-10';
const at = (hhmm: string, date = DATE) => new Date(`${date}T${hhmm}:00Z`);

const profile: Profile = {
	id: USER,
	display_name: 'test',
	situation: 'student_hostel',
	birth_year: 2004,
	height_cm: null,
	weight_kg: null,
	class_start: '09:00',
	target_bed: '23:30',
	target_wake: '07:00',
	chronotype: 'neutral',
	roommates: 'own_room',
	mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' },
	diet_pref: 'veg',
	allergies: [],
	caffeine: 'low',
	timezone: 'UTC',
	created_at: ''
};

function plan(blocks: { start: string; end: string; action: string }[], date = DATE): Plan {
	return {
		id: 'p1',
		user_id: USER,
		local_date: date,
		as_of: '',
		context_snapshot: null,
		output: { summary: '', blocks: blocks.map((b) => ({ ...b, detail: '', why: '' })), flags: [] },
		basis: 'full',
		model_id: 'x',
		fallback_reason: null,
		supersedes_plan_id: null,
		created_at: ''
	};
}

function checkin(meals: Checkin['meals'], date = DATE): Checkin {
	return {
		id: 'c1',
		user_id: USER,
		local_date: date,
		quick: null,
		sleep_hours: null,
		slept_at: null,
		woke_at: null,
		meals,
		mood: null,
		notes: null,
		source: 'note',
		created_at: ''
	};
}

interface World {
	profile: Profile | null;
	plan: Plan | null;
	followups: Pick<Followup, 'block_ref' | 'followed'>[];
	checkins: Checkin[];
}

function fakeSource(world: World) {
	const calls = { profile: 0, plan: 0, followups: 0, checkins: 0 };
	const source: NudgeSource = {
		getProfile: async () => (calls.profile++, world.profile),
		getActivePlan: async () => (calls.plan++, world.plan),
		listFollowups: async () => (calls.followups++, world.followups as Followup[]),
		listCheckins: async () => (calls.checkins++, world.checkins)
	};
	return { source, calls, reads: () => calls.profile + calls.plan + calls.followups + calls.checkins };
}

function memoryLedger(): Ledger & { ids: Set<string> } {
	const ids = new Set<string>();
	return {
		ids,
		read: (_u, d) => [...ids].filter((id) => id.startsWith(d)),
		add: (_u, _d, id) => void ids.add(id),
		remove: (_u, _d, id) => void ids.delete(id)
	};
}

const ON: NudgePrefs = { meals: true, bedtime: true };

/**
 * `world` and `now` are this helper's own options (what the fake database holds, and what time it
 * is); everything else overrides a dependency of the runtime by name.
 */
function setup(over: Partial<Omit<NudgeDeps, 'now'>> & { world?: Partial<World>; now?: Date } = {}) {
	const { world: worldOver, now: startAt, ...depOver } = over;
	const world: World = { profile, plan: null, followups: [], checkins: [], ...worldOver };
	const { source, calls, reads } = fakeSource(world);
	const ledger = (depOver.ledger as ReturnType<typeof memoryLedger>) ?? memoryLedger();
	const delivered: { nudge: Nudge; how: Delivery }[] = [];
	let clock = startAt ?? at('09:10');
	const deps: NudgeDeps = {
		source: () => source,
		userId: () => USER,
		prefs: () => ON,
		ledger,
		now: () => clock,
		visible: () => true,
		canNotify: () => true,
		deliver: async (nudge, how) => (delivered.push({ nudge, how }), true),
		...depOver
	};
	const runtime = createNudgeRuntime(deps);
	return { runtime, world, calls, reads, ledger, delivered, setNow: (d: Date) => (clock = d) };
}

describe('saying it', () => {
	it('toasts what is due when the app is in front of them, and remembers it said so', async () => {
		const t = setup();
		const said = await t.runtime.tick();
		expect(said?.id).toBe(`${DATE}:meal:b`);
		expect(t.delivered).toHaveLength(1);
		expect(t.delivered[0]!.how).toBe('toast');
		expect(t.ledger.ids.has(`${DATE}:meal:b`)).toBe(true);
	});

	it('never says the same thing twice', async () => {
		const t = setup();
		await t.runtime.tick();
		t.setNow(at('09:12'));
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(1);
	});

	it('uses a system notification when the app is in the background and that is allowed', async () => {
		const t = setup({ visible: () => false, canNotify: () => true });
		await t.runtime.tick();
		expect(t.delivered[0]!.how).toBe('system');
	});

	it('uses a notification, not a toast, for a page that is visible but not what they are working in', async () => {
		const t = setup({ visible: () => true, focused: () => false, canNotify: () => true });
		await t.runtime.tick();
		expect(t.delivered[0]!.how).toBe('system');
	});

	it('still toasts a visible page without the focus when a notification is not possible', async () => {
		const t = setup({ visible: () => true, focused: () => false, canNotify: () => false });
		expect((await t.runtime.tick())?.id).toBe(`${DATE}:meal:b`);
		expect(t.delivered[0]!.how).toBe('toast');
	});

	it('toasts a page they are looking at even when notifications are allowed', async () => {
		const t = setup({ visible: () => true, focused: () => true, canNotify: () => true });
		await t.runtime.tick();
		expect(t.delivered[0]!.how).toBe('toast');
	});

	it('takes focus to be true when nothing reports it', async () => {
		const t = setup({ visible: () => true, canNotify: () => true });
		await t.runtime.tick();
		expect(t.delivered[0]!.how).toBe('toast');
	});

	it('does not notify about a page that is not visible and not focused when that is not allowed', async () => {
		const t = setup({ visible: () => false, focused: () => false, canNotify: () => false });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(0);
	});

	it('says nothing, and does not mark it said, when there is nothing to say it with', async () => {
		let visible = false;
		const t = setup({ visible: () => visible, canNotify: () => false });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(0);
		expect(t.ledger.ids.size).toBe(0);
		// they come back to the app while the window is still open: now it is said
		visible = true;
		t.setNow(at('09:20'));
		expect((await t.runtime.tick())?.id).toBe(`${DATE}:meal:b`);
	});

	it('takes it back, and tries again, when saying it failed', async () => {
		let works = false;
		const attempts: string[] = [];
		const t = setup({
			deliver: async (n) => {
				attempts.push(n.id);
				return works;
			}
		});
		expect(await t.runtime.tick()).toBeNull();
		expect(t.ledger.ids.size).toBe(0);
		works = true;
		t.setNow(at('09:12'));
		expect((await t.runtime.tick())?.id).toBe(`${DATE}:meal:b`);
		expect(attempts).toEqual([`${DATE}:meal:b`, `${DATE}:meal:b`]);
	});

	it('takes it back when saying it throws', async () => {
		const t = setup({
			deliver: async () => {
				throw new Error('no permission');
			}
		});
		expect(await t.runtime.tick()).toBeNull();
		expect(t.ledger.ids.size).toBe(0);
	});

	it('says one thing a tick, so two at once do not hide each other', async () => {
		// dinner shuts at 22:30 so is due from 22:00, and wind-down starts at 22:00: both due at 22:10
		const evening = { ...profile, mess: { ...profile.mess, dinner: '21:50-22:30' }, target_bed: '22:45' };
		const t = setup({ now: at('22:10'), world: { profile: evening, plan: plan([{ start: '22:00', end: '22:30', action: 'wind_down' }]) } });
		const first = await t.runtime.tick();
		const second = await t.runtime.tick();
		const third = await t.runtime.tick();
		expect([first?.kind, second?.kind].sort()).toEqual(['meal', 'wind_down']);
		expect(third).toBeNull();
		expect(t.delivered).toHaveLength(2);
	});

	it('leaves it to the other tab when that one said it first', async () => {
		const t = setup();
		// the other tab writes to the shared ledger between this tab reading it and saying anything
		const read = t.ledger.read.bind(t.ledger);
		let calls = 0;
		t.ledger.read = (u, d) => {
			calls++;
			if (calls === 2) t.ledger.ids.add(`${DATE}:meal:b`);
			return read(u, d);
		};
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(0);
	});
});

describe('not saying it', () => {
	it('reads nothing at all while nudges are off', async () => {
		const t = setup({ prefs: () => ({ meals: false, bedtime: false }) });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.reads()).toBe(0);
	});

	it('reads nothing with nobody signed in', async () => {
		const t = setup({ userId: () => null });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.reads()).toBe(0);
	});

	it('stands down, reading nothing, while the server is saying her nudges', async () => {
		const t = setup({ standDown: () => true });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.reads()).toBe(0);
		expect(t.delivered).toHaveLength(0);
		// and does not mark anything as said, so nothing is lost if it takes over again
		expect(t.ledger.ids.size).toBe(0);
	});

	it('takes over again as soon as it is not standing down', async () => {
		let down = true;
		const t = setup({ standDown: () => down });
		expect(await t.runtime.tick()).toBeNull();
		down = false;
		const said = await t.runtime.tick();
		expect(said?.id).toBe(`${DATE}:meal:b`);
		expect(t.delivered).toHaveLength(1);
	});

	it('asks again on every look, not once for good', async () => {
		const answers = [false, true, false];
		const standDown = vi.fn(() => answers.shift() ?? false);
		const t = setup({ standDown });
		await t.runtime.tick(); // says the breakfast one
		await t.runtime.tick(); // stood down
		expect(standDown).toHaveBeenCalledTimes(2);
		expect(t.delivered).toHaveLength(1);
	});

	it('does not ask whether to stand down when nobody is signed in', async () => {
		const standDown = vi.fn(() => true);
		const t = setup({ userId: () => null, standDown });
		await t.runtime.tick();
		expect(standDown).not.toHaveBeenCalled();
	});

	it('speaks as usual when nothing says to stand down', async () => {
		const t = setup({ standDown: () => false });
		expect((await t.runtime.tick())?.id).toBe(`${DATE}:meal:b`);
	});

	it('does nothing for an account with no profile yet', async () => {
		const t = setup({ world: { profile: null } });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(0);
	});

	it('does nothing when nothing is due', async () => {
		const t = setup({ now: at('11:00') });
		expect(await t.runtime.tick()).toBeNull();
		expect(t.delivered).toHaveLength(0);
	});

	it('does nothing when a read throws', async () => {
		const t = setup({
			source: () => ({
				getProfile: async () => {
					throw new Error('offline');
				},
				getActivePlan: async () => null,
				listFollowups: async () => [],
				listCheckins: async () => []
			})
		});
		await expect(t.runtime.tick()).resolves.toBeNull();
		expect(t.delivered).toHaveLength(0);
	});

	it('does not run two looks at once', async () => {
		// the first look is still reading when the next tick fires. Without a guard both would find the
		// same nudge due and say it twice
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const gated: NudgeSource = {
			getProfile: async () => {
				await gate;
				return profile;
			},
			getActivePlan: async () => null,
			listFollowups: async () => [],
			listCheckins: async () => []
		};
		let profileReads = 0;
		const counted: NudgeSource = {
			...gated,
			getProfile: async (u) => {
				profileReads++;
				return gated.getProfile(u);
			}
		};
		const t = setup({ source: () => counted });
		const first = t.runtime.tick();
		const second = t.runtime.tick();
		release();
		const results = await Promise.all([first, second]);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(t.delivered).toHaveLength(1);
		// the ledger alone would stop it being said twice, but the second look should not have read
		// the whole of today again to find that out
		expect(profileReads).toBe(1);
	});
});

describe('what it reads, and when it reads it again', () => {
	it('reads once and reuses it until it goes stale', async () => {
		const t = setup({ now: at('11:00') });
		await t.runtime.tick();
		const afterFirst = t.reads();
		expect(afterFirst).toBeGreaterThan(0);
		t.setNow(at('11:02'));
		await t.runtime.tick();
		expect(t.reads()).toBe(afterFirst);
		// past the TTL it reads again
		t.setNow(new Date(at('11:00').getTime() + DATA_TTL_MS + 1000));
		await t.runtime.tick();
		expect(t.reads()).toBeGreaterThan(afterFirst);
	});

	it('reads again at once when told something changed, so a meal just logged is not asked about', async () => {
		let attempts = 0;
		// delivery fails, so the nudge stays due and every tick goes on to try it
		const t = setup({
			now: at('09:10'),
			deliver: async () => {
				attempts++;
				return false;
			}
		});
		await t.runtime.tick();
		const before = t.reads();
		expect(attempts).toBe(1);

		// the student logs breakfast. The cached read does not know yet, so it still tries
		t.world.checkins = [checkin({ b: true, l: null, s: null, d: null })];
		await t.runtime.tick();
		expect(t.reads()).toBe(before);
		expect(attempts).toBe(2);

		// the dashboard says something changed: the next look reads again, sees it, and says nothing
		t.runtime.invalidate();
		await t.runtime.tick();
		expect(t.reads()).toBeGreaterThan(before);
		expect(attempts).toBe(2);
	});

	it('does not use yesterday\'s read for a new day', async () => {
		const t = setup({ now: at('23:58', '2026-03-10'), world: { checkins: [checkin({ b: true, l: true, s: null, d: true }, '2026-03-10')] } });
		await t.runtime.tick();
		const before = t.reads();
		// four minutes later, well inside the TTL, but it is the next day: yesterday's meals and
		// yesterday's marks say nothing about today
		t.setNow(at('00:02', '2026-03-11'));
		expect(at('00:02', '2026-03-11').getTime() - at('23:58', '2026-03-10').getTime()).toBeLessThan(DATA_TTL_MS);
		await t.runtime.tick();
		expect(t.reads()).toBeGreaterThan(before);
	});
});

describe('loadNudgeData', () => {
	it('reads the plan, the marks and the meals the way the dashboard does', async () => {
		const { source } = fakeSource({
			profile,
			plan: plan([
				{ start: '08:00', end: '08:30', action: 'eat_meal' },
				{ start: '22:45', end: '23:15', action: 'wind_down' }
			]),
			followups: [
				{ block_ref: '08:00-08:30', followed: 'yes' },
				{ block_ref: '22:45-23:15', followed: 'na' }
			],
			checkins: [checkin({ b: true, l: null, s: null, d: null })]
		});
		const data = await loadNudgeData(source, USER, at('09:10'));
		expect(data?.date).toBe(DATE);
		expect(data?.blocks).toEqual([
			{ start: '08:00', end: '08:30', action: 'eat_meal' },
			{ start: '22:45', end: '23:15', action: 'wind_down' }
		]);
		// "n/a" is not a mark
		expect(data?.marked).toEqual(['08:00-08:30']);
		expect(data?.meals).toEqual({ b: true, l: null, s: null, d: null });
	});

	it('uses only today\'s check-in for the meals', async () => {
		const { source } = fakeSource({
			profile,
			plan: null,
			followups: [],
			checkins: [checkin({ b: true, l: true, s: null, d: true }, '2026-03-09')]
		});
		const data = await loadNudgeData(source, USER, at('09:10'));
		expect(data?.meals).toBeNull();
	});

	it('still returns the profile when the plan will not load, so a meal nudge is not lost with it', async () => {
		const { source } = fakeSource({ profile, plan: null, followups: [], checkins: [] });
		source.getActivePlan = async () => {
			throw new Error('down');
		};
		const data = await loadNudgeData(source, USER, at('09:10'));
		expect(data?.profile).toBe(profile);
		expect(data?.blocks).toEqual([]);
	});

	it('is null with no profile', async () => {
		const { source } = fakeSource({ profile: null, plan: null, followups: [], checkins: [] });
		expect(await loadNudgeData(source, USER, at('09:10'))).toBeNull();
	});
});

describe('respecting what the student has done', () => {
	it('is silent about a breakfast they logged', async () => {
		const t = setup({ world: { checkins: [checkin({ b: true, l: null, s: null, d: null })] } });
		expect(await t.runtime.tick()).toBeNull();
	});

	it('is silent about a meal block they marked', async () => {
		const t = setup({
			world: {
				plan: plan([{ start: '08:00', end: '08:30', action: 'eat_meal' }]),
				followups: [{ block_ref: '08:00-08:30', followed: 'no' }]
			}
		});
		expect(await t.runtime.tick()).toBeNull();
	});

	it('is silent in the sleep block of today\'s plan', async () => {
		const t = setup({ world: { plan: plan([{ start: '08:00', end: '16:00', action: 'sleep' }]) } });
		expect(await t.runtime.tick()).toBeNull();
	});
});

describe('the ledger in storage', () => {
	function memory(): KV & { data: Record<string, string> } {
		const data: Record<string, string> = {};
		return {
			data,
			getItem: (k) => (k in data ? data[k]! : null),
			setItem: (k, v) => void (data[k] = v)
		};
	}

	it('remembers what was said, per user and per day', () => {
		const store = memory();
		const l = storageLedger(store);
		l.add(USER, DATE, 'a');
		l.add(USER, DATE, 'b');
		l.add(USER, DATE, 'a');
		expect(l.read(USER, DATE)).toEqual(['a', 'b']);
		expect(l.read('someone-else', DATE)).toEqual([]);
	});

	it('starts clean on a new day, and keeps only that day', () => {
		const store = memory();
		const l = storageLedger(store);
		l.add(USER, DATE, 'old');
		expect(l.read(USER, '2026-03-11')).toEqual([]);
		l.add(USER, '2026-03-11', 'new');
		expect(JSON.parse(store.data[`momexe:nudges:sent:${USER}`]!)).toEqual({ date: '2026-03-11', ids: ['new'] });
	});

	it('can take one back', () => {
		const l = storageLedger(memory());
		l.add(USER, DATE, 'a');
		l.add(USER, DATE, 'b');
		l.remove(USER, DATE, 'a');
		expect(l.read(USER, DATE)).toEqual(['b']);
	});

	it('survives garbage and missing storage', () => {
		const store = memory();
		store.data[`momexe:nudges:sent:${USER}`] = '{nope';
		expect(storageLedger(store).read(USER, DATE)).toEqual([]);
		store.data[`momexe:nudges:sent:${USER}`] = JSON.stringify({ date: DATE, ids: [1, 'ok', null] });
		expect(storageLedger(store).read(USER, DATE)).toEqual(['ok']);
		const none = storageLedger(null);
		expect(() => none.add(USER, DATE, 'a')).not.toThrow();
		expect(none.read(USER, DATE)).toEqual([]);
	});

	it('does not throw when storage does', () => {
		const angry: KV = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('full');
			}
		};
		const l = storageLedger(angry);
		expect(() => l.add(USER, DATE, 'a')).not.toThrow();
		expect(l.read(USER, DATE)).toEqual([]);
	});
});

vi.setConfig({ testTimeout: 10_000 });
