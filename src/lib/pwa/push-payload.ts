/**
 * What a push becomes on the screen, and where a tap on it goes.
 *
 * This is the part of background push that runs inside the service worker, with nobody looking, so it
 * is kept small enough to hold in your head and pure enough to test without a browser. It has one
 * rule above the others: **a push always shows something.** Browsers hold a site to that. A push the
 * worker swallows without showing a notification is answered with a generic "this site has been
 * updated in the background", and a site that keeps doing it has its permission taken away. So a
 * message that arrives empty, or damaged, or in a shape from some later version, still gets her
 * plain line on screen rather than silence.
 *
 * The payload comes from our own function over an encrypted channel only that function can write
 * to, so none of this is defence against a stranger. It is defence against a bug on either side, and
 * the one place that matters is the address: whatever the payload says, a tap can only ever open a
 * page of this app.
 */

export const NOTIFICATION_ICON = '/icons/icon-192.png';

export const FALLBACK_TITLE = 'Mom.exe';

/** Said when a push has nothing readable in it. Her voice, and no claim about what it is. */
export const FALLBACK_BODY = 'mom left you something. tap to see.';

export const FALLBACK_URL = '/dashboard';

/** Pushes that carry no tag share this one, so they replace each other instead of piling up. */
export const FALLBACK_TAG = 'momexe';

/** What a nudge is at its longest is about ninety characters. These leave room and stop short of rude. */
export const MAX_TITLE = 60;
export const MAX_BODY = 200;
export const MAX_TAG = 100;
export const MAX_URL = 300;

export interface ShownNotification {
	title: string;
	options: {
		body: string;
		tag: string;
		icon: string;
		data: { url: string };
	};
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A usable piece of text, or null: a string, with something in it, short enough, and nothing that is not text. */
function usable(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	// control characters are never part of a sentence, and one in a tag or an address is never an accident
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(value)) return null;
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > max) return null;
	return trimmed;
}

/**
 * A page of this app, from whatever the payload said, as a path and nothing else.
 *
 * It is resolved the way the browser would resolve it, against our own origin, and kept only if it
 * lands on that origin. That one rule covers every way of pointing elsewhere: a full address, a
 * protocol-relative one (`//host`), a backslash (which browsers read as a slash), `javascript:` and
 * `data:` (whose origin is nothing at all). The scheme is held to ours as well, for the one
 * address whose origin is not nothing: `blob:https://this-site/...` claims this site's origin while
 * being a different kind of address entirely. Anything else falls back to the dashboard.
 */
export function safePath(raw: unknown, origin: string): string {
	const text = usable(raw, MAX_URL);
	if (text === null) return FALLBACK_URL;
	try {
		const base = new URL(origin);
		const resolved = new URL(text, base);
		if (resolved.origin !== base.origin || resolved.protocol !== base.protocol) return FALLBACK_URL;
		return `${resolved.pathname}${resolved.search}${resolved.hash}`;
	} catch {
		return FALLBACK_URL;
	}
}

/** The absolute address a tap opens: always on this origin, whatever the notification carried. */
export function safeTarget(data: unknown, origin: string): string {
	const url = isRecord(data) ? data['url'] : undefined;
	return new URL(safePath(url, origin), origin).href;
}

/**
 * The notification for a payload that has already been parsed, or for nothing at all. Each field is
 * taken on its own merits, so a good body with a bad address keeps the body and loses the address.
 *
 * A body that is missing or unusable is the one thing it will not paper over field by field: with no
 * body the title is not trusted either, and the whole thing is her plain fallback, so what shows is
 * always something she would actually say.
 */
export function notificationFrom(raw: unknown, origin: string): ShownNotification {
	const message = isRecord(raw) ? raw : {};
	const body = usable(message['body'], MAX_BODY);
	if (body === null) {
		return {
			title: FALLBACK_TITLE,
			options: { body: FALLBACK_BODY, tag: FALLBACK_TAG, icon: NOTIFICATION_ICON, data: { url: FALLBACK_URL } }
		};
	}
	return {
		title: usable(message['title'], MAX_TITLE) ?? FALLBACK_TITLE,
		options: {
			body,
			tag: usable(message['tag'], MAX_TAG) ?? FALLBACK_TAG,
			icon: NOTIFICATION_ICON,
			data: { url: safePath(message['url'], origin) }
		}
	};
}

/** The part of a push event's `data` this reads, so a test can hand it anything. */
export interface PushData {
	json(): unknown;
}

/**
 * The service worker's whole job on a push, minus the showing. `json()` throws on a payload that is
 * not JSON, and a push with no payload has no data at all; both come out as the fallback.
 */
export function notificationFromPush(data: PushData | null | undefined, origin: string): ShownNotification {
	let raw: unknown = null;
	try {
		raw = data ? data.json() : null;
	} catch {
		raw = null;
	}
	return notificationFrom(raw, origin);
}
