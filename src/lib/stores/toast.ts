import { writable } from 'svelte/store';

/**
 * `ok` is something that worked, `warn` something that did not, and `nudge` is her speaking first:
 * neither of the others, so it gets its own colour and a bell rather than a tick or a warning.
 */
export type ToastKind = 'ok' | 'warn' | 'nudge';

export interface ToastState {
	show: boolean;
	msg: string;
	kind: ToastKind;
}

const store = writable<ToastState>({ show: false, msg: '', kind: 'ok' });

let timer: ReturnType<typeof setTimeout> | undefined;

/** How long a short toast stays up. */
export const TOAST_MS = 2600;

/** For a whole sentence in her voice, which takes a few seconds to read rather than glance at. */
export const LONG_TOAST_MS = 7000;

/**
 * `ms` is for a line that needs reading rather than glancing at: a sentence in her voice takes longer
 * than "saved", and a toast that vanishes before it can be read has said nothing.
 */
export function toast(msg: string, kind: ToastKind = 'ok', ms = TOAST_MS): void {
	store.set({ show: true, msg, kind });
	if (timer) clearTimeout(timer);
	timer = setTimeout(() => store.set({ show: false, msg: '', kind: 'ok' }), ms);
}

export const toastStore = store;
