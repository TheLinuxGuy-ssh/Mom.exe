import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NUDGE_TEST_LINE, NUDGE_TITLE, dueNudges, type NudgeInput } from '../engine/nudges';
import { FALLBACK_TAG, notificationFrom, safePath } from '../pwa/push-payload';
import { messageFor } from '../../../supabase/functions/nudge/run';

/**
 * The two halves of background push never run in the same place: the function builds a message on
 * the server, and the service worker reads it in a browser. These tests hold them to each other, so
 * that a change to one cannot quietly make the other show her plain fallback line, or nothing, for
 * every nudge she ever sends.
 */

const ORIGIN = 'https://mom.example';
const root = resolve(__dirname, '../../..');

const input = (over: Partial<NudgeInput> = {}): NudgeInput => ({
	date: '2026-03-10',
	minutes: 14 * 60 + 10,
	profile: { target_bed: '23:30', target_wake: '07:00', mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' } },
	blocks: [],
	marked: [],
	meals: null,
	prefs: { meals: true, bedtime: true },
	sent: [],
	...over
});

describe('a nudge, from the server to the screen', () => {
	it('arrives as the same words, tag and page it was made with', () => {
		const [nudge] = dueNudges(input());
		expect(nudge, 'the fixture should have a meal due').toBeDefined();
		const wire = JSON.parse(JSON.stringify(messageFor(nudge!)));
		const shown = notificationFrom(wire, ORIGIN);
		expect(shown.title).toBe(nudge!.title);
		expect(shown.options.body).toBe(nudge!.body);
		expect(shown.options.tag).toBe(nudge!.id);
		expect(shown.options.data.url).toBe(nudge!.url);
	});

	it('does so for every nudge she has, not just the first', () => {
		const days = ['2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15', '2026-03-16'];
		const seen = new Set<string>();
		for (const date of days) {
			for (const minutes of [9 * 60 + 5, 14 * 60 + 10, 21 * 60 + 10, 22 * 60 + 50]) {
				for (const nudge of dueNudges(input({ date, minutes }))) {
					const shown = notificationFrom(JSON.parse(JSON.stringify(messageFor(nudge))), ORIGIN);
					expect(shown.options.body, nudge.id).toBe(nudge.body);
					expect(shown.options.tag, nudge.id).toBe(nudge.id);
					expect(shown.options.tag, nudge.id).not.toBe(FALLBACK_TAG);
					seen.add(nudge.id);
				}
			}
		}
		// the sweep reached more than one kind of nudge, or it proves less than it looks
		expect([...seen].some((id) => id.includes(':meal:'))).toBe(true);
		expect([...seen].some((id) => id.includes('wind_down'))).toBe(true);
	});

	it('keeps every page a nudge points at, because they all fit the length limits and are our own', () => {
		for (const nudge of dueNudges(input())) {
			expect(safePath(nudge.url, ORIGIN)).toBe(nudge.url);
		}
	});

	it('shows the test line the server sends, as itself', () => {
		// `sendTest` builds this message inline; this is its shape, and what the settings page expects to see
		const wire = { title: NUDGE_TITLE, body: NUDGE_TEST_LINE, url: '/settings', tag: 'test' };
		const shown = notificationFrom(wire, ORIGIN);
		expect(shown.options.body).toBe(NUDGE_TEST_LINE);
		expect(shown.options.data.url).toBe('/settings');
		expect(shown.title).toBe(NUDGE_TITLE);
	});

	it('is what the function really sends for a test: the same line, to the same page', () => {
		const source = readFileSync(resolve(root, 'supabase/functions/nudge/run.ts'), 'utf8');
		expect(source).toMatch(/title: NUDGE_TITLE, body: NUDGE_TEST_LINE, url: '\/settings', tag: 'test'/);
	});
});

describe('the pieces that have to agree by name', () => {
	const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

	it('has the function under the name the app calls and the schedule uses', () => {
		expect(existsSync(resolve(root, 'supabase/functions/nudge/index.ts'))).toBe(true);
		expect(read('src/lib/pwa/push-browser.ts')).toContain('/functions/v1/nudge');
		expect(read('supabase/cron/nudge.sql.example')).toContain('/functions/v1/nudge');
	});

	it('has the schedule send the header the function reads, once a minute', () => {
		const cron = read('supabase/cron/nudge.sql.example');
		const index = read('supabase/functions/nudge/index.ts');
		const header = /headers\.get\('([^']+)'\)/.exec(index)?.[1];
		expect(header).toBe('x-nudge-secret');
		expect(cron).toContain(`'${header}'`);
		expect(cron).toMatch(/cron\.schedule\(\s*'mom-exe-nudge',\s*'\* \* \* \* \*'/);
	});

	it('keeps a real secret out of the schedule: only placeholders are committed', () => {
		const cron = read('supabase/cron/nudge.sql.example');
		expect(cron).toContain('<NUDGE_SECRET>');
		expect(cron).toContain('<project-ref>');
		// the job itself reads the secret from the vault, so it never sits in the readable job table
		expect(cron).toContain('vault.decrypted_secrets');
		expect(cron).not.toMatch(/x-nudge-secret',\s*'(?!<)/);
	});

	it('cleans the log on the same terms the migration describes', () => {
		const cron = read('supabase/cron/nudge.sql.example');
		const migration = read('supabase/migrations/0007_push.sql');
		expect(cron).toContain("delete from public.nudge_log where created_at < now() - interval '14 days'");
		expect(migration).toContain("delete from nudge_log where created_at < now() - interval '14 days'");
	});

	it('documents the public key where the app reads it, and the secrets where the function does', () => {
		const env = read('.env.example');
		expect(read('src/lib/pwa/push-browser.ts')).toContain('VITE_VAPID_PUBLIC_KEY');
		expect(env).toMatch(/^VITE_VAPID_PUBLIC_KEY=$/m);
		const index = read('supabase/functions/nudge/index.ts');
		for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'NUDGE_SECRET', 'NUDGES']) {
			expect(index, name).toContain(name);
			expect(env, name).toContain(name);
		}
		// the private half must never be given a name the app's build would inline
		expect(env).not.toMatch(/VITE_VAPID_PRIVATE/);
		expect(read('src/lib/pwa/push-browser.ts')).not.toMatch(/VAPID_PRIVATE/);
	});
});
