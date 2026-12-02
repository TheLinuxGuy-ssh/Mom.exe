import { normalizePrefs, type NudgePrefs } from '../engine/nudges';

/**
 * Asking the browser for a push subscription, telling the server about it, and keeping the two in
 * step. The server half is `supabase/functions/nudge`; this is the half that lives in the page.
 *
 * Everything the page touches is handed in (`PushDeps`), so the whole of it runs in a test with
 * fakes. `./push-browser.ts` is the thin layer that supplies the real ones.
 *
 * Three rules shape it, and they are what a reader should look for:
 *
 *   1. She never speaks against what the settings say. The server sends to whatever subscription it
 *      has on file, so anything that could leave one there after the student has said no (a failed
 *      sign-out, cleared storage, a permission taken back) is cleaned up here, and a subscription
 *      with nobody asking for it is removed when the app next starts.
 *   2. The device falls silent first. Turning push off unsubscribes the browser before it tells the
 *      server, so even if the server is unreachable nothing more arrives on this device, and the
 *      stale row is pruned the first time the push service answers that the address is gone.
 *   3. Nothing here throws at a caller who cannot do anything about it. Starting up, syncing and
 *      switching off report what happened and carry on.
 */

// ---- what this browser can do ------------------------------------------------------------------

export interface PushEnv {
	/**
	 * What the account is. Only `hosted` can use background push: the server is what sends, so it
	 * needs a real account to send to. `local` is a copy of the app that keeps everything on the
	 * device, and `none` is a hosted copy with nobody signed in.
	 */
	account: 'hosted' | 'local' | 'none';
	/** a production build: the service worker is only registered in one */
	production: boolean;
	/** an https page (or localhost), which is the only kind a service worker can run on */
	secure: boolean;
	hasServiceWorker: boolean;
	hasPushManager: boolean;
	hasNotification: boolean;
	/** running as an installed app, from the home screen */
	standalone: boolean;
	ios: boolean;
	/** `VITE_VAPID_PUBLIC_KEY`, or empty when this deploy has not been set up for push */
	vapidKey: string;
}

export type Unavailable = 'local' | 'signed-out' | 'dev' | 'no-key' | 'insecure' | 'ios-install' | 'unsupported';

/**
 * Why background push cannot be switched on here, or null when it can. The first thing that is wrong
 * wins, ordered so that the answer is the one the student can act on: an iPhone that has not been
 * added to the home screen has no push API at all, and "this browser can't" would send them away
 * from the one step that fixes it.
 */
export function unavailable(env: PushEnv): Unavailable | null {
	if (env.account === 'local') return 'local';
	if (env.account === 'none') return 'signed-out';
	if (!env.production) return 'dev';
	if (!isVapidKey(env.vapidKey)) return 'no-key';
	if (!env.secure) return 'insecure';
	if (env.ios && !env.standalone) return 'ios-install';
	if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return 'unsupported';
	return null;
}

/**
 * Whether the settings page shows the switch at all when push cannot go on. A student cannot fix a
 * copy that was never set up for it, or one with no server, and a switch they can do nothing about
 * is clutter, so those show nothing. Reasons they can act on, or that say why, still show it.
 */
export function showsSwitch(reason: Unavailable | null): boolean {
	return reason === null || reason === 'ios-install' || reason === 'unsupported' || reason === 'dev';
}

/** What to tell somebody who cannot have it, in the voice of the settings page. */
export const UNAVAILABLE_NOTE: Record<Unavailable, string> = {
	local: 'This copy keeps everything on your device, so there is no server to send from. She can only speak up while the app is open.',
	'signed-out': 'Sign in first: the server needs to know who to send them to.',
	dev: 'This only runs in a production build, because that is the only build with the background worker.',
	'no-key': "This copy of the app hasn't been set up for background notifications yet. Whoever runs it needs to add the push key.",
	insecure: 'Background notifications need a secure (https) page.',
	'ios-install': 'On iPhone and iPad this works once she is on your home screen. Follow the install steps below, then open her from there.',
	unsupported: "This browser can't receive notifications while the page is closed. She will still speak up while the app is open."
};

// ---- keys and subscriptions --------------------------------------------------------------------

/** A byte array whose buffer is a plain `ArrayBuffer`, which is what the push API's typings ask for. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** The 65 bytes of a P-256 public key, as the 87 characters of URL-safe base64 the server hands out. */
export function isVapidKey(value: unknown): value is string {
	if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(value)) return false;
	try {
		const bytes = urlBase64ToBytes(value);
		// 0x04 marks an uncompressed point, the only form Web Push uses
		return bytes.length === 65 && bytes[0] === 0x04;
	} catch {
		return false;
	}
}

