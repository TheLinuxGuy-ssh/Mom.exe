/**
 * When the scheduler looks: shortly after the app opens, then once a minute, and at once whenever the
 * student comes back to it.
 *
 * Coming back is the moment that matters most. A tab in the background has its timers slowed to about
 * one a minute by the browser, and a phone may freeze it altogether, so a nudge that came due while
 * they were away is found the instant they return rather than at the next lucky tick.
 *
 * The clock and the page are handed in, so this runs in a test with fake ones.
 */

/** Long enough for the app to finish loading first, short enough that opening it feels alive. */
export const FIRST_TICK_MS = 5_000;

export interface TickerEnv {
	setTimeout: (fn: () => void, ms: number) => unknown;
	clearTimeout: (handle: unknown) => void;
	setInterval: (fn: () => void, ms: number) => unknown;
	clearInterval: (handle: unknown) => void;
	/** calls back each time the student returns to the page; gives back the way to stop listening */
	onReturn: (cb: () => void) => () => void;
}

/** Starts looking, and gives back the way to stop. */
export function startTicker(tick: () => Promise<unknown>, every: number, env: TickerEnv, firstAfter = FIRST_TICK_MS): () => void {
	let stopped = false;

	const look = () => {
		// a callback that was already queued when it was stopped must not run after it
		if (stopped) return;
		// a failure here is the next look's problem: it must neither stop the loop nor surface as an
		// unhandled rejection, which a page reports as an error
		tick().catch(() => undefined);
	};

	const first = env.setTimeout(look, firstAfter);
	const loop = env.setInterval(look, every);
	const off = env.onReturn(look);

	return () => {
		stopped = true;
		env.clearTimeout(first);
		env.clearInterval(loop);
		off();
	};
}
