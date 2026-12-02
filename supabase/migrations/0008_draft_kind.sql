-- Mom.exe — the text-home drafter is a fourth kind of model call
--
-- "Text home" asks the model for one short message the student can send to their own family. It goes
-- through the same `plan` function as everything else, which meters every call before the provider
-- is touched, and the metering row records which kind of call it was. `usage_events.kind` was created
-- (0005) with a check that allows exactly the three kinds that existed then, so without this the
-- insert for a draft is refused, the function fails closed (503), and the dialog quietly falls back
-- to a ready-made text for everyone.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) after 0007_push.sql, and before
-- deploying the new `plan` function. Safe to run more than once.
--
-- Deploying the function first is not dangerous, only unhelpful: drafts are refused (503) until this
-- is applied, and every other kind of call keeps working.

alter table usage_events drop constraint if exists usage_events_kind_check;

alter table usage_events
	add constraint usage_events_kind_check
	check (kind in ('oneshot', 'classify', 'repair', 'draft'));