export function urlBase64ToBytes(value: string): Bytes {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
	const raw = atob(padded);
	const out = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

/** Whether a subscription was made for this key. One made for another key cannot be used. */
export function sameKey(existing: ArrayBuffer | ArrayBufferView | null | undefined, wanted: Uint8Array): boolean {
	if (!existing) return false;
	const have = ArrayBuffer.isView(existing)
		? new Uint8Array(existing.buffer, existing.byteOffset, existing.byteLength)
		: new Uint8Array(existing);
	if (have.length !== wanted.length) return false;
	let difference = 0;
	for (let i = 0; i < have.length; i++) difference |= have[i]! ^ wanted[i]!;
	return difference === 0;
}

/** The part of a browser's `PushSubscription` this uses. */
export interface PushSubscriptionLike {
	endpoint: string;
	options?: { applicationServerKey?: ArrayBuffer | null };
	toJSON(): { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
	unsubscribe(): Promise<boolean>;
}

/** The part of a browser's `ServiceWorkerRegistration` this uses. */
export interface PushRegistrationLike {
	pushManager: {
		getSubscription(): Promise<PushSubscriptionLike | null>;
		subscribe(options: { userVisibleOnly: true; applicationServerKey: Bytes }): Promise<PushSubscriptionLike>;
	};
}

/** What the server keeps about a device. The same limits as the table's checks, so a refusal there is rare. */
export interface Registration {
	endpoint: string;
	p256dh: string;
	auth: string;
	prefs: NudgePrefs;
}

const MAX_ENDPOINT = 2048;

/**
 * The record for a subscription, or null when the browser gave back something the server would
 * refuse. Refusing it here means a clear "could not turn that on" instead of a database error.
 */
export function registrationOf(sub: PushSubscriptionLike, prefs: NudgePrefs): Registration | null {
	let keys: { p256dh?: string; auth?: string } | undefined;
	try {
		keys = sub.toJSON().keys;
	} catch {
		return null;
	}
	const endpoint = sub.endpoint;
	const p256dh = keys?.p256dh;
	const auth = keys?.auth;
	if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || endpoint.length > MAX_ENDPOINT) return null;
	if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{86,88}$/.test(p256dh)) return null;
	if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{22,24}$/.test(auth)) return null;
	return { endpoint, p256dh, auth, prefs: normalizePrefs(prefs) };
}

// ---- the controller ----------------------------------------------------------------------------

export type Permission = NotificationPermission | 'unsupported';

export interface PushDeps {
	env(): PushEnv;
	permission(): Permission;
	/** has to be called from inside a tap: the browser ignores it otherwise */
	requestPermission(): Promise<Permission>;
	/** the service worker's registration, or null when there is none or it is not ready in time */
	registration(): Promise<PushRegistrationLike | null>;
	/** tells the server about this device (throws when it refuses) */
	register(row: Registration): Promise<void>;
	/** tells the server to forget this device (throws when it cannot) */
	unregister(endpoint: string): Promise<void>;
	/** this device's own record of whether it asked to be nudged while the app is closed */
	wanted(): boolean;
	setWanted(on: boolean): void;
	/** which kinds of nudge are switched on, so the server sends the same ones the page would */
	prefs(): NudgePrefs;
	warn?(message: string, error?: unknown): void;
}

export type EnableResult = { ok: true } | { ok: false; reason: Unavailable | 'denied' | 'no-worker' | 'failed' };

export interface PushController {
	/** from a tap: asks permission if needed, subscribes, and tells the server */
	enable(): Promise<EnableResult>;
	/** switches it off on this device and on the server. Never throws */
	disable(): Promise<void>;
	/** after a change of which kinds are on. False when the server could not be told */
	sync(): Promise<boolean>;
	/** once at start: makes what is stored, what the browser holds and what the server has agree. Never throws */
	reconcile(): Promise<void>;
	/** checked and working: this device is subscribed and the server knows it */
	isActive(): boolean;
	/** whether the server is looking after this device's nudges, so the page should not as well */
	coversNudges(): boolean;
}

