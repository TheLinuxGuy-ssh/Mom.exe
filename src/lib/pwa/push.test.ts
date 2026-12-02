import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { newReceiver, newVapid } from '../edge/support';
import type { NudgePrefs } from '../engine/nudges';
import {
	UNAVAILABLE_NOTE,
	createPush,
	describeTest,
	enableFailure,
	isVapidKey,
	parseTestResponse,
	registrationOf,
	requestServerTest,
	sameKey,
	showsSwitch,
	unavailable,
	urlBase64ToBytes,
	type Bytes,
	type Permission,
	type PushDeps,
	type PushEnv,
	type PushRegistrationLike,
	type PushSubscriptionLike,
	type Registration,
	type TestOutcome,
	type TestRequestDeps,
	type Unavailable
} from './push';

let VAPID = '';
let KEYS = { p256dh: '', auth: '' };

beforeAll(async () => {
	VAPID = (await newVapid()).publicKey;
	const receiver = await newReceiver();
	const sub = receiver.subscription();
	KEYS = { p256dh: sub.p256dh, auth: sub.auth };
});

const goodEnv = (over: Partial<PushEnv> = {}): PushEnv => ({
	account: 'hosted',
	production: true,
	secure: true,
	hasServiceWorker: true,
	hasPushManager: true,
	hasNotification: true,
	standalone: false,
	ios: false,
	vapidKey: VAPID,
	...over
});

// ---- a browser, a server and a student, all pretend ----------------------------------------------

interface FakeSub extends PushSubscriptionLike {
	gone: boolean;
}

function world(over: Partial<PushEnv> = {}) {
	const w = {
		events: [] as string[],
		warnings: [] as string[],
		env: goodEnv(over),
		permission: 'granted' as Permission,
		answer: 'granted' as Permission,
		asked: 0,
		wanted: false,
		prefs: { meals: true, bedtime: false } as NudgePrefs,
		hasRegistration: true,
		browserSub: null as FakeSub | null,
		server: new Map<string, Registration>(),
		subscribes: 0,
		fail: { register: false, unregister: false, subscribe: false, get: false, registration: false, unsubscribe: false },
		keysOnNext: null as { p256dh: string; auth: string } | null
	};

	function makeSub(key: Bytes): FakeSub {
		const n = ++w.subscribes;
		const keys = w.keysOnNext ?? KEYS;
		const endpoint = `https://fcm.googleapis.com/fcm/send/device-${n}`;
		const sub: FakeSub = {
			endpoint,
			gone: false,
			options: { applicationServerKey: key.slice().buffer },
			toJSON: () => ({ endpoint, keys }),
			async unsubscribe() {
				w.events.push(`unsubscribe`);
				if (w.fail.unsubscribe) throw new Error('push service unreachable');
				sub.gone = true;
				if (w.browserSub === sub) w.browserSub = null;
				return true;
			}
		};
		return sub;
	}

	const registration: PushRegistrationLike = {
		pushManager: {
			async getSubscription() {
				if (w.fail.get) throw new Error('no push manager');
				return w.browserSub && !w.browserSub.gone ? w.browserSub : null;
			},
			async subscribe(options) {
				w.events.push('subscribe');
				expect(options.userVisibleOnly).toBe(true);
				if (w.fail.subscribe) throw new Error('permission denied');
				const sub = makeSub(options.applicationServerKey);
				w.browserSub = sub;
				return sub;
			}
		}
	};

	const deps: PushDeps = {
		env: () => w.env,
		permission: () => w.permission,
		async requestPermission() {
			w.asked++;
			w.events.push('ask');
			w.permission = w.answer;
			return w.answer;
		},
		async registration() {
			if (w.fail.registration) throw new Error('worker exploded');
			return w.hasRegistration ? registration : null;
		},
		async register(row) {
			w.events.push('register');
			if (w.fail.register) throw new Error('server said no');
			w.server.set(row.endpoint, row);
		},
		async unregister(endpoint) {
			w.events.push('unregister');
			if (w.fail.unregister) throw new Error('offline');
			w.server.delete(endpoint);
		},
		wanted: () => w.wanted,
		setWanted: (on) => {
			w.wanted = on;
		},
		prefs: () => w.prefs,
		warn: (message) => {
			w.warnings.push(message);
		}
	};

	return { w, deps, push: createPush(deps), registration, makeSub };
}

/** a browser that already holds a subscription for the current key, which the server also knows */
function subscribed(over: Partial<PushEnv> = {}) {
	const ctx = world(over);
	const sub = ctx.makeSub(urlBase64ToBytes(VAPID));
	ctx.w.browserSub = sub;
	ctx.w.server.set(sub.endpoint, { endpoint: sub.endpoint, p256dh: KEYS.p256dh, auth: KEYS.auth, prefs: ctx.w.prefs });
	ctx.w.wanted = true;
	ctx.w.events.length = 0;
	return { ...ctx, sub };
}

// ---- tests -----------------------------------------------------------------------------------------

