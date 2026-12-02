import { getSession, isHosted } from '../auth/session';
import { getAuthToken, getSupabase } from '../auth/supabase';
import { loadPrefs, updatePush } from '../prefs';
import { permissionState, requestPermission } from '../nudges/browser';
import { isIos, isStandalone } from './install';
import {
	createPush,
	requestServerTest,
	unavailable,
	type PushController,
	type PushDeps,
	type PushEnv,
	type PushRegistrationLike,
	type Registration,
	type TestOutcome,
	type Unavailable
} from './push';

/**
 * The browser end of background push: the real service worker, the real permission, the real
 * database. Every decision is in `./push.ts`, where it is tested with fakes. This file is the part
 * that cannot be, kept to little more than naming the browser's own things.
 */

/** How long to wait for the service worker. Where there is none, waiting would be forever. */
const WORKER_WAIT_MS = 5_000;
/** How long signing out waits for push to be taken down before it goes ahead without. */
const SIGN_OUT_WAIT_MS = 4_000;
/** How long "send me a test" waits for the server. */
const TEST_WAIT_MS = 20_000;

function wait<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	const clock = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), ms);
	});
	return Promise.race([work, clock]).finally(() => clearTimeout(timer));
}

function environment(): PushEnv {
	const session = getSession();
	const account: PushEnv['account'] = !isHosted() || session?.mode === 'local' ? 'local' : session?.mode === 'supabase' ? 'hosted' : 'none';
	return {
		account,
		production: Boolean(import.meta.env.PROD),
		secure: typeof window !== 'undefined' && window.isSecureContext,
		hasServiceWorker: 'serviceWorker' in navigator,
		hasPushManager: 'PushManager' in window,
		hasNotification: typeof Notification !== 'undefined',
		standalone: isStandalone(),
		ios: isIos({ userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }),
		vapidKey: import.meta.env.VITE_VAPID_PUBLIC_KEY ?? ''
	};
}

/** The worker's registration once it is ready, or null: there is none (development), or it is not up in time. */
async function registration(): Promise<PushRegistrationLike | null> {
	if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
	try {
		// asking for `ready` when nothing is registered never answers, so look first
		if (!(await navigator.serviceWorker.getRegistration())) return null;
		return await wait<ServiceWorkerRegistration | null>(navigator.serviceWorker.ready, WORKER_WAIT_MS, null);
	} catch {
		return null;
	}
}

async function register(row: Registration): Promise<void> {
	const supabase = getSupabase();
	if (!supabase) throw new Error('supabase not configured');
	const { error } = await supabase.rpc('register_push_subscription', {
		p_endpoint: row.endpoint,
		p_p256dh: row.p256dh,
		p_auth: row.auth,
		p_prefs: row.prefs
	});
	if (error) throw new Error(error.message);
}

async function unregister(endpoint: string): Promise<void> {
	const supabase = getSupabase();
	if (!supabase) throw new Error('supabase not configured');
	// the table's own policy lets a student delete their own rows and nobody else's
	const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
	if (error) throw new Error(error.message);
}

const deps: PushDeps = {
	env: environment,
	permission: permissionState,
	requestPermission,
	registration,
	register,
	unregister,
	wanted: () => loadPrefs().push,
	setWanted: (on) => void updatePush(on),
	prefs: () => loadPrefs().nudges,
	warn: (message, error) => console.warn(`[mom-exe] ${message}`, error instanceof Error ? error.message : (error ?? ''))
};

let controller: PushController | null = null;

/** Made on first use, not on import, so that nothing here touches the browser until something asks. */
export function getPush(): PushController {
	return (controller ??= createPush(deps));
}

/** Why push cannot go on here, or null when it can. */
export function pushUnavailable(): Unavailable | null {
	return unavailable(environment());
}

let last: { who: string; run: Promise<void> } | null = null;

/**
 * Checks push against what the browser and the server hold, once for each account that has used this
 * page. Called when the app starts, and again on the dashboard, because signing in does not reload
 * the page and the account may have changed since the first check.
 */
export function reconcilePush(): Promise<void> {
	const who = getSession()?.userId ?? '';
	if (last && last.who === who) return last.run;
	const run = getPush().reconcile();
	last = { who, run };
	return run;
}

/** For the nudge scheduler: true while the server is saying this device's nudges and the page should not. */
export function pushCoversNudges(): boolean {
	return getPush().coversNudges();
}

/**
 * Takes this device off push, for signing out and for wiping an account. It has to happen before the
 * session goes, because telling the server needs it, and it must not hold up the sign-out: after a
 * few seconds it is left to finish in the background, and the device is silent either way.
 */
export async function disablePush(): Promise<void> {
	// recorded at once, not when the queue gets to it, so a sign-out that does not wait still leaves it off
	updatePush(false);
	await wait(getPush().disable(), SIGN_OUT_WAIT_MS, undefined);
	last = null;
}

/** "send me a test", through the server and the push service, to this account's devices. */
export function serverTest(): Promise<TestOutcome> {
	const url = import.meta.env.VITE_SUPABASE_URL;
	return requestServerTest({
		url: url ? `${url}/functions/v1/nudge` : '',
		anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
		token: getAuthToken,
		fetch: (input, init) => fetch(input, init),
		timeoutMs: TEST_WAIT_MS
	});
}