export function createPush(deps: PushDeps): PushController {
	let active = false;
	let settled = false;

	// Everything below changes the same few things (the browser's subscription, the server's row, the
	// stored choice), and a tap on the switch can land while the start-up check is still running.
	// One at a time, in the order they came, removes a whole class of "it ended up half on".
	let tail: Promise<unknown> = Promise.resolve();
	function serial<T>(job: () => Promise<T>): Promise<T> {
		const run = tail.then(job, job);
		tail = run.then(
			() => undefined,
			() => undefined
		);
		return run;
	}

	const warn = (message: string, error?: unknown) => deps.warn?.(message, error);

	async function currentSubscription(reg: PushRegistrationLike): Promise<PushSubscriptionLike | null> {
		try {
			return await reg.pushManager.getSubscription();
		} catch (e) {
			warn('could not read the push subscription', e);
			return null;
		}
	}

	/** Gets this device a subscription for `key`, reusing the one it has if that is the right kind. */
	async function ensure(reg: PushRegistrationLike, key: Bytes): Promise<{ sub: PushSubscriptionLike; created: boolean }> {
		let sub = await reg.pushManager.getSubscription();
		// a subscription belongs to the key it was made with. After the server's keys change the old one
		// is refused by every push service, and the browser will not make a second one without being told
		if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
			await sub.unsubscribe();
			sub = null;
		}
		if (sub) return { sub, created: false };
		return { sub: await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }), created: true };
	}

	/** Takes this device off push: silent first, then the server. Used by turning off and by cleaning up. */
	async function remove(reg: PushRegistrationLike | null): Promise<void> {
		const sub = reg ? await currentSubscription(reg) : null;
		if (!sub) return;
		const endpoint = sub.endpoint;
		await sub.unsubscribe().catch((e) => warn('could not unsubscribe', e));
		await deps.unregister(endpoint).catch((e) => warn('could not tell the server to forget this device', e));
	}

	function enable(): Promise<EnableResult> {
		return serial(async (): Promise<EnableResult> => {
			const env = deps.env();
			const why = unavailable(env);
			if (why) return { ok: false, reason: why };

			let made: PushSubscriptionLike | null = null;
			try {
				let permission = deps.permission();
				// asked here, in the tap itself: a browser ignores a request that does not come from one
				if (permission === 'default') permission = await deps.requestPermission();
				if (permission !== 'granted') return { ok: false, reason: 'denied' };

				const reg = await deps.registration();
				if (!reg) return { ok: false, reason: 'no-worker' };

				const { sub, created } = await ensure(reg, urlBase64ToBytes(env.vapidKey));
				if (created) made = sub;
				const row = registrationOf(sub, deps.prefs());
				if (!row) throw new Error('the browser gave back a subscription the server would refuse');
				await deps.register(row);
				deps.setWanted(true);
				active = true;
				return { ok: true };
			} catch (e) {
				warn('could not turn background notifications on', e);
				active = false;
				// a subscription made a moment ago for nothing would be one the server never heard of
				if (made) await made.unsubscribe().catch(() => undefined);
				return { ok: false, reason: 'failed' };
			}
		});
	}

	function disable(): Promise<void> {
		return serial(async () => {
			// the choice is recorded first, so that whatever goes wrong below, the page no longer thinks it is on
			deps.setWanted(false);
			active = false;
			try {
				await remove(await deps.registration());
			} catch (e) {
				warn('could not fully turn background notifications off', e);
			}
		});
	}

	function sync(): Promise<boolean> {
		return serial(async () => {
			if (!deps.wanted()) return true;
			try {
				const reg = await deps.registration();
				const sub = reg ? await currentSubscription(reg) : null;
				if (!sub) {
					// it was on, and nothing is subscribed: it is not working, and the next start repairs it
					active = false;
					return false;
				}
				const row = registrationOf(sub, deps.prefs());
				if (!row) return false;
				await deps.register(row);
				// the server has it now, whatever kept the start-up check from saying so
				active = deps.permission() === 'granted';
				return true;
			} catch (e) {
				warn('could not tell the server which nudges are on', e);
				return false;
			}
		});
	}

	function reconcile(): Promise<void> {
		return serial(async () => {
			try {
				await check();
			} catch (e) {
				warn('could not check background notifications', e);
				active = false;
			} finally {
				settled = true;
			}
		});
	}

	async function check(): Promise<void> {
		const env = deps.env();
		const wanted = deps.wanted();

		// Nobody to send to, or nothing to send with. The choice is left as it is, because it says what
		// the student wants, and that has not changed: the account may be back, or the key added.
		if (unavailable(env)) {
			active = false;
			return;
		}

		const reg = await deps.registration();
		if (!reg) {
			active = false;
			return;
		}

		if (!wanted) {
			// nobody has asked for push on this device, and if the browser is holding a subscription it is
			// left over: storage was cleared, or a sign-out never got as far as removing it. The server
			// would keep sending to it, so it goes now
			active = false;
			await remove(reg);
			return;
		}

		if (deps.permission() !== 'granted') {
			// taken back in the browser's own settings. A subscription cannot be made again without
			// asking, and asking is only allowed from a tap, so the switch goes off, truthfully
			deps.setWanted(false);
			active = false;
			await remove(reg);
			return;
		}

		const { sub } = await ensure(reg, urlBase64ToBytes(env.vapidKey));
		const row = registrationOf(sub, deps.prefs());
		if (!row) throw new Error('the browser gave back a subscription the server would refuse');
		// told every start, because it is one cheap call and it repairs what the server has lost: a row
		// pruned after the push service said the address was gone, or one that was never written
		await deps.register(row);
		active = true;
	}

	return {
		enable,
		disable,
		sync,
		reconcile,
		isActive: () => active && deps.permission() === 'granted',
		coversNudges() {
			if (!deps.wanted() || deps.permission() !== 'granted') return false;
			// until the start-up check has finished, a device that asked for push is taken to be covered,
			// so the page does not say a nudge that the server is about to say as well
			return active || !settled;
		}
	};
}