describe('unavailable: why background push cannot go on here', () => {
	it('is available on a hosted, secure, production build with the key and the APIs', () => {
		expect(unavailable(goodEnv())).toBeNull();
	});

	it('names each thing that is wrong', () => {
		const cases: [Partial<PushEnv>, Unavailable][] = [
			[{ account: 'local' }, 'local'],
			[{ account: 'none' }, 'signed-out'],
			[{ production: false }, 'dev'],
			[{ vapidKey: '' }, 'no-key'],
			[{ vapidKey: 'not a key' }, 'no-key'],
			[{ secure: false }, 'insecure'],
			[{ ios: true, standalone: false }, 'ios-install'],
			[{ hasServiceWorker: false }, 'unsupported'],
			[{ hasPushManager: false }, 'unsupported'],
			[{ hasNotification: false }, 'unsupported']
		];
		for (const [over, expected] of cases) expect(unavailable(goodEnv(over)), JSON.stringify(over)).toBe(expected);
	});

	it('lets an iPhone that is on the home screen through', () => {
		expect(unavailable(goodEnv({ ios: true, standalone: true }))).toBeNull();
	});

	it('tells an iPhone to install her before it says the browser cannot', () => {
		// in an ordinary iOS tab there is no PushManager and no Notification, which would read as "unsupported"
		expect(unavailable(goodEnv({ ios: true, standalone: false, hasPushManager: false, hasNotification: false }))).toBe('ios-install');
		// once installed, an iOS too old to have them really is unsupported
		expect(unavailable(goodEnv({ ios: true, standalone: true, hasPushManager: false, hasNotification: false }))).toBe('unsupported');
	});

	it('puts the problem the student can fix first', () => {
		// everything wrong at once: it is an account problem before it is anything else
		const everything = goodEnv({ account: 'local', production: false, vapidKey: '', secure: false, ios: true, hasServiceWorker: false });
		expect(unavailable(everything)).toBe('local');
		expect(unavailable({ ...everything, account: 'hosted' })).toBe('dev');
		expect(unavailable({ ...everything, account: 'hosted', production: true })).toBe('no-key');
		expect(unavailable({ ...everything, account: 'hosted', production: true, vapidKey: VAPID })).toBe('insecure');
		expect(unavailable({ ...everything, account: 'hosted', production: true, vapidKey: VAPID, secure: true })).toBe('ios-install');
	});

	it('has a sentence for every reason, and it is not empty', () => {
		const reasons: Unavailable[] = ['local', 'signed-out', 'dev', 'no-key', 'insecure', 'ios-install', 'unsupported'];
		expect(Object.keys(UNAVAILABLE_NOTE).sort()).toEqual([...reasons].sort());
		for (const reason of reasons) expect(UNAVAILABLE_NOTE[reason].length, reason).toBeGreaterThan(20);
	});
});

describe('keys', () => {
	it('recognises a real public key, and nothing else', () => {
		expect(isVapidKey(VAPID)).toBe(true);
		for (const bad of ['', 'abc', VAPID.slice(1), VAPID + 'A', VAPID.replace(/./, '*'), 5, null, undefined, {}, `${VAPID}\n`]) {
			expect(isVapidKey(bad), String(bad)).toBe(false);
		}
	});

	it('wants an uncompressed point: a key that does not start with 0x04 is not one', () => {
		const bytes = urlBase64ToBytes(VAPID);
		bytes[0] = 0x02;
		const compressedLooking = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		expect(compressedLooking).toHaveLength(87);
		expect(isVapidKey(compressedLooking)).toBe(false);
	});

	it('turns url-safe base64 into bytes, padded or not', () => {
		expect(urlBase64ToBytes('AQID')).toEqual(new Uint8Array([1, 2, 3]));
		expect(urlBase64ToBytes('AQI')).toEqual(new Uint8Array([1, 2]));
		expect(urlBase64ToBytes('AQ')).toEqual(new Uint8Array([1]));
		// the two characters that differ from ordinary base64
		expect(urlBase64ToBytes('-_8')).toEqual(new Uint8Array([0xfb, 0xff]));
		expect(urlBase64ToBytes(VAPID)).toHaveLength(65);
	});

	it('compares a subscription key with the one it should have', () => {
		const key = urlBase64ToBytes(VAPID);
		expect(sameKey(key.slice().buffer, key)).toBe(true);
		expect(sameKey(key.slice(), key)).toBe(true);

		const other = key.slice();
		other[64] ^= 1;
		expect(sameKey(other.buffer, key)).toBe(false);
		const first = key.slice();
		first[0] ^= 1;
		expect(sameKey(first.buffer, key)).toBe(false);

		expect(sameKey(key.slice(0, 64).buffer, key)).toBe(false);
		expect(sameKey(new Uint8Array(66).buffer, key)).toBe(false);
		// a subscription that was made with no key at all is not one of ours
		expect(sameKey(null, key)).toBe(false);
		expect(sameKey(undefined, key)).toBe(false);
	});

	it('reads a view into a bigger buffer by what the view covers, not what it sits in', () => {
		const key = urlBase64ToBytes(VAPID);
		const big = new Uint8Array(100);
		big.set(key, 17);
		expect(sameKey(big.subarray(17, 17 + 65), key)).toBe(true);
		expect(sameKey(big.subarray(16, 16 + 65), key)).toBe(false);
	});
});

