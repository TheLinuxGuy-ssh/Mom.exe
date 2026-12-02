-- Mom.exe — anonymous demo accounts
--
-- The live demo signs a visitor in anonymously (Supabase Auth, "Allow anonymous sign-ins") so that
-- nobody has to hand over an email to see the app. An anonymous account is a real auth user, which
-- is what lets it reach the same model endpoint, and why it gets its own, smaller caps.
--
-- Per-account caps do not bound the bill on their own, because anyone can mint a new anonymous
-- account. So the edge function also counts every anonymous call in a rolling day against one shared
-- ceiling (USAGE_LIMIT_ANON_GLOBAL_DAY). That count reads this column.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) after 0005_usage_tables.sql.
-- Safe to run more than once.
--
-- The edge function only writes the column for anonymous accounts, so deploying the function before
-- this migration leaves signed-in users working. Demo accounts need the migration and are refused
-- (503) until it is applied, rather than being let through unmetered.

alter table usage_events
	add column if not exists anonymous boolean not null default false;

-- The shared ceiling counts `anonymous = true` rows from the last 24 hours. A partial index keeps it
-- small and is exactly the shape of that query; signed-in usage never touches it.
create index if not exists idx_usage_anonymous_created
	on usage_events (created_at desc)
	where anonymous;

-- Housekeeping, to run now and then (or schedule with pg_cron). Anonymous accounts that were never
-- upgraded to a real email are throwaway by design. Deleting the auth user cascades to their
-- profile, check-ins, plans, follow-ups, messages and usage rows. The `not exists` guard leaves any
-- account that used the model today, so its calls still count toward the shared ceiling.
--
-- delete from auth.users u
-- where u.is_anonymous
--   and u.created_at < now() - interval '7 days'
--   and not exists (
--     select 1 from usage_events e
--     where e.user_id = u.id and e.created_at > now() - interval '1 day'
--   );
