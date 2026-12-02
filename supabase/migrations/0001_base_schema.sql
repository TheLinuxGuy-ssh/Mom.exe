-- Mom.exe — base schema
--
-- The four tables every later migration builds on: the profile, the daily check-ins, the plans the
-- coach writes, and the per-block follow-ups. 0002 onward add the conversation log, chat sessions,
-- the life situation and usage metering, so this must be applied first.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) before 0002_messages.sql.
--
-- This file was rebuilt from the storage contract in `src/lib/storage/types.ts` and
-- `src/lib/storage/supabase.ts`, which is what the app reads and writes. It is idempotent
-- (`if not exists` / `drop policy if exists`), so it is safe to run against a project that already
-- has these tables. If you are unsure your live schema matches, compare with
-- `supabase db dump --schema public` before relying on it.
--
-- `profiles.situation` is NOT here: 0004 adds it, with a default that keeps older rows unchanged.

-- profile: one row per signed-in user, keyed by the auth user id
create table if not exists profiles (
	id uuid primary key references auth.users (id) on delete cascade,
	display_name text not null default '',
	-- a birth year, never a date of birth
	birth_year integer,
	height_cm numeric,
	weight_kg numeric,
	class_start text not null default '09:00',
	target_bed text not null default '23:30',
	target_wake text not null default '07:30',
	chronotype text not null default 'neutral' check (chronotype in ('morning', 'neutral', 'night')),
	roommates text not null default 'own_room' check (roommates in ('own_room', 'shared_quiet', 'shared_noisy')),
	mess jsonb not null default '{"breakfast":"08:00","lunch":"13:00","dinner":"20:00"}'::jsonb,
	diet_pref text not null default '',
	allergies text[] not null default '{}',
	caffeine text not null default 'none' check (caffeine in ('none', 'low', 'high_late')),
	timezone text not null default 'UTC',
	created_at timestamptz not null default now()
);

-- check-ins: one row per user per local day. `null` always means "not recorded", never zero.
create table if not exists checkins (
	id uuid primary key default gen_random_uuid (),
	user_id uuid not null references auth.users (id) on delete cascade,
	local_date text not null,
	quick text check (quick in ('rough', 'okay', 'great')),
	sleep_hours numeric,
	slept_at text,
	woke_at text,
	meals jsonb,
	mood integer,
	notes text,
	source text not null default 'quick' check (source in ('quick', 'full', 'note', 'followup')),
	created_at timestamptz not null default now(),
	-- the storage layer upserts on exactly this pair
	unique (user_id, local_date)
);

-- plans: every plan the coach has written. A re-plan inserts a new row and points back at the one
-- it replaces, so nothing is overwritten and the history stays readable.
create table if not exists plans (
	id uuid primary key default gen_random_uuid (),
	user_id uuid not null references auth.users (id) on delete cascade,
	local_date text not null,
	as_of text not null,
	context_snapshot jsonb,
	output jsonb not null,
	basis text not null default 'priors' check (basis in ('priors', 'partial', 'full')),
	model_id text not null default '',
	fallback_reason text,
	supersedes_plan_id uuid references plans (id) on delete set null,
	created_at timestamptz not null default now()
);

-- follow-ups: marking a block twice appends a row rather than updating one, and the app folds
-- them newest first
create table if not exists followups (
	id uuid primary key default gen_random_uuid (),
	plan_id uuid not null references plans (id) on delete cascade,
	user_id uuid not null references auth.users (id) on delete cascade,
	action text not null,
	block_ref text not null,
	followed text not null check (followed in ('yes', 'no', 'na')),
	created_at timestamptz not null default now()
);

-- indexes for the reads the app actually does
create index if not exists idx_checkins_user_date on checkins (user_id, local_date desc);
create index if not exists idx_plans_user_date_created on plans (user_id, local_date, created_at desc);
create index if not exists idx_plans_user_created on plans (user_id, created_at desc);
create index if not exists idx_followups_user_plan on followups (user_id, plan_id, created_at desc);

-- row level security: every row is readable and writable only by its owner
alter table profiles enable row level security;
alter table checkins enable row level security;
alter table plans enable row level security;
alter table followups enable row level security;

drop policy if exists "own profile" on profiles;
drop policy if exists "own checkins" on checkins;
drop policy if exists "own plans" on plans;
drop policy if exists "own followups" on followups;

create policy "own profile" on profiles
	for all using (auth.uid () = id) with check (auth.uid () = id);
create policy "own checkins" on checkins
	for all using (auth.uid () = user_id) with check (auth.uid () = user_id);
create policy "own plans" on plans
	for all using (auth.uid () = user_id) with check (auth.uid () = user_id);
create policy "own followups" on followups
	for all using (auth.uid () = user_id) with check (auth.uid () = user_id);