describe('registrationOf: what the server is told', () => {
	const sub = (over: Partial<{ endpoint: string; keys: { p256dh?: string; auth?: string } | undefined }> = {}): PushSubscriptionLike => {
		const endpoint = over.endpoint ?? 'https://fcm.googleapis.com/fcm/send/abc';
		const keys = 'keys' in over ? over.keys : KEYS;
		return { endpoint, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => true };
	};
	const prefs = { meals: true, bedtime: true };

	it('is the endpoint, the two keys and the prefs', () => {
		expect(registrationOf(sub(), prefs)).toEqual({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...KEYS, prefs });
	});

	it('refuses what the server would refuse', () => {
		expect(registrationOf(sub({ endpoint: 'http://fcm.googleapis.com/fcm/send/abc' }), prefs)).toBeNull();
		expect(registrationOf(sub({ endpoint: '' }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: undefined }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { p256dh: KEYS.p256dh } }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { auth: KEYS.auth } }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { p256dh: 'short', auth: KEYS.auth } }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { p256dh: KEYS.p256dh, auth: 'short' } }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { p256dh: KEYS.p256dh + '!', auth: KEYS.auth } }), prefs)).toBeNull();
		expect(registrationOf(sub({ keys: { p256dh: KEYS.p256dh, auth: KEYS.auth + '=' + '=' + '=' } }), prefs)).toBeNull();
	});

	it('holds the endpoint to the length the table allows, to the character', () => {
		const prefix = 'https://fcm.googleapis.com/';
		expect(registrationOf(sub({ endpoint: prefix + 'a'.repeat(2048 - prefix.length) }), prefs)).not.toBeNull();
		expect(registrationOf(sub({ endpoint: prefix + 'a'.repeat(2049 - prefix.length) }), prefs)).toBeNull();
	});

	it('holds the keys to the lengths the table allows', () => {
		for (const [len, ok] of [[85, false], [86, true], [88, true], [89, false]] as const) {
			expect(registrationOf(sub({ keys: { p256dh: 'A'.repeat(len), auth: KEYS.auth } }), prefs) !== null, `p256dh ${len}`).toBe(ok);
		}
		for (const [len, ok] of [[21, false], [22, true], [24, true], [25, false]] as const) {
			expect(registrationOf(sub({ keys: { p256dh: KEYS.p256dh, auth: 'A'.repeat(len) } }), prefs) !== null, `auth ${len}`).toBe(ok);
		}
	});

	it('reads prefs strictly, so nothing but a true turns a kind on', () => {
		const loose = { meals: 'yes', bedtime: 1 } as unknown as NudgePrefs;
		expect(registrationOf(sub(), loose)?.prefs).toEqual({ meals: false, bedtime: false });
	});

	it('copes with a subscription that throws when asked for its keys', () => {
		const angry: PushSubscriptionLike = {
			endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
			toJSON: () => {
				throw new Error('detached');
			},
			unsubscribe: async () => true
		};
		expect(registrationOf(angry, prefs)).toBeNull();
	});
});

