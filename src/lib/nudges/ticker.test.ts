import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_TICK_MS, startTicker, type TickerEnv } from './ticker';

/** The page, as far as the ticker can tell: it can be returned to, and listeners come and go. */
function page() {
	const listeners = new Set<() => void>();
	const env: TickerEnv = {
		// looked up when called, so the fake clock a test installs is the one used
		setTimeout: (fn, ms) => setTimeout(fn, ms),
		clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
		setInterval: (fn, ms) => setInterval(fn, ms),
		clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
		onReturn: (cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		}
	};
	return { env, listeners, comeBack: () => [...listeners].forEach((cb) => cb()) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const EVERY = 60_000;

describe('startTicker', () => {
	it('does not look while the app is still loading', () => {
		const tick = vi.fn(async () => null);
		startTicker(tick, EVERY, page().env);
		expect(tick).not.toHaveBeenCalled();
		vi.advanceTimersByTime(FIRST_TICK_MS - 1);
		expect(tick).not.toHaveBeenCalled();
	});

	it('looks shortly after the app opens, then every interval', () => {
		const tick = vi.fn(async () => null);
		startTicker(tick, EVERY, page().env);
		vi.advanceTimersByTime(FIRST_TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(EVERY - FIRST_TICK_MS);
		expect(tick).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(EVERY * 3);
		expect(tick).toHaveBeenCalledTimes(5);
	});

	it('looks at once when the student comes back, without waiting for the next interval', () => {
		const tick = vi.fn(async () => null);
		const p = page();
		startTicker(tick, EVERY, p.env);
		vi.advanceTimersByTime(FIRST_TICK_MS);
		tick.mockClear();
		p.comeBack();
		expect(tick).toHaveBeenCalledTimes(1);
	});

	it('survives a look that fails, and keeps looking', async () => {
		// a plain function, not a spy: a spy attaches a handler of its own to the promise it returns,
		// which would hide exactly the rejection this is looking for
		let looks = 0;
		const tick = async () => {
			looks++;
			throw new Error('offline');
		};
		// the runner reports an unhandled rejection as a failure of its own, so listen for it here and
		// swallow it: what is being asked is whether one escaped, not whether the run survives it
		const escaped: unknown[] = [];
		const listener = (reason: unknown) => void escaped.push(reason);
		const others = process.listeners('unhandledRejection');
		process.removeAllListeners('unhandledRejection');
		process.on('unhandledRejection', listener);
		try {
			startTicker(tick, EVERY, page().env);
			vi.advanceTimersByTime(FIRST_TICK_MS + EVERY * 2);
			expect(looks).toBe(3);
			// the event is raised after the microtasks drain, on a real turn of the loop
			vi.useRealTimers();
			await new Promise((resolve) => setImmediate(resolve));
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', listener);
			for (const l of others) process.on('unhandledRejection', l);
		}
	});

	it('stops cleanly: no more intervals, and no listener left on the page', () => {
		const tick = vi.fn(async () => null);
		const p = page();
		const stop = startTicker(tick, EVERY, p.env);
		vi.advanceTimersByTime(FIRST_TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		stop();
		expect(p.listeners.size).toBe(0);
		vi.advanceTimersByTime(EVERY * 10);
		expect(tick).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('cancels the first look when stopped before it happens', () => {
		const tick = vi.fn(async () => null);
		const stop = startTicker(tick, EVERY, page().env);
		stop();
		// nothing is left scheduled, not merely nothing that does anything when it fires
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(EVERY * 2);
		expect(tick).not.toHaveBeenCalled();
	});

	it('ignores a look that was already on its way when it was stopped', () => {
		const tick = vi.fn(async () => null);
		// a browser can deliver an event that was already queued when the listener was removed
		let late: (() => void) | undefined;
		const env: TickerEnv = {
			...page().env,
			onReturn: (cb) => {
				late = cb;
				return () => undefined;
			}
		};
		const stop = startTicker(tick, EVERY, env);
		stop();
		late?.();
		expect(tick).not.toHaveBeenCalled();
	});
});
