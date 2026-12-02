import { NUDGE_TEST_LINE, NUDGE_TITLE, type Nudge } from '../engine/nudges';
import { NOTIFICATION_ICON } from '../pwa/push-payload';
import { getSession } from '../auth/session';
import { getStorage } from '../storage';
import { loadPrefs } from '../prefs';
import { LONG_TOAST_MS, toast } from '../stores/toast';
import { createNudgeRuntime, storageLedger, TICK_MS, type Delivery, type NudgeRuntime } from './runtime';
import { startTicker, type TickerEnv } from './ticker';

/**
 * The browser end of nudges: the permission, the notification itself, and the clock. Everything that
 * decides what to say, and when, is in `engine/nudges.ts` and `./runtime.ts`, where it can be tested
 * without a browser. This file is the part that cannot, kept as thin as it can be.
 */

/** What a page can be told about the permission: the browser's three answers, plus "not here". */
export type PermissionState = NotificationPermission | 'unsupported';

export function permissionState(): PermissionState {
	// iPhone and iPad have no Notification at all in an ordinary tab: it appears once the app is
	// added to the home screen. That is a different problem from "blocked", and is told apart
	if (typeof Notification === 'undefined') return 'unsupported';
	return Notification.permission;
}

/**
 * Asks the browser. It has to be called from inside a tap or a click: a page that asks on load is
 * refused outright by most browsers, and the answer is then remembered as a no.
 */
export async function requestPermission(): Promise<PermissionState> {
	if (typeof Notification === 'undefined') return 'unsupported';
	try {
		// older Safari takes a callback and returns nothing; the promise form is everywhere else
		return await new Promise<NotificationPermission>((resolve) => {
			const maybe = Notification.requestPermission(resolve);
			if (maybe && typeof maybe.then === 'function') maybe.then(resolve, () => resolve(Notification.permission));
		});
	} catch {
		return permissionState();
	}
}

/** What a system notification needs: the same shape as a nudge, so a test can be sent as one. */
export type Notice = Pick<Nudge, 'id' | 'title' | 'body' | 'url'>;

/**
 * Shows it through the service worker when there is one, which is what lets a tap bring the app to
 * the front and what phones insist on, and as a plain Notification when there is not, which is the
 * development server. True only when it was actually shown.
 */
export async function showSystemNotification(notice: Notice): Promise<boolean> {
	if (permissionState() !== 'granted') return false;

	const options: NotificationOptions = {
		body: notice.body,
		// the same nudge replaces itself instead of stacking up if it is ever shown twice
		tag: notice.id,
		icon: NOTIFICATION_ICON,
		data: { url: notice.url }
	};

	try {
		const registration = await navigator.serviceWorker?.getRegistration();
		if (registration) {
			await registration.showNotification(notice.title, options);
			return true;
		}
	} catch {
		/* fall through to the plain one */
	}

	try {
		const note = new Notification(notice.title, options);
		note.onclick = () => {
			window.focus();
			note.close();
		};
		return true;
	} catch {
		// Android Chrome refuses the constructor outright, and says so by throwing
		return false;
	}
}

const TEST_NOTICE: Notice = { id: 'momexe-test', title: NUDGE_TITLE, body: NUDGE_TEST_LINE, url: '/settings' };

/**
 * "send me a test": the real path, with a line that says it is a test. A notification when those are
 * allowed, so they see exactly what a nudge looks like when the app is not in front of them, and a
 * toast when they are not, so the button always does something.
 */
export async function sendTestNudge(): Promise<Delivery> {
	if (await showSystemNotification(TEST_NOTICE)) return 'system';
	toast(TEST_NOTICE.body, 'nudge', LONG_TOAST_MS);
	return 'toast';
}

// ---- the clock --------------------------------------------------------------------------------

let runtime: NudgeRuntime | null = null;

function ledgerStore(): Storage | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}

function pageEnv(): TickerEnv {
	return {
		setTimeout: (fn, ms) => window.setTimeout(fn, ms),
		clearTimeout: (h) => window.clearTimeout(h as number),
		setInterval: (fn, ms) => window.setInterval(fn, ms),
		clearInterval: (h) => window.clearInterval(h as number),
		onReturn(cb) {
			const onVisibility = () => {
				if (document.visibilityState === 'visible') cb();
			};
			document.addEventListener('visibilitychange', onVisibility);
			// a window can come back to the front without the tab having been hidden at all
			window.addEventListener('focus', cb);
			return () => {
				document.removeEventListener('visibilitychange', onVisibility);
				window.removeEventListener('focus', cb);
			};
		}
	};
}

/**
 * Starts the scheduler, once, for the life of the page. It reads nothing and says nothing unless
 * somebody is signed in and has switched a kind of nudge on, so starting it for everyone is free.
 * `standDown` says when somebody else is saying this device's nudges (the server, once background
 * push is on), and the page keeps quiet for as long as it says so. Gives back the way to stop it.
 */
export function startNudges(standDown?: () => boolean): () => void {
	if (typeof window === 'undefined') return () => undefined;
	// a second start (hot reload, a layout that mounts twice) must not run two clocks
	if (runtime) return () => undefined;

	const current = createNudgeRuntime({
		source: () => getStorage(),
		userId: () => getSession()?.userId ?? null,
		prefs: () => loadPrefs().nudges,
		ledger: storageLedger(ledgerStore()),
		visible: () => document.visibilityState === 'visible',
		focused: () => document.hasFocus(),
		canNotify: () => permissionState() === 'granted',
		standDown,
		deliver: async (nudge: Nudge, how: Delivery) => {
			if (how === 'toast') {
				toast(nudge.body, 'nudge', LONG_TOAST_MS);
				return true;
			}
			return showSystemNotification(nudge);
		}
	});
	runtime = current;

	const stop = startTicker(() => current.tick(), TICK_MS, pageEnv());
	return () => {
		stop();
		if (runtime === current) runtime = null;
	};
}

/** Something the student just did may have changed the answer (a meal logged, a block marked). */
export function invalidateNudges(): void {
	runtime?.invalidate();
}

/**
 * Looks now rather than at the next minute. For the moment somebody switches a kind on: if
 * something is already due they should hear about it then, not a minute later, or it looks broken.
 */
export function nudgeNow(): void {
	void runtime?.tick().catch(() => undefined);
}