describe('enable: from a tap', () => {
	it('subscribes, tells the server, and remembers', async () => {
		const { w, push } = world();
		w.prefs = { meals: true, bedtime: false };
		expect(await push.enable()).toEqual({ ok: true });

		expect(w.subscribes).toBe(1);
		expect(w.wanted).toBe(true);
		expect(push.isActive()).toBe(true);
		const [row] = [...w.server.values()];
		expect(w.server.size).toBe(1);
		expect(row).toEqual({ endpoint: w.browserSub!.endpoint, ...KEYS, prefs: { meals: true, bedtime: false } });
	});

	it('subscribes for her key, visibly', async () => {
		const { w, push } = world();
		await push.enable();
		expect(sameKey(w.browserSub!.options!.applicationServerKey, urlBase64ToBytes(VAPID))).toBe(true);
		// `userVisibleOnly` is asserted inside the fake's `subscribe`
	});

	it('asks for permission, once, when it has not been asked', async () => {
		const { w, push } = world();
		w.permission = 'default';
		expect(await push.enable()).toEqual({ ok: true });
		expect(w.asked).toBe(1);
		expect(w.events.indexOf('ask')).toBeLessThan(w.events.indexOf('subscribe'));
	});

	it('does not ask again when it already has it', async () => {
		const { w, push } = world();
		await push.enable();
		expect(w.asked).toBe(0);
	});

	it('goes no further when permission is refused, and says so', async () => {
		for (const permission of ['default', 'denied'] as const) {
			const { w, push } = world();
			w.permission = permission;
			w.answer = permission === 'default' ? 'denied' : 'denied';
			const result = await push.enable();
			expect(result, permission).toEqual({ ok: false, reason: 'denied' });
			expect(w.subscribes).toBe(0);
			expect(w.server.size).toBe(0);
			expect(w.wanted).toBe(false);
			expect(push.isActive()).toBe(false);
		}
		// "denied" is not asked about again: the browser would refuse, and remember the refusal harder
		const { w, push } = world();
		w.permission = 'denied';
		await push.enable();
		expect(w.asked).toBe(0);
	});

	it('goes no further when the question is dismissed', async () => {
		const { w, push } = world();
		w.permission = 'default';
		w.answer = 'default';
		expect(await push.enable()).toEqual({ ok: false, reason: 'denied' });
		expect(w.subscribes).toBe(0);
	});

	it('says why when it cannot be done here, and touches nothing', async () => {
		const cases: [Partial<PushEnv>, Unavailable][] = [
			[{ account: 'local' }, 'local'],
			[{ vapidKey: '' }, 'no-key'],
			[{ ios: true, standalone: false }, 'ios-install'],
			[{ production: false }, 'dev']
		];
		for (const [over, reason] of cases) {
			const { w, push } = world(over);
			w.permission = 'default';
			expect(await push.enable(), reason).toEqual({ ok: false, reason });
			// not even the permission question: asking for something that cannot be used is a wasted ask
			expect(w.asked, reason).toBe(0);
			expect(w.events, reason).toEqual([]);
		}
	});

	it('says so when there is no background worker to subscribe through', async () => {
		const { w, push } = world();
		w.hasRegistration = false;
		expect(await push.enable()).toEqual({ ok: false, reason: 'no-worker' });
		expect(w.wanted).toBe(false);
		expect(w.server.size).toBe(0);
	});

	it('reuses the subscription it has, if it is for the right key', async () => {
		const ctx = subscribed();
		ctx.w.wanted = false;
		ctx.w.server.clear();
		expect(await ctx.push.enable()).toEqual({ ok: true });
		expect(ctx.w.subscribes).toBe(1); // the one `subscribed()` made, and no more
		expect(ctx.w.events).not.toContain('subscribe');
		expect(ctx.w.events).not.toContain('unsubscribe');
		expect([...ctx.w.server.keys()]).toEqual([ctx.sub.endpoint]);
	});

	it('replaces a subscription made for another key', async () => {
		const ctx = world();
		const stale = ctx.makeSub(urlBase64ToBytes((await newVapid()).publicKey));
		ctx.w.browserSub = stale;
		expect(await ctx.push.enable()).toEqual({ ok: true });
		expect(stale.gone).toBe(true);
		expect(ctx.w.browserSub).not.toBe(stale);
		expect(sameKey(ctx.w.browserSub!.options!.applicationServerKey, urlBase64ToBytes(VAPID))).toBe(true);
		expect([...ctx.w.server.keys()]).toEqual([ctx.w.browserSub!.endpoint]);
	});

	it('replaces a subscription that was made with no key', async () => {
		const ctx = world();
		const keyless = ctx.makeSub(urlBase64ToBytes(VAPID));
		keyless.options = { applicationServerKey: null };
		ctx.w.browserSub = keyless;
		await ctx.push.enable();
		expect(keyless.gone).toBe(true);
	});

	it('takes back a subscription it made when the server refuses it', async () => {
		const { w, push } = world();
		w.fail.register = true;
		expect(await push.enable()).toEqual({ ok: false, reason: 'failed' });
		expect(w.browserSub).toBeNull(); // not left holding one the server never heard of
		expect(w.wanted).toBe(false);
		expect(push.isActive()).toBe(false);
		expect(w.warnings.length).toBeGreaterThan(0);
	});

	it('leaves alone a subscription it did not make, when the server refuses', async () => {
		const ctx = subscribed();
		ctx.w.wanted = false;
		ctx.w.fail.register = true;
		expect(await ctx.push.enable()).toEqual({ ok: false, reason: 'failed' });
		expect(ctx.sub.gone).toBe(false);
	});

	it('fails cleanly when the browser will not subscribe', async () => {
		const { w, push } = world();
		w.fail.subscribe = true;
		expect(await push.enable()).toEqual({ ok: false, reason: 'failed' });
		expect(w.wanted).toBe(false);
		expect(w.server.size).toBe(0);
	});

	it('does not send the server a subscription it would refuse', async () => {
		const { w, push } = world();
		w.keysOnNext = { p256dh: 'short', auth: 'short' };
		expect(await push.enable()).toEqual({ ok: false, reason: 'failed' });
		expect(w.events).not.toContain('register');
		expect(w.browserSub).toBeNull();
	});

	it('is the same on a second tap: one subscription, one row', async () => {
		const { w, push } = world();
		await push.enable();
		await push.enable();
		expect(w.subscribes).toBe(1);
		expect(w.server.size).toBe(1);
	});

	it('reports a failure, not an exception, when the worker throws', async () => {
		const { w, push } = world();
		w.fail.registration = true;
		expect(await push.enable()).toEqual({ ok: false, reason: 'failed' });
		expect(w.wanted).toBe(false);
		expect(push.isActive()).toBe(false);
	});
});