// ---- what to tell the student ------------------------------------------------------------------

/** The toast for a switch that did not go on. Lowercase, like every toast. */
export function enableFailure(reason: Exclude<EnableResult, { ok: true }>['reason']): string {
	switch (reason) {
		case 'denied':
			return "notifications are blocked for this site, so there is nothing to send to. you can change that in your browser's site settings.";
		case 'no-worker':
			return 'the background helper is not ready yet. reload the page and try again.';
		case 'failed':
			return 'could not turn that on just now. check your connection and try again.';
		default:
			return UNAVAILABLE_NOTE[reason].toLowerCase();
	}
}

/** What the server said to "send me a test". */
export type TestOutcome = { kind: 'sent'; devices: number; delivered: number } | { kind: 'limited' } | { kind: 'error' };

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1000;

/** The server's answer, read strictly: anything that is not exactly what it sends is an error. */
export function parseTestResponse(body: unknown): TestOutcome {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) return { kind: 'error' };
	const { devices, delivered } = body as Record<string, unknown>;
	if (!count(devices) || !count(delivered) || delivered > devices) return { kind: 'error' };
	return { kind: 'sent', devices, delivered };
}

/**
 * What to say about a test. An `error` is not answered with a test from the page instead: the point of
 * asking the server is to learn whether the whole road works, and a substitute that always works
 * would say it does.
 */
export function describeTest(outcome: TestOutcome): string {
	switch (outcome.kind) {
		case 'limited':
			return "that's enough tests for an hour. mom will wait.";
		case 'error':
			return 'could not reach the server just now. check your connection and try again.';
		case 'sent':
			if (outcome.devices === 0) {
				return 'the server has no device of yours on file. switch "also when the app is closed" off and on again.';
			}
			if (outcome.delivered === 0) return 'it left the server, but the push service did not take it. try again in a minute.';
			return outcome.delivered === 1 ? 'sent. look for it in your notifications.' : `sent to ${outcome.delivered} of your devices.`;
	}
}

// ---- "send me a test", asking the server ---------------------------------------------------------

export interface TestRequestDeps {
	/** the nudge function's address, or empty when there is no server */
	url: string;
	anonKey: string;
	token: () => Promise<string | undefined>;
	fetch: typeof fetch;
	timeoutMs: number;
}

/**
 * Asks the server to send this account's devices the test line. It is the only way to learn that
 * the whole road works, from the server through the push service to this phone, so it answers in
 * plain outcomes and never throws: a failure to ask is `error`.
 */
export async function requestServerTest(deps: TestRequestDeps): Promise<TestOutcome> {
	if (!deps.url) return { kind: 'error' };
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
	try {
		const token = await deps.token();
		if (!token) return { kind: 'error' };
		const res = await deps.fetch(deps.url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: deps.anonKey },
			body: JSON.stringify({ test: true }),
			signal: controller.signal
		});
		if (res.status === 429) return { kind: 'limited' };
		if (!res.ok) return { kind: 'error' };
		return parseTestResponse(await res.json());
	} catch {
		return { kind: 'error' };
	} finally {
		clearTimeout(timer);
	}
}
