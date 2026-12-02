/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { build, files, version } from '$service-worker';
import { APP_SHELL, CACHE_PREFIX, cacheName, handlingFor, precacheList } from '$lib/pwa/precache';
import { notificationFromPush, safeTarget } from '$lib/pwa/push-payload';

/**
 * What this does and why it is this small is written up in `$lib/pwa/precache.ts`. In short: it
 * makes the app installable, lets it show notifications, and keeps it opening with no signal,
 * without ever being the reason somebody sees an old version.
 */

const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE = cacheName(version);
const PRECACHE = precacheList(build, files);
const PRECACHED = new Set(PRECACHE);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			// the shell is fetched past the HTTP cache: a stale one would be the whole app, stale
			await cache.add(new Request(APP_SHELL, { cache: 'reload' }));
			await cache.addAll(PRECACHE.filter((p) => p !== APP_SHELL));
			// a new build takes over at once. Safe because pages are network first and the cache it
			// replaces is the one built from the previous deploy, so nothing is mixed
			await sw.skipWaiting();
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
			}
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('fetch', (event) => {
	const how = handlingFor(event.request, sw.location.origin, PRECACHED);
	if (how === 'pass') return;

	if (how === 'navigate') {
		event.respondWith(
			fetch(event.request).catch(async () => {
				const shell = await caches.match(APP_SHELL);
				return shell ?? Response.error();
			})
		);
		return;
	}

	event.respondWith(
		(async () => {
			const cached = await caches.match(event.request);
			return cached ?? fetch(event.request);
		})()
	);
});

/**
 * A push from the server: mom speaking first while the app is closed (`supabase/functions/nudge`).
 * It always shows something, because a browser holds a site to that and takes the permission away
 * from one that does not, so a message that arrives empty or damaged still becomes her plain line.
 * What is made of the payload, and why, is in `$lib/pwa/push-payload.ts`.
 */
sw.addEventListener('push', (event) => {
	const { title, options } = notificationFromPush(event.data, sw.location.origin);
	event.waitUntil(sw.registration.showNotification(title, options));
});

/**
 * A tap on a notification brings the app to the front, on the page the notification was about.
 * Focus an open window if there is one, so it does not pile up tabs, and open one if there is not.
 * Where it goes is always a page of this app, whatever the notification carried (`safeTarget`).
 */
sw.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const target = safeTarget(event.notification.data, sw.location.origin);

	event.waitUntil(
		(async () => {
			const open = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const mine = open.find((c) => new URL(c.url).origin === sw.location.origin);
			if (mine) {
				await mine.focus();
				// a window that is already on the page needs no navigation, and one that is not is
				// taken there. `navigate` only exists on windows this worker controls
				if (mine.url !== target && 'navigate' in mine) await (mine as WindowClient).navigate(target);
				return;
			}
			await sw.clients.openWindow(target);
		})()
	);
});