describe('disable', () => {
	it('falls silent first and tells the server after', async () => {
		const ctx = subscribed();
		await ctx.push.disable();
		expect(ctx.w.events).toEqual(['unsubscribe', 'unregister']);
		expect(ctx.sub.gone).toBe(true);
		expect(ctx.w.server.size).toBe(0);
		expect(ctx.w.wanted).toBe(false);
		expect(ctx.push.isActive()).toBe(false);
		expect(ctx.push.coversNudges()).toBe(false);
	});

	it('still ends up off when the server cannot be reached', async () => {
		const ctx = subscribed();
		ctx.w.fail.unregister = true;
		await expect(ctx.push.disable()).resolves.toBeUndefined();
		expect(ctx.sub.gone).toBe(true);
		expect(ctx.w.wanted).toBe(false);
		// the server keeps a row it will drop the first time the push service says the address is gone
		expect(ctx.w.server.size).toBe(1);
	});

	it('still tells the server when the browser could not unsubscribe', async () => {
		const ctx = subscribed();
		ctx.w.fail.unsubscribe = true;
		await ctx.push.disable();
		expect(ctx.w.server.size).toBe(0);
		expect(ctx.w.wanted).toBe(false);
	});

	it('is a no-op that still records the choice when there is nothing subscribed', async () => {
		const { w, push } = world();
		w.wanted = true;
		await push.disable();
		expect(w.wanted).toBe(false);
		expect(w.events).toEqual([]);
	});

	it('records the choice even when there is no worker, or the worker throws', async () => {
		for (const how of ['none', 'throws'] as const) {
			const ctx = subscribed();
			if (how === 'none') ctx.w.hasRegistration = false;
			else ctx.w.fail.registration = true;
			await expect(ctx.push.disable(), how).resolves.toBeUndefined();
			expect(ctx.w.wanted, how).toBe(false);
			expect(ctx.push.isActive(), how).toBe(false);
		}
	});

	it('never throws, whatever is broken', async () => {
		const ctx = subscribed();
		ctx.w.fail = { register: true, unregister: true, subscribe: true, get: true, registration: false, unsubscribe: true };
		await expect(ctx.push.disable()).resolves.toBeUndefined();
		expect(ctx.w.wanted).toBe(false);
	});
});

describe('sync: the kinds changed', () => {
	it('does nothing when push is not on', async () => {
		const { w, push } = world();
		expect(await push.sync()).toBe(true);
		expect(w.events).toEqual([]);
	});

	it('tells the server the kinds that are on now', async () => {
		const ctx = subscribed();
		ctx.w.prefs = { meals: false, bedtime: true };
		expect(await ctx.push.sync()).toBe(true);
		expect(ctx.w.server.get(ctx.sub.endpoint)!.prefs).toEqual({ meals: false, bedtime: true });
	});

	it('says so when the server could not be told', async () => {
		const ctx = subscribed();
		ctx.w.prefs = { meals: false, bedtime: false };
		ctx.w.fail.register = true;
		expect(await ctx.push.sync()).toBe(false);
		// the server still has the old answer, and the caller has been told
		expect(ctx.w.server.get(ctx.sub.endpoint)!.prefs).toEqual({ meals: true, bedtime: false });
	});

	it('says so when nothing is subscribed any more, and stops claiming to be active', async () => {
		const ctx = subscribed();
		await ctx.push.reconcile();
		expect(ctx.push.isActive()).toBe(true);
		ctx.w.browserSub = null;
		expect(await ctx.push.sync()).toBe(false);
		expect(ctx.push.isActive()).toBe(false);
	});

	it('brings a device back into service once the server has it again', async () => {
		const ctx = subscribed();
		ctx.w.fail.register = true;
		await ctx.push.reconcile(); // offline at start
		expect(ctx.push.isActive()).toBe(false);
		ctx.w.fail.register = false;
		expect(await ctx.push.sync()).toBe(true);
		expect(ctx.push.isActive()).toBe(true);
	});

	it('does not throw when the worker does', async () => {
		const ctx = subscribed();
		ctx.w.fail.registration = true;
		expect(await ctx.push.sync()).toBe(false);
	});
});


