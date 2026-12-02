import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPushEndpoint, toBase64Url } from '../../../supabase/functions/_shared/webpush';
import { newReceiver } from './support';

/**
 * Migration 0007, read as text.
 *
 * There is no database to run it against here, so what can be held is what it must never stop
 * saying: who can read and write what, and that the address check in the table is the one the
 * sender applies. A line that quietly widens either is what these exist to catch.
 */

const raw = readFileSync(resolve(import.meta.dirname, '../../../supabase/migrations/0007_push.sql'), 'utf8');
/** the SQL with its comments taken out, so a sentence about a policy is not read as one */
const sql = raw.replace(/--.*$/gm, '');

function between(from: RegExp, to: RegExp): string {
	const start = sql.search(from);
	expect(start, `${from} is in the migration`).toBeGreaterThanOrEqual(0);
	const rest = sql.slice(start);
	const end = rest.slice(1).search(to);
	return end < 0 ? rest : rest.slice(0, end + 1);
}

describe('the address check in push_subscriptions', () => {
	const pattern = /endpoint ~ '([^']+)'/.exec(sql)?.[1];
	const accepts = (url: string) => new RegExp(pattern!).test(url);

	const GOOD = [
		'https://fcm.googleapis.com/fcm/send/dXNlcg:APA91bH',
		'https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB',
		'https://push.services.mozilla.com/wpush/v1/abc',
		'https://wns2-par02p.notify.windows.com/w/?token=abc',
		'https://web.push.apple.com/QAbcDef'
	];
	const BAD = [
		'http://fcm.googleapis.com/fcm/send/abc',
		'https://fcm.googleapis.com.evil.example/fcm/send/abc',
		'https://evil.example/fcm.googleapis.com/',
		'https://fcm.googleapis.com@evil.example/fcm/send/abc',
		'https://user:pw@fcm.googleapis.com/fcm/send/abc',
		'https://fcm.googleapis.com:8443/fcm/send/abc',
		'https://evilpush.services.mozilla.com.evil.example/x',
		'https://notify.windows.com.evil.example/x',
		'https://xnotify.windows.com/x',
		'https://169.254.169.254/latest/meta-data/',
		'https://localhost/x',
		'https://[::1]/x',
		'ftp://fcm.googleapis.com/x',
		'//fcm.googleapis.com/x',
		'javascript:alert(1)',
		'',
		' https://fcm.googleapis.com/x'
	];

	it('is in the migration', () => {
		expect(pattern).toBeTruthy();
	});

	it('takes every real push service', () => {
		for (const url of GOOD) expect(accepts(url), url).toBe(true);
	});

	it('takes nothing else, and no trick that makes an address look like one', () => {
		for (const url of BAD) expect(accepts(url), url).toBe(false);
	});

	it('is never looser than the sender: a stored address is always one it will send to', () => {
		for (const url of [...GOOD, ...BAD]) {
			if (accepts(url)) expect(isPushEndpoint(url), url).toBe(true);
		}
		// and the same for every real service, so the table does not refuse what the sender accepts
		for (const url of GOOD) expect(isPushEndpoint(url), url).toBe(true);
	});

	it('is anchored at both ends of what it decides: scheme first, and a slash straight after the host', () => {
		expect(pattern!.startsWith('^https://')).toBe(true);
		expect(pattern!.endsWith(')/')).toBe(true);
	});

	it('bounds the length', () => {
		expect(sql).toMatch(/length\s*\(endpoint\)\s*<=\s*2048/);
	});
});

describe('the key check in push_subscriptions', () => {
	const p256dh = new RegExp(/p256dh ~ '([^']+)'/.exec(sql)![1]!);
	const authSecret = new RegExp(/auth_secret ~ '([^']+)'/.exec(sql)![1]!);

	it('takes the keys a browser really hands over', async () => {
		for (let i = 0; i < 5; i++) {
			const sub = (await newReceiver()).subscription();
			expect(sub.p256dh).toMatch(p256dh);
			expect(sub.auth).toMatch(authSecret);
		}
	});

	it('takes neither something longer, nor padding, nor the wrong alphabet', () => {
		const ok = toBase64Url(new Uint8Array(65).fill(7));
		expect(ok).toMatch(p256dh);
		expect(ok + '=').not.toMatch(p256dh);
		expect(ok.replace(/.$/, '+')).not.toMatch(p256dh);
		expect('A'.repeat(90)).not.toMatch(p256dh);
		expect('A'.repeat(40)).not.toMatch(p256dh);
		expect('A'.repeat(21)).not.toMatch(authSecret);
		expect('A'.repeat(40)).not.toMatch(authSecret);
	});
});

