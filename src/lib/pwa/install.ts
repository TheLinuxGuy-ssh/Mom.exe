import { writable } from 'svelte/store';

/**
 * Whether, and how, this browser can put the app on a home screen.
 *
 * Installing matters here for a reason beyond looks: on iPhone and iPad a web page can only show
 * notifications at all once it has been added to the home screen, so "install it" is the first step
 * of "let mom reach you", not a nicety.
 */

export type InstallMode =
	/** already running as an installed app */
	| 'installed'
	/** this browser offers a one-tap install, and it is waiting */
	| 'prompt'
	/** iOS and iPadOS: no prompt exists, so it has to be explained */
	| 'ios'
	/** anything else: the browser's own menu has an install or add to home screen entry */
	| 'manual';

export interface InstallEnv {
	standalone: boolean;
	canPrompt: boolean;
	userAgent: string;
	/** `navigator.platform`, which is how an iPad that asks for the desktop site gives itself away */
	platform?: string;
	maxTouchPoints?: number;
}

export function isIos(env: Pick<InstallEnv, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
	if (/iPhone|iPad|iPod/i.test(env.userAgent)) return true;
	// iPadOS 13 and later reports itself as a Mac. A Mac with a touch screen is an iPad.
	return env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1;
}

export function installMode(env: InstallEnv): InstallMode {
	if (env.standalone) return 'installed';
	if (env.canPrompt) return 'prompt';
	if (isIos(env)) return 'ios';
	return 'manual';
}

/** The event Chromium fires when it would offer an install. It is not in the DOM typings. */
interface BeforeInstallPromptEvent extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;

export const installState = writable<{ mode: InstallMode }>({ mode: 'manual' });

/** Whether this page is running as an installed app, from the home screen, rather than in a browser tab. */
export function isStandalone(): boolean {
	return (
		(typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) ||
		(navigator as unknown as { standalone?: boolean }).standalone === true
	);
}

function currentMode(): InstallMode {
	return installMode({
		standalone: isStandalone(),
		canPrompt: deferred !== null,
		userAgent: navigator.userAgent,
		platform: navigator.platform,
		maxTouchPoints: navigator.maxTouchPoints
	});
}

/**
 * Starts listening. The browser fires `beforeinstallprompt` once, early, and only to a page that is
 * already listening, so this runs when the app starts rather than when the settings page opens.
 */
export function watchInstall(): () => void {
	if (typeof window === 'undefined') return () => undefined;

	const refresh = () => installState.set({ mode: currentMode() });
	const onPrompt = (e: Event) => {
		// keep it for a button. Left alone, the browser shows its own mini bar at a moment of its choosing
		e.preventDefault();
		deferred = e as BeforeInstallPromptEvent;
		refresh();
	};
	const onInstalled = () => {
		deferred = null;
		refresh();
	};

	window.addEventListener('beforeinstallprompt', onPrompt);
	window.addEventListener('appinstalled', onInstalled);
	const media = typeof matchMedia === 'function' ? matchMedia('(display-mode: standalone)') : null;
	media?.addEventListener?.('change', refresh);
	refresh();

	return () => {
		window.removeEventListener('beforeinstallprompt', onPrompt);
		window.removeEventListener('appinstalled', onInstalled);
		media?.removeEventListener?.('change', refresh);
	};
}

/** Shows the browser's install prompt, from a tap. Resolves to what they chose, or 'unavailable'. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
	if (!deferred) return 'unavailable';
	const event = deferred;
	// the event is single use: once prompted, a new one only arrives if they dismissed it
	deferred = null;
	try {
		await event.prompt();
		const { outcome } = await event.userChoice;
		return outcome;
	} catch {
		return 'unavailable';
	} finally {
		installState.set({ mode: currentMode() });
	}
}