describe('reconcile: what is stored, what the browser holds, what the server has', () => {
	it('leaves a device that never asked alone', async () => {
		const { w, push } = world();
		await push.reconcile();
		expect(w.events).toEqual([]);
		expect(push.isActive()).toBe(false);
		expect(w.wanted).toBe(false);
	});

	it('removes a subscription nobody asked for, from the browser and from the server', async () => {
		// storage was cleared, or a sign-out never got as far as removing it: the server would keep sending
		const ctx = subscribed();
		ctx.w.wanted = false;
		await ctx.push.reconcile();
		expect(ctx.sub.gone).toBe(true);
		expect(ctx.w.server.size).toBe(0);
		expect(ctx.push.isActive()).toBe(false);
		expect(ctx.w.events).toEqual(['unsubscribe', 'unregister']);
	});

	it('keeps a subscription somebody did ask for, and tells the server again', async () => {
		const ctx = subscribed();
		ctx.w.server.clear(); // the server lost it
		await ctx.push.reconcile();
		expect(ctx.sub.gone).toBe(false);
		expect(ctx.w.events).toEqual(['register']);
		expect([...ctx.w.server.keys()]).toEqual([ctx.sub.endpoint]);
		expect(ctx.push.isActive()).toBe(true);
	});

	it('hands the server the kinds that are on now, not the ones from last time', async () => {
		const ctx = subscribed();
		ctx.w.prefs = { meals: false, bedtime: true };
		await ctx.push.reconcile();
		expect(ctx.w.server.get(ctx.sub.endpoint)!.prefs).toEqual({ meals: false, bedtime: true });
	});

	it('makes a new subscription, quietly, when the browser lost the old one', async () => {
		const ctx = world();
		ctx.w.wanted = true;
		await ctx.push.reconcile();
		expect(ctx.w.subscribes).toBe(1);
		expect(ctx.w.asked).toBe(0); // permission is already there, so nothing is asked
		expect(ctx.w.server.size).toBe(1);
		expect(ctx.push.isActive()).toBe(true);
	});

	it('moves to the new key when the server has changed its keys', async () => {
		const ctx = world();
		const stale = ctx.makeSub(urlBase64ToBytes((await newVapid()).publicKey));
		ctx.w.browserSub = stale;
		ctx.w.server.set(stale.endpoint, { endpoint: stale.endpoint, ...KEYS, prefs: ctx.w.prefs });
		ctx.w.wanted = true;
		await ctx.push.reconcile();
		expect(stale.gone).toBe(true);
		expect(ctx.w.browserSub).not.toBe(stale);
		expect(ctx.push.isActive()).toBe(true);
	});

	it('turns the switch off, honestly, when permission was taken back', async () => {
		for (const permission of ['denied', 'default'] as const) {
			const ctx = subscribed();
			ctx.w.permission = permission;
			await ctx.push.reconcile();
			expect(ctx.w.wanted, permission).toBe(false);
			expect(ctx.sub.gone, permission).toBe(true);
			expect(ctx.w.server.size, permission).toBe(0);
			expect(ctx.push.isActive(), permission).toBe(false);
			// and it did not try to ask, or to subscribe again
			expect(ctx.w.asked, permission).toBe(0);
			expect(ctx.w.events, permission).not.toContain('subscribe');
		}
	});

	it('leaves the choice and the browser alone when push cannot work here right now', async () => {
		// signed out, an unconfigured copy, a local copy: the student still wants it, and that has not changed
		for (const over of [{ account: 'none' }, { account: 'local' }, { vapidKey: '' }, { production: false }] as Partial<PushEnv>[]) {
			const ctx = subscribed(over);
			await ctx.push.reconcile();
			expect(ctx.w.wanted, JSON.stringify(over)).toBe(true);
			expect(ctx.sub.gone, JSON.stringify(over)).toBe(false);
			expect(ctx.w.events, JSON.stringify(over)).toEqual([]);
			expect(ctx.push.isActive(), JSON.stringify(over)).toBe(false);
		}
	});

	it('does not remove a stray subscription while signed out, because it cannot tell the server', async () => {
		const ctx = subscribed({ account: 'none' });
		ctx.w.wanted = false;
		await ctx.push.reconcile();
		expect(ctx.sub.gone).toBe(false);
	});

	it('does nothing when there is no worker to ask', async () => {
		const ctx = subscribed();
		ctx.w.hasRegistration = false;
		await ctx.push.reconcile();
		expect(ctx.w.events).toEqual([]);
		expect(ctx.w.wanted).toBe(true);
		expect(ctx.push.isActive()).toBe(false);
	});

	it('is not active, and keeps the choice, when the server cannot be reached', async () => {
		const ctx = subscribed();
		ctx.w.fail.register = true;
		await expect(ctx.push.reconcile()).resolves.toBeUndefined();
		expect(ctx.push.isActive()).toBe(false);
		expect(ctx.w.wanted).toBe(true);
		expect(ctx.sub.gone).toBe(false);
	});

	it('never throws, whatever is broken, and still finishes', async () => {
		for (const broken of ['registration', 'get', 'subscribe', 'register', 'unsubscribe', 'unregister'] as const) {
			for (const wanted of [true, false]) {
				const ctx = wanted ? subscribed() : world();
				ctx.w.wanted = wanted;
				ctx.w.fail[broken] = true;
				await expect(ctx.push.reconcile(), `${broken} ${wanted}`).resolves.toBeUndefined();
			}
		}
	});

	it('is not tripped by an unusable subscription', async () => {
		const ctx = subscribed();
		ctx.w.keysOnNext = { p256dh: 'x', auth: 'y' };
		ctx.sub.toJSON = () => ({ endpoint: ctx.sub.endpoint, keys: { p256dh: 'x', auth: 'y' } });
		await ctx.push.reconcile();
		expect(ctx.push.isActive()).toBe(false);
		expect(ctx.w.events).not.toContain('register');
	});
});

