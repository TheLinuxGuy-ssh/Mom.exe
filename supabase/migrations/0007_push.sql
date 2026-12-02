-- Mom.exe — background push
--
-- Two tables and one function, for the `nudge` edge function, which says a few words while the app
-- is closed (a meal window about to shut, the start of the evening) and nothing else.
--
--   push_subscriptions  where to send a browser's notifications, and what that device asked to hear
--   nudge_log           what has been sent already, so two overlapping runs cannot send it twice
--
-- Run this in the Supabase SQL editor (or `supabase db push`) after 0006_anonymous_usage.sql.
-- Safe to run more than once.
--
-- Nothing here is readable by anyone but its owner, and nothing is writable by a client except
-- through `register_push_subscription` below. That is deliberate: a subscription is an address the
-- server will POST to, so what may be stored there is checked in the database as well as in the
-- function. The function refuses any address that is not a browser vendor's push service; this
-- check is the same list, so a row that could never be sent to is never stored.

create table if not exists push_subscriptions (
	id uuid primary key default gen_random_uuid (),
	user_id uuid not null references auth.users (id) on delete cascade,
	-- where the push service takes a message for this browser, and the two keys that seal it
	endpoint text not null,
	p256dh text not null,
	auth_secret text not null,
	-- what this device asked to hear, as the settings page sets it: {"meals": true, "bedtime": false}
	prefs jsonb not null default '{"meals":false,"bedtime":false}'::jsonb,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),

	-- one row per browser. A browser that moves to another account moves its row (see the function)
	constraint push_subscriptions_endpoint_key unique (endpoint),

	-- the push services of Chrome and the browsers built on it (fcm.googleapis.com), Firefox, the
	-- Windows notification service and Safari. Nothing else, no port, no credentials in the address.
	-- Mirrors `isPushEndpoint` in supabase/functions/_shared/webpush.ts; a test holds the two together.
	constraint push_subscriptions_endpoint_check check (
		length(endpoint) <= 2048
		and endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|web\.push\.apple\.com)/'
	),

	-- a P-256 public key is 65 bytes and the auth secret is 16, as unpadded base64url
	constraint push_subscriptions_keys_check check (
		p256dh ~ '^[A-Za-z0-9_-]{86,88}$'
		and auth_secret ~ '^[A-Za-z0-9_-]{22,24}$'
	),

	constraint push_subscriptions_prefs_check check (
		jsonb_typeof(prefs) = 'object'
		and octet_length(prefs::text) <= 200
	)
);

create index if not exists idx_push_subscriptions_user
	on push_subscriptions (user_id);

alter table push_subscriptions enable row level security;

drop policy if exists "own push read" on push_subscriptions;
drop policy if exists "own push delete" on push_subscriptions;

-- A person can see and remove their own devices. There is no insert or update policy, so nothing
-- gets in except through the function below, and the grants are narrowed to match.
create policy "own push read" on push_subscriptions
	for select using (auth.uid () = user_id);
create policy "own push delete" on push_subscriptions
	for delete using (auth.uid () = user_id);

revoke all on push_subscriptions from anon, authenticated;
grant select, delete on push_subscriptions to authenticated;

-- Registers this browser for the signed-in account, or updates what it asked to hear.
--
-- A function rather than a plain upsert because a browser can change hands: somebody tries the
-- demo, signs out, and signs in with their email on the same browser, and the push service gives
-- both of them the same address. Under row level security the second account could not touch the
-- first one's row, so its registration would fail. The address is a secret that only that browser
-- holds, so whoever presents it from that browser may have it. It moves to them.
--
-- Anonymous demo accounts are signed in, so they can register too, and only ever ten at a time.
create or replace function public.register_push_subscription (
	p_endpoint text,
	p_p256dh text,
	p_auth text,
	p_prefs jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
	if auth.uid () is null then
		raise exception 'not signed in' using errcode = '28000';
	end if;

	insert into public.push_subscriptions (user_id, endpoint, p256dh, auth_secret, prefs)
	values (auth.uid (), p_endpoint, p_p256dh, p_auth, coalesce (p_prefs, '{}'::jsonb))
	on conflict (endpoint) do update
		set user_id = excluded.user_id,
			p256dh = excluded.p256dh,
			auth_secret = excluded.auth_secret,
			prefs = excluded.prefs,
			updated_at = now ();

	-- keep a person's ten newest devices and no more. Nothing here needs more, and without a bound
	-- one account could fill the table
	delete from public.push_subscriptions
	where id in (
		select id from public.push_subscriptions
		where user_id = auth.uid ()
		order by updated_at desc, id
		offset 10
	);
end;
$$;

revoke all on function public.register_push_subscription (text, text, text, jsonb) from public, anon;
grant execute on function public.register_push_subscription (text, text, text, jsonb) to authenticated;

-- What has been sent, one row per person per day per nudge. The function inserts the row BEFORE it
-- sends, and the unique key makes that insert the lock: of two runs that both think a nudge is due,
-- one insert succeeds and the other is refused, so it is said once. A run that could not get it to
-- anyone deletes its row again so the next minute can try.
--
-- `nudge_id` is "2026-03-10:meal:b" and the like (see `nudgeId` in src/lib/engine/nudges.ts), or
-- "test:" and a uuid for the settings page's "send me a test", which also counts how many a person
-- has asked for in an hour. `local_date` is the student's own date, as everywhere else here.
--
-- No policies at all: only the service role, which the function holds, can read or write it.
create table if not exists nudge_log (
	id uuid primary key default gen_random_uuid (),
	user_id uuid not null references auth.users (id) on delete cascade,
	local_date text not null,
	nudge_id text not null,
	created_at timestamptz not null default now(),
	unique (user_id, local_date, nudge_id)
);

create index if not exists idx_nudge_log_created
	on nudge_log (created_at);

alter table nudge_log enable row level security;

revoke all on nudge_log from anon, authenticated;

-- Housekeeping, to run now and then (the cron example schedules it): nothing reads a row of this
-- table after the day it is for.
--
-- delete from nudge_log where created_at < now() - interval '14 days';
