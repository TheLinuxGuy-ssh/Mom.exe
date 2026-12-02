import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { LONG_TOAST_MS, TOAST_MS, toast, toastStore } from './toast';

describe('toast', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		// drain whatever a test left showing, so the next one starts from nothing
		vi.runAllTimers();
		vi.useRealTimers();
	});

	it('goes away after the short default', () => {
		toast('saved');
		expect(get(toastStore)).toEqual({ show: true, msg: 'saved', kind: 'ok' });
		vi.advanceTimersByTime(TOAST_MS - 1);
		expect(get(toastStore).show).toBe(true);
		vi.advanceTimersByTime(1);
		expect(get(toastStore).show).toBe(false);
	});

	it('stays up as long as a longer line asks for, and no longer', () => {
		toast('a whole sentence that takes a few seconds to read', 'warn', LONG_TOAST_MS);
		vi.advanceTimersByTime(TOAST_MS + 1);
		expect(get(toastStore).show).toBe(true);
		vi.advanceTimersByTime(LONG_TOAST_MS - TOAST_MS - 1);
		expect(get(toastStore).show).toBe(false);
	});

	it('carries the kind it was given, so a nudge is not drawn as a success or a warning', () => {
		toast('dinner closes at 21:30', 'nudge', LONG_TOAST_MS);
		expect(get(toastStore)).toEqual({ show: true, msg: 'dinner closes at 21:30', kind: 'nudge' });
		vi.advanceTimersByTime(LONG_TOAST_MS);
		// and it is gone, back to the quiet default, not left holding a nudge's colour
		expect(get(toastStore)).toEqual({ show: false, msg: '', kind: 'ok' });
	});

	it('is a longer wait than the default, or the argument would not be worth having', () => {
		expect(LONG_TOAST_MS).toBeGreaterThan(TOAST_MS);
	});

	it('lets a newer toast take over the older one and its timer', () => {
		toast('first', 'ok', LONG_TOAST_MS);
		vi.advanceTimersByTime(1000);
		toast('second');
		expect(get(toastStore).msg).toBe('second');
		// the first toast's seven seconds must not outlive the second's: only the newest timer counts
		vi.advanceTimersByTime(TOAST_MS);
		expect(get(toastStore).show).toBe(false);
	});
});