describe('coversNudges: who is looking after the nudges', () => {
	it('is the page, when push was never asked for', async () => {
		const { push } = world();
		expect(push.coversNudges()).toBe(false);
		await push.reconcile();
		expect(push.coversNudges()).toBe(false);
	});

	it('is the server, from the moment it is asked for, before it has been checked', () => {
		// otherwise the page says a nudge in the first seconds that the server is about to say too
		const ctx = subscribed();
		expect(ctx.push.coversNudges()).toBe(true);
	});

	it('is the server once checked and working', async () => {
		const ctx = subscribed();
		await ctx.push.reconcile();
		expect(ctx.push.coversNudges()).toBe(true);
	});

	it('goes back to the page once it is checked and not working', async () => {
		const ctx = subscribed();
		ctx.w.fail.register = true;
		expect(ctx.push.coversNudges()).toBe(true); // not yet known
		await ctx.push.reconcile();
		expect(ctx.push.coversNudges()).toBe(false);
	});

	it('goes back to the page at once when permission is taken away, with no check in between', async () => {
		const ctx = subscribed();
		await ctx.push.reconcile();
		expect(ctx.push.coversNudges()).toBe(true);
		ctx.w.permission = 'denied';
		expect(ctx.push.coversNudges()).toBe(false);
		expect(ctx.push.isActive()).toBe(false);
	});

	it('is the server straight after it is switched on, and the page straight after it is switched off', async () => {
		const ctx = world();
		await ctx.push.enable();
		expect(ctx.push.coversNudges()).toBe(true);
		await ctx.push.disable();
		expect(ctx.push.coversNudges()).toBe(false);
	});

	it('is not the server when the choice is not recorded, even if the browser holds a subscription', () => {
		const ctx = subscribed();
		ctx.w.wanted = false;
		expect(ctx.push.coversNudges()).toBe(false);
	});
});

describe('one thing at a time', () => {
	it('runs a tap and the start-up check in the order they came', async () => {
		const ctx = world();
		ctx.w.wanted = true;
		const first = ctx.push.reconcile();
		const second = ctx.push.disable();
		const third = ctx.push.enable();
		await Promise.all([first, second, third]);
		// reconcile made the subscription, disable took it away, enable made it again
		expect(ctx.w.events.filter((e) => e === 'subscribe')).toHaveLength(2);
		expect(ctx.w.events.filter((e) => e === 'unsubscribe')).toHaveLength(1);
		expect(ctx.w.wanted).toBe(true);
		expect(ctx.w.server.size).toBe(1);
		expect(ctx.push.isActive()).toBe(true);
	});

	it('does not let one failure stop the ones behind it', async () => {
		// `env` is the one thing read outside the safety nets, so a throw from it makes a job reject
		const ctx = world();
		const original = ctx.deps.env;
		let calls = 0;
		ctx.deps.env = () => {
			if (calls++ === 0) throw new Error('could not read the environment');
			return original();
		};
		const failing = ctx.push.enable();
		const next = ctx.push.enable();
		await expect(failing).rejects.toThrow('could not read the environment');
		expect(await next).toEqual({ ok: true });
		expect(ctx.w.server.size).toBe(1);
	});

	it('answers each caller with its own result', async () => {
		const ctx = world();
		ctx.w.permission = 'denied';
		const a = ctx.push.enable();
		const b = ctx.push.sync();
		const c = ctx.push.disable();
		expect(await a).toEqual({ ok: false, reason: 'denied' });
		expect(await b).toBe(true);
		await c;
	});
});

describe('what to tell the student', () => {
	it('says something specific for each way a switch can fail, in lowercase', () => {
		const reasons = ['denied', 'no-worker', 'failed', 'local', 'signed-out', 'dev', 'no-key', 'insecure', 'ios-install', 'unsupported'] as const;
		const seen = new Set<string>();
		for (const reason of reasons) {
			const text = enableFailure(reason);
			expect(text.length, reason).toBeGreaterThan(20);
			expect(text, reason).toBe(text.toLowerCase());
			seen.add(text);
		}
		expect(seen.size).toBe(reasons.length);
	});

	it('reads the server\'s answer strictly', () => {
		expect(parseTestResponse({ devices: 2, delivered: 1 })).toEqual({ kind: 'sent', devices: 2, delivered: 1 });
		expect(parseTestResponse({ devices: 0, delivered: 0 })).toEqual({ kind: 'sent', devices: 0, delivered: 0 });
		const bad: unknown[] = [
			null,
			undefined,
			'ok',
			5,
			[],
			{},
			{ devices: 1 },
			{ delivered: 1 },
			{ devices: '1', delivered: '1' },
			{ devices: -1, delivered: 0 },
			{ devices: 1.5, delivered: 1 },
			{ devices: 1, delivered: 2 },
			{ devices: 1001, delivered: 1 },
			{ devices: Infinity, delivered: 1 },
			{ devices: NaN, delivered: 0 },
			{ error: 'nope' }
		];
		for (const body of bad) expect(parseTestResponse(body), JSON.stringify(body)).toEqual({ kind: 'error' });
	});

	it('says what happened to a test', () => {
		const sent = (devices: number, delivered: number): TestOutcome => ({ kind: 'sent', devices, delivered });
		const outcomes: [TestOutcome, RegExp][] = [
			[sent(1, 1), /^sent\. look for it/],
			[sent(3, 3), /^sent to 3 of your devices/],
			[sent(2, 1), /^sent\. look for it/],
			[sent(1, 0), /push service did not take it/],
			[sent(0, 0), /no device of yours on file/],
			[{ kind: 'limited' }, /enough tests for an hour/],
			[{ kind: 'error' }, /could not reach the server/]
		];
		const seen = new Set<string>();
		for (const [outcome, text] of outcomes) {
			const said = describeTest(outcome);
			expect(said, JSON.stringify(outcome)).toMatch(text);
			expect(said, JSON.stringify(outcome)).toBe(said.toLowerCase());
			seen.add(said);
		}
		// every outcome says its own thing, except two devices where one heard, which is the one-device line
		expect(seen.size).toBe(outcomes.length - 1);
	});
});