describe('who can do what', () => {
	it('turns row level security on for both tables', () => {
		expect(sql).toMatch(/alter table push_subscriptions enable row level security/i);
		expect(sql).toMatch(/alter table nudge_log enable row level security/i);
	});

	it('lets an owner read and delete their devices, and nothing more', () => {
		const policies = [...sql.matchAll(/create policy\s+"[^"]+"\s+on\s+(\w+)\s+for\s+(\w+)/gi)].map((m) => `${m[1]} ${m[2]!.toLowerCase()}`);
		expect(policies.sort()).toEqual(['push_subscriptions delete', 'push_subscriptions select']);
		for (const m of sql.matchAll(/create policy[^;]*;/gi)) expect(m[0]).toMatch(/auth\.uid \(\) = user_id/);
	});

	it('gives the send log no policy at all, and no grant to a client', () => {
		expect(sql).not.toMatch(/create policy[^;]*\bnudge_log\b/i);
		expect(sql).toMatch(/revoke all on nudge_log from anon, authenticated/i);
	});

	it('grants a signed-in client select and delete on devices, not insert or update', () => {
		expect(sql).toMatch(/revoke all on push_subscriptions from anon, authenticated/i);
		const grants = [...sql.matchAll(/grant\s+([^;]*?)\s+on\s+push_subscriptions\s+to\s+([^;]+);/gi)];
		expect(grants.map((g) => `${g[1]!.toLowerCase().replace(/\s+/g, ' ')} -> ${g[2]}`)).toEqual(['select, delete -> authenticated']);
	});

	describe('register_push_subscription', () => {
		const fn = between(/create or replace function public\.register_push_subscription/i, /revoke all on function/i);

		it('runs as its owner with nothing on its search path, so a lookalike table cannot be slipped in', () => {
			expect(fn).toMatch(/security definer/i);
			expect(fn).toMatch(/set search_path = ''/i);
		});

		it('refuses a caller who is not signed in', () => {
			expect(fn).toMatch(/auth\.uid \(\) is null/i);
			expect(fn).toMatch(/raise exception/i);
		});

		it('always writes the caller as the owner, never a user id it was handed', () => {
			expect(fn).not.toMatch(/p_user/i);
			expect(fn).toMatch(/values \(auth\.uid \(\)/i);
			expect(fn).toMatch(/user_id = excluded\.user_id/i);
		});

		it('keeps a person to their ten newest devices', () => {
			expect(fn).toMatch(/order by updated_at desc, id\s+offset 10\b/i);
			expect(fn).toMatch(/where user_id = auth\.uid \(\)/i);
		});

		it('can be called by a signed-in user and not by a signed-out one', () => {
			expect(sql).toMatch(/revoke all on function public\.register_push_subscription \(text, text, text, jsonb\) from public, anon;/i);
			expect(sql).toMatch(/grant execute on function public\.register_push_subscription \(text, text, text, jsonb\) to authenticated;/i);
			expect(sql).not.toMatch(/grant execute[^;]*\bto\b[^;]*\b(anon|public)\b/i);
		});
	});
});

describe('what keeps a nudge from being sent twice', () => {
	it('has one row per person, day and nudge', () => {
		expect(between(/create table if not exists nudge_log/i, /create index/i)).toMatch(/unique \(user_id, local_date, nudge_id\)/);
	});

	it('goes when the person does', () => {
		expect(between(/create table if not exists nudge_log/i, /create index/i)).toMatch(/references auth\.users \(id\) on delete cascade/);
		expect(between(/create table if not exists push_subscriptions/i, /create index/i)).toMatch(/references auth\.users \(id\) on delete cascade/);
	});

	it('has one row per browser', () => {
		expect(sql).toMatch(/constraint push_subscriptions_endpoint_key unique \(endpoint\)/);
	});
});