describe('showsSwitch: when the settings page offers it', () => {
	it('offers it when it works, and when the student can do something about why not', () => {
		for (const reason of [null, 'ios-install', 'unsupported', 'dev'] as const) expect(showsSwitch(reason), String(reason)).toBe(true);
	});

	it('hides it when there is nothing a student could do', () => {
		for (const reason of ['local', 'signed-out', 'no-key', 'insecure'] as const) expect(showsSwitch(reason), reason).toBe(false);
	});

	it('decides for every reason there is', () => {
		const reasons: Unavailable[] = ['local', 'signed-out', 'dev', 'no-key', 'insecure', 'ios-install', 'unsupported'];
		for (const reason of reasons) expect(typeof showsSwitch(reason)).toBe('boolean');
	});
});

describe('requestServerTest: asking the server for a test', () => {
	afterEach(() => vi.useRealTimers());

	const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

	function deps(over: Partial<TestRequestDeps> & { answer?: () => Promise<Response> } = {}) {
		const calls: { url: string; init: RequestInit }[] = [];
		const { answer, ...rest } = over;
		const d: TestRequestDeps = {
			url: 'https://abc.supabase.co/functions/v1/nudge',
			anonKey: 'anon-key',
			token: async () => 'user-jwt',
			timeoutMs: 20_000,
			fetch: (async (url: string, init: RequestInit) => {
				calls.push({ url, init });
				return answer ? answer() : reply(200, { devices: 1, delivered: 1 });
			}) as unknown as typeof fetch,
			...rest
		};
		return { d, calls };
	}

	it('posts the test flag to the function, as the signed-in user', async () => {
		const { d, calls } = deps();
		expect(await requestServerTest(d)).toEqual({ kind: 'sent', devices: 1, delivered: 1 });
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe('https://abc.supabase.co/functions/v1/nudge');
		expect(calls[0]!.init.method).toBe('POST');
		expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ test: true });
		const headers = calls[0]!.init.headers as Record<string, string>;
		expect(headers['Authorization']).toBe('Bearer user-jwt');
		expect(headers['apikey']).toBe('anon-key');
		expect(headers['Content-Type']).toBe('application/json');
	});

	it('never sends the cron secret header, which would make it a different door', async () => {
		const { d, calls } = deps();
		await requestServerTest(d);
		const names = Object.keys(calls[0]!.init.headers as Record<string, string>).map((n) => n.toLowerCase());
		expect(names).not.toContain('x-nudge-secret');
	});

	it('says limited on a 429, and error on any other refusal', async () => {
		expect(await requestServerTest(deps({ answer: async () => reply(429, { error: 'test limit reached' }) }).d)).toEqual({ kind: 'limited' });
		for (const status of [400, 401, 403, 404, 500, 503]) {
			expect(await requestServerTest(deps({ answer: async () => reply(status, { error: 'x' }) }).d), String(status)).toEqual({ kind: 'error' });
		}
	});

	it('says error for an answer that is not what the server sends', async () => {
		expect(await requestServerTest(deps({ answer: async () => reply(200, { ok: true }) }).d)).toEqual({ kind: 'error' });
		expect(await requestServerTest(deps({ answer: async () => new Response('<html>', { status: 200 }) }).d)).toEqual({ kind: 'error' });
		expect(await requestServerTest(deps({ answer: async () => reply(200, { devices: 1, delivered: 5 }) }).d)).toEqual({ kind: 'error' });
	});

	it('says error, without asking, when there is no server or nobody signed in', async () => {
		const noServer = deps({ url: '' });
		expect(await requestServerTest(noServer.d)).toEqual({ kind: 'error' });
		expect(noServer.calls).toHaveLength(0);

		const noToken = deps({ token: async () => undefined });
		expect(await requestServerTest(noToken.d)).toEqual({ kind: 'error' });
		expect(noToken.calls).toHaveLength(0);
	});

	it('says error, and does not throw, when the network fails or the token cannot be read', async () => {
		expect(await requestServerTest(deps({ answer: async () => Promise.reject(new TypeError('Failed to fetch')) }).d)).toEqual({ kind: 'error' });
		expect(await requestServerTest(deps({ token: async () => Promise.reject(new Error('storage blocked')) }).d)).toEqual({ kind: 'error' });
	});

	it('gives up after its time, and stops the request', async () => {
		vi.useFakeTimers();
		let aborted = false;
		const slow = deps({
			timeoutMs: 5_000,
			fetch: ((_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal!.addEventListener('abort', () => {
						aborted = true;
						reject(new DOMException('aborted', 'AbortError'));
					});
				})) as unknown as typeof fetch
		});
		const pending = requestServerTest(slow.d);
		await vi.advanceTimersByTimeAsync(4_999);
		expect(aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(2);
		expect(await pending).toEqual({ kind: 'error' });
		expect(aborted).toBe(true);
	});

	it('does not leave its timer running once it has an answer', async () => {
		vi.useFakeTimers();
		const { d } = deps();
		await requestServerTest(d);
		expect(vi.getTimerCount()).toBe(0);
	});
});
