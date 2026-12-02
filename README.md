<div align="center">

<img alt="Mom.exe logo, a steaming mug" src="https://raw.githubusercontent.com/thelinuxguy-ssh/mom.exe/static/showcase.gif" width="120">

<h1>Mom.exe</h1>

<p><strong>Your mom, but as an executable.</strong><br>A wellness coach that plans your day around your real classes or work hours, meal timings, deadlines, and sleep.</p>

<p>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/actions/workflows/ci.yml"><img alt="Continuous integration status" src="https://img.shields.io/github/actions/workflow/status/TheLinuxGuy-ssh/Mom.exe/ci.yml?branch=main&style=flat-square&labelColor=0d1117&logo=githubactions&logoColor=white&label=CI"></a>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/blob/main/LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square&labelColor=0d1117&logo=opensourceinitiative&logoColor=white"></a>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/releases"><img alt="Release: v0.1.0" src="https://img.shields.io/badge/Release-v0.1.0-22c55e?style=flat-square&labelColor=0d1117&logo=github&logoColor=white"></a>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe"><img alt="GitHub stars" src="https://img.shields.io/github/stars/TheLinuxGuy-ssh/Mom.exe?style=flat-square&labelColor=0d1117&logo=github&logoColor=white&color=22c55e"></a>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/issues"><img alt="Open GitHub issues" src="https://img.shields.io/github/issues/TheLinuxGuy-ssh/Mom.exe?style=flat-square&labelColor=0d1117&logo=github&logoColor=white&color=22c55e"></a>
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/TheLinuxGuy-ssh/Mom.exe?style=flat-square&labelColor=0d1117&logo=github&logoColor=white&color=22c55e"></a>
  <a href="https://svelte.dev"><img alt="Built with Svelte" src="https://img.shields.io/badge/Stack-SvelteKit-22c55e?style=flat-square&labelColor=0d1117&logo=svelte&logoColor=white"></a>
  <a href="https://build.nvidia.com"><img alt="Model served by NVIDIA NIM" src="https://img.shields.io/badge/Model-NVIDIA%20NIM-22c55e?style=flat-square&labelColor=0d1117&logo=nvidia&logoColor=white"></a>
</p>

<p>
  <a href="https://momexe.vercel.app">Live demo</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#deploy-to-vercel">Deploy to Vercel</a> ·
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/issues/new?labels=bug">Report a bug</a> ·
  <a href="https://github.com/TheLinuxGuy-ssh/Mom.exe/issues/new?labels=enhancement">Request a feature</a>
</p>

</div>

<p align="center">
  <img alt="The Mom.exe dashboard showing a plan timeline for the current hour, a conversation with the coach, and widgets for sleep, meals, and how the day stacks up" src="https://raw.githubusercontent.com/TheLinuxGuy-ssh/Mom.exe/main/static/showcase.gif" width="1000">
</p>

## What it is

Mom.exe is a wellness coach for anyone adulting on their own — hostel, flat, family home, office, freelance or in between. You write what is going on in your own words, and it returns a concrete plan for the rest of the day and night.

It is not a habit tracker with a streak counter. Skip breakfast four days running and the app neither scolds you nor resets anything, because you already know.

> [!IMPORTANT]
> Wellness coach, **not medical advice**. It never diagnoses, never mentions calories or weight, and treats missing data as unknown rather than zero.

## Why it exists

Running your own days means losing the one scheduler that ever worked: a person who knew your meal timings, your classes or work hours, and what time you actually needed to be in bed. Every replacement is either a manual calendar or a streaks app that makes an already bad week visibly worse.

Mom.exe takes a different position. The past only matters as context for now, so it never surfaces failure, never tallies omissions, and never reopens a finished block. Life interrupts plans constantly, so telling it something got in the way quietly rearranges the remainder instead of producing a lecture.

The last line of that is deliberate. The whole reason to build this is to keep someone connected to the person who actually cares, so the coach occasionally says out loud that it is just a program, and says nothing about calling home, tracking, or falling behind.

## Features

- **A one-tap demo.** `/demo` lets a stranger pick a made-up week (the night owl, exam week, nine to five, the ghost, and a week that is getting steadier) and land on a populated dashboard with no email. Hosted, it is an anonymous Supabase account talking to the real model under tighter caps; without Supabase it runs entirely in the browser.
- **A day on screen while she thinks.** The model takes 9 to 35 seconds, so the dashboard draws a labelled first sketch from the code planner straight away and swaps her plan in when it lands. The sketch is never saved and cannot be marked done.
- **Installable.** Add it to a home screen and it opens like an app, with no signal too: the shell is cached, and in local mode everything works offline. Hosted, your data and the model still need the network, and she falls back to the code planner when they are not there.
- **She speaks first, only if you ask.** Two kinds of nudge, both off until you switch them on in settings: a few words before a food window shuts, and one when it is time to wind down. Never about a meal you have already told her about, never while you are meant to be asleep, never more than five a day, and every line is a fixed one in her voice held to the same no-scorekeeping filter as her replies. With background push on she can reach you with the app closed. See [Install it, and let her nudge you](#install-it-and-let-her-nudge-you) and [Background push](#background-push-for-a-closed-app).
- **A first line to send home.** The cat keeps saying "call your mum", and the hard part is the first sentence, so a small dialog writes it: pick who it is for (mum, dad, both of them, a sibling, a grandparent, someone back home) and English or Hinglish, and a ready-made line is there at once. The model's version replaces it a few seconds later, only if you have not started typing. It leaves through WhatsApp, SMS, the share sheet or copy, and nothing about who it goes to is kept. See [Text home](#text-home-a-first-line-to-send).
- **A Sunday note about what went well.** On Sundays, up to two good things from the week, each with how many days it is about ("6 of the 6 nights i know about, you slept 7 hours or more"). Strengths only: never a gap, a streak or a score, and nothing at all when fewer than four days are known or the week gave her nothing to be glad about. It can be put away, and switched off in settings. See [The Sunday note](#the-sunday-note).
- **Plans from free text.** Type "couldn't hydrate at 9:30, friends were in" and the remaining day is rescheduled from the current moment, with the missed need folded into a later block.
- **One input, two intents.** Chatting and planning share the same box. The model classifies the message, and a request to rework the day hands off to the planner automatically.
- **Memory across weeks.** The last 20 messages are resent verbatim, older history is compressed into weekly digests, so the request stays bounded as the log grows.
- **Anonymized by construction.** Names, emails, phone numbers, and links are scrubbed on the way in, before anything is stored, so the copy that reaches the model is the copy the history shows, and the schemas have no field where PII can land.
- **A voice with a hard line.** The coach has a defined register and a ban list for scorekeeper language, and refuses to be funny when someone is actually hurting.
- **Schema validated output.** Every reply is parsed with Zod, validated part by part, and gets one repair retry before falling back to a deterministic planner written in code.
- **Two storage backends, one interface.** Supabase when hosted, localStorage otherwise, behind the same nine method contract.
- **No streaks, no guilt.** There is no way to fail in this app, which is the point.

## Quick start

Prerequisites: Node.js 20 or newer. A Supabase project is optional.

```bash
git clone https://github.com/TheLinuxGuy-ssh/Mom.exe.git
cd Mom.exe
npm install
npm run dev
```

The app serves at `http://localhost:5173` and works with no configuration at all: data lands in localStorage, and planning falls back to the in code planner.

> [!TIP]
> To use the hosted open weight model instead, copy `.env.example` to `.env`, fill in the Supabase values, then run `npm run dev` again. See the hosted setup details under [Installation and usage](#installation-and-usage).

## Installation and usage

<details>
<summary>Environment variables</summary>

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | string | none | Supabase project URL. Empty selects local mode. |
| `VITE_SUPABASE_ANON_KEY` | string | none | Supabase anon key. Safe to ship in the browser bundle. |
| `VITE_MODEL_ID` | string | `openai/gpt-oss-20b` | Model id forwarded to the edge function. Must be a live id. |
| `MODEL_API_KEY` | string | none | Server side secret. Never reaches the browser. Read by the edge function, and by the dev scripts when `NIM_API_KEY` is not set. |
| `NIM_API_KEY` | string | none | NVIDIA key for the dev scripts (`eval`, `test:student`, `check-model`), so testing does not spend the production budget. When both keys are set the scripts use this one. |
| `USAGE_LIMIT_HOUR` | string | `60` | Edge function secret. Model calls per account per hour. One note is two to three calls. |
| `USAGE_LIMIT_DAY` | string | `300` | Edge function secret. Model calls per account per day. |
| `USAGE_LIMIT_ANON_HOUR` | string | `20` | Edge function secret. The hourly cap for an anonymous demo account. |
| `USAGE_LIMIT_ANON_DAY` | string | `40` | Edge function secret. The daily cap for an anonymous demo account. |
| `USAGE_LIMIT_ANON_GLOBAL_DAY` | string | `600` | Edge function secret. Model calls per day across every demo account together. This is the cap that bounds the bill. |
| `USAGE_METERING` | string | on | Edge function secret. `off` skips metering, for a private deployment. |
| `MODEL_BASE_URL` | string | inferred | Provider endpoint. Usually unnecessary: a `gsk_` key means Groq, `nvapi-` means NIM. |
| `VITE_LLM_TIMING` | string | off | `true` prints elapsed ms, `prompt_tokens` and `cached_tokens` per model call. |

```dotenv
# client-exposed: inlined into the browser bundle at build time, safe to ship
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_MODEL_ID=openai/gpt-oss-20b

# server-side secret: the app never reads this. the Supabase edge function does.
#   supabase secrets set MODEL_API_KEY=gsk_...
#   supabase functions deploy plan
MODEL_API_KEY=

# the dev scripts (npm run check-model, eval, test:student) prefer this one, so iterating on NIM
# does not spend the production key
NIM_API_KEY=
```

`VITE_*` variables are the only ones Vite inlines into the bundle. That is exactly why `MODEL_API_KEY` must live as a Supabase secret rather than in `.env` on a deployed build.

</details>

<details>
<summary>All scripts</summary>

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload. |
| `npm run build` | Static production build through `adapter-static`. |
| `npm run preview` | Serves the production build locally. |
| `npm run check` | Runs `svelte-check` across the project. Zero errors expected. |
| `npm test` | Vitest suite, runs with no services and no secrets. |
| `npm run eval` | Four synthetic personas through the live pipeline, reporting schema validity, no medical claims, no shame, and latency. |
| `npm run check-model` | Probes NVIDIA NIM and prints `LIVE`, `EOL`, or `NOPE` per model id. |
| `npm run test:student` | Thirty-two first person exchanges through the real pipeline, checking intent routing, the plan contract, and her voice. Without a key it exercises the fallback path and says so instead of scoring failures. |
| `npm run sync-edge` | Copies the abuse guard and the exact system prompts into `supabase/functions/_shared/`. Run it after editing `guard.ts` or `prompt.ts`, then redeploy the function. `npm test` fails if the copies are stale. |
| `npm run gen-vapid` | Makes the key pair background push needs and prints the exact commands for it. Prints only: the private key is a secret and is never written to disk. |
| `npm run test:abuse` | Probes the abuse gate and voice checks against the live pipeline. |
| `npm run og` | Regenerates `static/og-image.png` from `static/og-image.svg`. |

</details>

<details>
<summary>What happens when you press send</summary>

1. The note is scrubbed of PII, and the last 20 messages plus weekly digests are assembled.
2. One model call returns intent, understanding, advice, plan, handoff, and digests in a single JSON object.
3. Each section is validated independently, so a broken plan does not discard a good understanding.
4. If intent is `chat`, the exchange is logged and a conversation dialog opens. No plan row is written.
5. If intent is `plan`, a plan is saved, superseding the previous one, and the timeline updates.

Notes are not re-saved into the message log on every plan, so context stays cheap while the daily check-in record keeps the history that stats need.

</details>

<details>
<summary>Hosted setup (Supabase + NVIDIA NIM)</summary>

1. Create a Supabase project and apply the schema in the SQL editor.
2. Deploy the edge function (it holds `MODEL_API_KEY` server side).
3. Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_MODEL_ID` in `.env`.
4. `npm run build` and deploy anywhere static.

```bash
supabase link --project-ref <your-ref>
supabase secrets set MODEL_API_KEY=...
npm run sync-edge          # only needed if guard.ts or the system prompts changed
supabase functions deploy plan
```

**What the edge function enforces.** It is the only thing between a signed-in account and your provider quota, so it does more than forward a request. In order, each gate runs before any provider token is spent:

1. **Signed-in user.** The Supabase JWT is verified against `/auth/v1/user`, and the same answer says whether the account is an anonymous demo account (`is_anonymous`), which gets smaller caps at step 5.
2. **Payload shape.** A zod schema with hard caps on size, message count and `max_tokens`.
3. **System prompt pinned.** The system messages must match, byte for byte, one of the prompts the app sends (generated into `_shared/prompt.ts`). A caller can reach the model as Mom.exe and never with a prompt of their own, which closes the "free general-purpose model on your key" hole.
4. **Triage.** Injection attempts, probes about her construction and off-domain asks get an in-character canned line at no cost. They are logged to `abuse_events` as a hash of the first words, never as text.
5. **Metering.** Each model call is written to `usage_events` before the provider is called. Past 60 calls an hour or 300 a day the function answers `429` with a line in her voice. Both limits are secrets (`USAGE_LIMIT_HOUR`, `USAGE_LIMIT_DAY`). A demo account gets 20 an hour and 40 a day, and every demo account together shares 600 a day, because anyone can mint a new anonymous account and a per-account cap alone does not bound the bill. If metering cannot count, it fails closed with `503` rather than running unmetered.
6. **Her reply.** The `advice` field is checked for leaked instructions, assistant framing and code. A bad reply is swapped for a canned line and logged as `voice_leak`.

The wiring is covered by `src/lib/llm/edge-function.test.ts`, which runs the real handler under Node with `fetch` faked.

The schema lives in `supabase/migrations/` and is committed, and the files are numbered in the order to apply them:

| File | Adds |
| --- | --- |
| `0001_base_schema.sql` | `profiles`, `checkins`, `plans`, `followups`, with row level security |
| `0002_messages.sql` | the conversation log and weekly digests |
| `0003_message_sessions.sql` | `session_id` on messages |
| `0004_profile_situation.sql` | the life situation on the profile |
| `0005_usage_tables.sql` | `usage_events` and `abuse_events`, which the edge function writes |
| `0006_anonymous_usage.sql` | `usage_events.anonymous`, which the shared demo ceiling counts |
| `0007_push.sql` | `push_subscriptions`, `nudge_log` and `register_push_subscription`, for [background push](#background-push-for-a-closed-app) |
| `0008_draft_kind.sql` | lets `usage_events.kind` say `draft`, which is how a [text home](#text-home-a-first-line-to-send) draft is metered |

Apply them by hand in the Supabase SQL editor, in order. `0001` is idempotent, so it is safe to run on a project that already has those tables; if you are unsure your live schema matches, compare it with `supabase db dump --schema public` first. **Apply `0005` before deploying the function**: metering reads and writes it, and the function refuses to run unmetered. `0006` is needed only once you turn the demo on; deploying the function ahead of it leaves signed-in users untouched. `0007` is needed only for background push. `0008` is needed only for the model's drafts in text home, and the function can be deployed ahead of it: until it is applied a draft request answers 503 and the dialog keeps its ready-made line. They are committed rather than pushed by the CLI on purpose, because a migration that arrives in your database without you choosing it is not a migration anyone should want.

**The demo.** `/demo` signs a visitor in anonymously, so it needs one switch: in the Supabase dashboard, Authentication, Sign In / Providers, turn on **Allow anonymous sign-ins**. Then apply `0006` and redeploy `plan`. A demo account is a real auth user flagged `is_anonymous`, which is how the function tells it apart and holds it to the smaller caps. Past a cap the app does not break: a plan request falls back to the in code planner and the banner above the timeline gives her line about why. Demo accounts cannot be signed back into, so they pile up; the commented snippet at the bottom of `0006` deletes the stale ones. For a public deployment also enable CAPTCHA for anonymous sign-ins under Authentication, Attack Protection, so a script cannot mint accounts faster than the ceiling can absorb.

`session_id` gives one chat session per opening of the app, and a new one when the day rolls over, so the chat box starts empty on a new visit and two chats on the same afternoon are two conversations in the history. It does not shorten her memory: the context engine still reads the last 20 messages across every session.

**Email sign in setup.** Supabase magic link and email OTP share one implementation, so the email template decides which you get. The default template sends only a link, which leaves the six digit code field unusable. Two dashboard changes fix it:

1. Under Auth then URL Configuration, set the Site URL to your deployed URL, and add `http://localhost:5173/**` plus your production URL to Redirect URLs. The app passes `emailRedirectTo: <origin>/login`, which must be on that list.
2. Under Auth then Email Templates then Magic Link, paste a template containing both `{{ .ConfirmationURL }}` and `{{ .Token }}`.

The link path needs no code: the user taps it on the same device, lands back on `/login`, and the app catches the session through `token_hash` detection and `onAuthStateChange`. The code path calls `verifyOtp` and accepts six to ten digits, since Supabase lets you configure the length. Codes and links expire after one hour, with one request per sixty seconds by default.

> [!NOTE]
> Local inference through a custom OpenAI compatible endpoint (Ollama, for example) is still supported by the client, but it is not exposed in the settings UI right now, because the mode was pinned to hosted to keep the interface simple.

</details>

## Install it, and let her nudge you

**Installing.** In Chrome or Edge, use the install button in the address bar, or the one in settings. On Android, "Add to Home screen" from the menu. On iPhone and iPad it is Share, then Add to Home Screen, and it is not optional if you want notifications: iOS only lets a web page notify once it is installed (16.4 or later). The settings page says which of these applies to the device you are holding.

**What the service worker does, and what it refuses to.** It caches the built app so it opens with no signal, and it shows notifications. It never serves a page from the cache while the network is up, so a new deploy is what you see the next time you open it, and `/service-worker.js` is served `no-cache` so the browser keeps checking for a new one. It only registers in a production build, because a worker caching the app is an afternoon lost to "why did my edit not show up" in `npm run dev`. Icons are drawn from `static/favicon.svg` by `npm run icons`.

**The nudges.** Switched on in settings, and stored on the device rather than in your account, because whether this browser may tap you on the shoulder is a choice about this browser.

| | When | Said |
| --- | --- | --- |
| Before a food window shuts | up to half an hour before the mess closes, only for a meal you have not told her about, and not for a block you marked done or skipped | `dinner closes at 21:30. go eat, then do the rest of the night.` |
| Wind-down | once, when the wind-down in today's plan starts (or 45 minutes before your target bed, when the plan has none) | `wind down time. dim the lights, phone away from the pillow.` |

At most five a day, the same one is never said twice (not even across two tabs), nothing is said inside your sleep block, and a nudge that has missed its window is dropped rather than arriving late. The lines are fixed pools, not model output, for the same reason the cat's are: tone matters more than variety, and a fixed line can be tested against `deScorekeep` and `validateMomProse`, which the tests do.

**How it is delivered, and what that cannot do yet.** While Mom.exe is open, in a tab or as an installed app, the page looks once a minute, and again the moment you come back to it. In front of you it is a toast; in a background tab, or in a window you are not working in, it is a system notification if you have allowed them. A closed app says nothing by default, and browsers slow a background tab's timers down, so a nudge can be a minute or two late there. By default nothing is sent from a server and nothing leaves the device. Reaching a closed app is what background push is for, and it is a separate switch: see the next section.

## Background push, for a closed app

A switch under the nudges in settings, "also when the app is closed", hands a device's nudges to a server. Once a minute a Supabase function works out who has one due and sends it through the browser's push service, so it arrives with the app shut and the phone locked. It is off until you switch it on, it only appears on a copy of the app that has been set up for it, and it needs a hosted account, because a server is what sends.

**What decides what is said.** The same file the page runs. `src/lib/engine/nudges.ts` is import-free on purpose, and `npm run sync-edge` copies it verbatim into `supabase/functions/_shared/`, with a test that fails on drift. The function adds three things to it: making sure each nudge is said once (`supabase/functions/nudge/run.ts`), the sealing and signing Web Push needs (`_shared/webpush.ts`, RFC 8291 and RFC 8292 on plain WebCrypto, so no npm package and nothing to audit that Deno and Node do not already ship), and a database to keep it in (`0007_push.sql`).

**Setting it up.** None of it can be done from the repository alone, because it needs your project:

1. Run `supabase/migrations/0007_push.sql` in the SQL editor.
2. `npm run gen-vapid -- mailto:you@example.com` makes the key pair and prints every command below with the values filled in. It writes nothing to disk.
3. `supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:you@example.com`, and `supabase secrets set NUDGE_SECRET=$(openssl rand -hex 24)`.
4. `supabase functions deploy nudge --no-verify-jwt`. It has no user token to check when the schedule calls it, so it checks its own secret instead, in constant time, and refuses everything if `NUDGE_SECRET` is missing or under 16 characters.
5. Put the public key in the app as `VITE_VAPID_PUBLIC_KEY` (Vercel, Environment Variables) and redeploy. Until then the switch does not appear.
6. Schedule it: fill in the two placeholders in `supabase/cron/nudge.sql.example` and run it. It keeps the secret in the vault, not in the job.
7. Try it: with the switch on, "send me a test" in settings goes through the server and the push service to your device, and says what happened. Or `curl -X POST https://<ref>.supabase.co/functions/v1/nudge -H "x-nudge-secret: <the secret>"` for the counts of a real run.

**How it behaves.**

- **One sender per device.** While a device has push on, the page stands down and says nothing, so a nudge is never said twice. If push stops working (permission taken back, the subscription lost) the page takes over again at once.
- **At most once.** The function records a nudge before sending it, so two overlapping runs cannot both send it. If the push service was only having a bad minute the record is given back and the next minute tries again, for as long as the window lasts; a nudge the push service accepted and the phone never showed is not resent.
- **It never speaks against the settings.** Turning it off, signing out and wiping an account all take the device off push, and the device falls silent before the server is told, so even an unreachable server cannot keep a phone buzzing. A subscription nobody asked for is removed the next time the app starts. A device the push service says is gone is dropped by the function.
- **A push always shows something.** Browsers take the permission away from a site that receives pushes and shows nothing, so a message that arrives empty or damaged still becomes a plain line from her. A tap only ever opens a page of this app, whatever the notification carried.
- **A kill switch.** `supabase secrets set NUDGES=off` stops it sending anything, from either door, without undeploying it.

**What the server keeps and reads.** For each device: the push address and its two keys, and which kinds it asked to hear. For each user: a note of which nudges have been sent today, kept two weeks. To decide what is due it reads the profile, today's plan, the marks and the check-ins that the account already holds. Nothing it reads goes to a model: the function never calls one. The message itself is encrypted to the device, so the push service carries ciphertext and an address and cannot read the words. The function logs counts and never an address, a key or a word that was said.

**The limits, plainly.**

- A device with push on leaves its nudges to the function, so **if the schedule is not running it hears nothing at all.** Check `cron.job_run_details` (the commands are at the bottom of the cron example), and keep the page's own nudges in mind as the fallback only for devices that have push off.
- iPhone and iPad only receive push once the app is on the home screen (16.4 or later), and say so in settings.
- Push services decide when a message really arrives. A nudge is sent with a ten minute lifetime and dropped after it, never delivered late.
- Anyone can start a demo account (`/demo`), and a demo account can switch push on for a device, up to ten devices each, like any other. If that worries you, turn on CAPTCHA for anonymous sign-ins and delete stale ones with the snippet in `0006_anonymous_usage.sql`. Deleting an account removes its devices and its send log.
- Rotating the keys (`npm run gen-vapid` again) moves every device on its own the next time the app opens, and until it does the push services refuse what is sent to it.

## Text home, a first line to send

The cat's "call your mum" is easy to agree with and hard to do, because the first sentence is the hard part. So there is a small dialog that writes it. It opens from the house icon in the header, from the cat's "want me to write the first line?", from the "text home" under a social block in the plan, and from `/dashboard?home=1`, which is the link a reminder can point at.

**Who and how.** Pick who it is for and English or Hinglish. A ready-made line is on screen at once, from a pool of five or more per person and language, each written to be sent as it stands. A few seconds later, if you have not typed anything, the model's version replaces it. "Another one" moves to the next ready-made line and asks again. The box is yours the moment you type in it: a late answer never lands on your words, an answer to a question you have since moved on from is dropped, and a tap on the wrong chip leaves your sentence alone. You can add a line of your own ("my exam went well") and she works it in. One opening asks the model at most six times, after which "another one" carries on with the ready-made lines, which is all it needs.

**Where it goes.** WhatsApp, SMS, the device's share sheet where there is one, or copy. Mom.exe opens your own messaging app with the words already in it and you choose who gets them, so no name or number is typed here and none is kept. The only thing remembered is who it is for and which language, on this device, under `momexe:home-text`.

**What the model is told, and what it is not.** A request is one short pinned prompt and one JSON message with four fields: who, the language, the good news from today's check in (a night of seven hours or more, the meals that happened, feeling okay or great) and your optional line. Nothing about a bad night, a skipped meal or a low day is ever sent, so a text home cannot turn into a report on how you are doing. The edge function accepts nothing else. It compares the prompt byte for byte, checks the message's shape field by field, holds the reply to 600 tokens, and runs your line through the same triage as any note. A reply that talks about its instructions, carries code, or is not a plain text is dropped and the ready-made line stays. The page then runs its own gate on whatever survives: it takes off a lead-in line and surrounding quotation marks, and refuses JSON, lists, options, markdown, a placeholder like `[name]`, a mention of an app or an AI, and anything under 20 or over 280 characters.

**Deploy.** Run `0008_draft_kind.sql`, then `npm run sync-edge` and `supabase functions deploy plan`. Skip any of it and the dialog still works with ready-made lines: a local copy with no account never calls the model, and before `0008` a draft request answers 503 and the caption says mom could not be reached. A draft is one model call and counts against the same caps as a note, recorded as `kind = 'draft'` in `usage_events`.

## The Sunday note

On a Sunday the dashboard can carry one yellow note with up to two good things from your week, each with how many days it is about:

> 6 of the 6 nights i know about, you slept 7 hours or more. i noticed.
> you ate everything you told me about on 5 of the 6 days i know about. i am pleased.

It is the one place the app looks back over a week, and looking back is where a wellness app turns into a report card in a friendly font: a tally of what you did, set against what you were meant to do. So the rules are narrower than "be positive", and each one is tested in `src/lib/engine/weekly.test.ts`, which also runs 600 generated weeks through them.

- **Strengths only.** A line exists only when the week gave her something to be glad about: nights of seven hours or more on most of the nights she was told about, a longest night that beat the week before's, days on which every meal she was told about happened, wind-downs you marked done, bedtime creeping earlier. Nothing about a night that was short or a meal that did not happen, and when nothing qualifies there is no note at all, not a note about the rest.
- **The count is in the line.** "5 of the 6 days i know about" says what she was told and does not pretend to know the days she was not. A day you did not tell her about is never counted as a bad one.
- **No streak, no score, no target, nobody to compare with.** The only comparison is with your own week before, and only when it went the right way. Every line has to come through the scorekeeping rewrite and the prose check unchanged, and the tests hold each one against a list of words that have no place in it (streak, score, goal, target, missed, should, but, not, and the like).
- **At most two lines, about different parts of the week.** Two lines about sleep would say one thing twice.
- **Quiet when thin.** Under four days of check ins there is nothing to read, so nothing is said.
- **Fixed words, no model.** The lines come from a small pool in her voice, picked by the week, so the same week reads the same on every reload. Nothing is sent anywhere: it is worked out in the page from the check ins and marks the account already holds.

It shows on Sundays, can be put away for that week, and can be switched off in settings, where it is the one choice that starts on, because it only ever sits on the dashboard and never reaches out. "show me this week's" in settings, or `/dashboard?week=1`, asks for it on any day, which is how to see it in a demo: the "getting steadier" persona is a week with good news in it, and the other four have none, so they are given no note. Asked for by name and with nothing to show, it says so without passing a verdict. Whether it is on, and which Sunday's was put away, are kept on the device under `momexe:weekly`.

## Model choice, and what was ruled out

This runs `openai/gpt-oss-20b` on NVIDIA NIM, and that was a decision rather than a default. The
alternatives were measured or ruled out rather than assumed:

- **Gemma, evaluated and unavailable.** The cheapest route to the Gemma prize category was to serve a
  Gemma model instead, so that was tried. NVIDIA is not serving this project a Gemma: `gemma-3-27b-it`
  and `gemma-2-2b-it` return `410`, retired; `gemma-3-12b-it`, `gemma-3-4b-it`, `gemma-2-9b-it` and the
  Gemma 4 ids return `404` or hang. Local inference is not a substitute either — gemma-3-27b wants
  about 16GB and the machine this was built on has no GPU and 7GB of RAM, so the 4B variant would
  manage a few tokens a second and add a minute to every note.
- **OpenRouter, tried and reverted.** Same model, cheaper plumbing, and the migration found a real
  bug: `reasoning_effort` is an OpenAI/gpt-oss field that OpenRouter does not accept, and sending it
  fails every request in a way that surfaces to the user as "could not reach the model". That failure
  prompted `src/lib/llm/capabilities.ts`, which is why the request shape is now model-aware.
- **Gemma is still one env var away** if a provider serves it again: set `VITE_MODEL_ID` and run
  `npm run check-model`. The reasoning-parameter gate already exists to make that safe.

## Configuration

Behavioral tuning lives in code rather than in a settings panel.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `MEMORY_WINDOW` | number | `20` | Recent messages resent verbatim as context. |
| `DIGEST_WEEKS` | number | `4` | Weeks of compressed history carried alongside. |
| `SWAP_MS` | number | `560` | Duration of the crossfade between phases. |
| `SAY_MS` | number | `420` | Duration of the caption crossfade. |
| `SAD_MS` | number | `4000` | Dwell time per phase on the landing animation. |
| `HAPPY_MS` | number | `8000` | Dwell time for the second phase. |
| `NOTE_MIN` | number | `10` | Minimum characters before the composer will send. |
| `CHAT_MIN` | number | `1` | Minimum characters inside the conversation dialog. |

An empty submission never reaches the model. Pressing the send button with nothing typed says so and
focuses the box, rather than running a planning round trip and answering a question nobody asked —
`hasSomethingToSend` in `src/lib/engine/prompt-rules.ts`, checked in the composer and again at the
dashboard boundary. The button stays pressable on purpose: a dead button explains nothing.

Note the deliberate difference between *empty* and *contentless*. `"idk"` and `"Hi."` have characters
in them and still mean "plan me a day", which is what `isContentFree` decides and what the send
button promises. Only a box with nothing in it is refused.

Action and flag names are fixed enums in `src/lib/engine/actions.ts`. The prompt forbids inventing new ones and the Zod schema rejects any that appear.

> [!IMPORTANT]
> Run `npm run eval` after touching `src/lib/llm/prompt.ts`. Scorekeeper language and medical claims are the two easiest regressions to introduce, and neither is caught by type checking.

## Architecture

```mermaid
flowchart LR
  A[Composer] --> B[scrubText]
  B --> C[buildContext]
  C --> D[edge function]
  D --> E[NVIDIA NIM]
  E --> D
  D --> F[Zod validate]
  F --> G{intent}
  G -->|plan| H[(plans)]
  G -->|chat| I[(messages)]
  I --> J[ConversationDialog]
  H --> K[Timeline]
  style E fill:#22c55e,stroke:#22c55e,color:#0d1117
  style G fill:#22c55e,stroke:#22c55e,color:#0d1117
```

| Component | Responsibility |
| --- | --- |
| `src/lib/engine/context.ts` | Assembles the anonymized payload, including elapsed plan blocks as `done`, `skipped`, `unknown`, or `in_progress`. |
| `src/lib/engine/memory.ts` | Recent window, weekly digests, and digest batching. Pure and fully tested. |
| `src/lib/engine/shape.ts` | Maps the 15 plan actions onto 4 categories for the day shape widget. |
| `src/lib/llm/prompt.ts` | The system prompt, including the voice block and the intent contract. |
| `src/lib/llm/normalize.ts` | Repairs near miss output before validation: action aliases, loose times, overlaps. |
| `src/lib/llm/generate.ts` | Parses the envelope, validates each part, retries once, falls back to the code planner. |
| `src/lib/storage/` | One `Storage` interface, two implementations. |

Four decisions worth knowing:

**Partial validation instead of all or nothing.** `parseOneShot` checks understanding, advice, and plan separately. A reply with a broken plan still records what the student said about their day.

**The fallback planner is real code, not a stub.** When the model is unreachable, a deterministic planner produces a genuine schedule from targets, mess windows, and sleep debt. You get a plan either way.

**Unknown is never zero.** `sleep_hours: null` means not recorded, and every stat carries an `n` beside its value so the prompt can be told the difference between a low average and a thin sample.

**Intent is decided inside the single call.** Adding a separate classifier round trip would double latency and add a failure mode for no gain, since the model already sees the full context.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | ![Svelte](https://img.shields.io/badge/Svelte-5-22c55e?style=flat-square&labelColor=0d1117&logo=svelte&logoColor=white) ![SvelteKit](https://img.shields.io/badge/SvelteKit-2-22c55e?style=flat-square&labelColor=0d1117&logo=svelte&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-22c55e?style=flat-square&labelColor=0d1117&logo=tailwindcss&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-5-22c55e?style=flat-square&labelColor=0d1117&logo=typescript&logoColor=white) |
| Backend | ![Supabase](https://img.shields.io/badge/Supabase-Postgres-22c55e?style=flat-square&labelColor=0d1117&logo=supabase&logoColor=white) ![Edge Functions](https://img.shields.io/badge/Supabase-edge-22c55e?style=flat-square&labelColor=0d1117&logo=supabase&logoColor=white) ![NVIDIA NIM](https://img.shields.io/badge/NVIDIA-NIM-22c55e?style=flat-square&labelColor=0d1117&logo=nvidia&logoColor=white) |
| Validation | ![Zod](https://img.shields.io/badge/Zod-3-22c55e?style=flat-square&labelColor=0d1117&logo=zod&logoColor=white) |
| Animation | ![Lottie](https://img.shields.io/badge/Lottie-dotlottie-22c55e?style=flat-square&labelColor=0d1117&logo=lottiefiles&logoColor=white) |
| Testing | ![Vitest](https://img.shields.io/badge/Vitest-3-22c55e?style=flat-square&labelColor=0d1117&logo=vitest&logoColor=white) ![svelte-check](https://img.shields.io/badge/svelte--check-4-22c55e?style=flat-square&labelColor=0d1117&logo=svelte&logoColor=white) |
| Tooling | ![Vite](https://img.shields.io/badge/Vite-6-22c55e?style=flat-square&labelColor=0d1117&logo=vite&logoColor=white) ![tsx](https://img.shields.io/badge/tsx-4-22c55e?style=flat-square&labelColor=0d1117&logo=tsx&logoColor=white) |

## Project structure

```bash
src/
├── lib/
│   ├── engine/       # pure logic: context, memory, shape, stats, time, scrub, nudges, home-text, weekly
│   ├── llm/          # prompt, schema, parser, normalize, client, template fallback, text-home drafts
│   ├── nudges/       # the scheduler that speaks first, and its browser glue
│   ├── pwa/          # install prompt, the service worker's caching rules, and push
│   ├── storage/      # Storage interface plus localStorage and Supabase backends
│   ├── components/   # one Svelte file per surface
│   └── auth/         # session and Supabase auth helpers
├── routes/           # landing, login, onboarding, dashboard, history, settings
├── app.css           # design tokens, badges, cards, sticky and whisper notes
scripts/              # eval, nim check, og and icon render, student persona walkthrough
dev-fixtures/         # four synthetic personas for eval and demo seeding
supabase/migrations/  # SQL applied by hand in the Supabase SQL editor
supabase/functions/   # the `plan` (model proxy) and `nudge` (push) edge functions, and what they share
supabase/cron/        # the schedule that runs `nudge` once a minute, as an example to fill in
```

The `engine/` and `llm/` directories import no Svelte, which is what makes the unit tests runnable without a DOM.

## Deploy to Vercel

This is a static SPA built with `adapter-static` into `build/`, and `vercel.json` already wires the important parts.

```bash
npx vercel            # preview
npx vercel --prod     # production
```

What `vercel.json` handles for you:

- `framework: null` with an explicit `buildCommand` and `outputDirectory`, so Vercel treats this as a plain static site instead of applying its SvelteKit SSR preset, which would look for `.svelte-kit/output`.
- A catch-all rewrite to `/index.html` that excludes `_app`. Without it a shared link like `/dashboard` returns 404, because an SPA build emits only `index.html`. Real files such as `og-image.png`, `robots.txt`, and `favicon.svg` are served from the filesystem first, so they are never rewritten.
- Long lived immutable caching for hashed `_app` assets, plus `nosniff`, `Referrer-Policy`, `X-Frame-Options`, and a locked down `Permissions-Policy`.

Set these as Vercel environment variables for both Preview and Production, then redeploy, since `VITE_*` values are baked in at build time.

| Variable | Required | Notes |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | for hosted mode | Your project URL. Setting it selects proxy mode. |
| `VITE_SUPABASE_ANON_KEY` | for hosted mode | Public anon key, safe in the browser. |
| `VITE_MODEL_ID` | recommended | A live model id such as `openai/gpt-oss-20b`. |

`MODEL_API_KEY` must **not** be a Vercel build variable. Only `VITE_*` variables reach the browser, and the key is read only by the Supabase edge function.

One post deploy chore: upload `static/og-image.png` under repo Settings then Social preview, so link previews show the thumbnail instead of the README. The domain is already set in `src/app.html`, `static/robots.txt` and `static/sitemap.xml`.

## Latency

Worth writing down, because the obvious guess was wrong.

| Measurement | Prompt tokens | Median |
| --- | --- | --- |
| Control request, almost no prompt | ~60 | **1.0s** |
| The real one-shot call | **9,296** | **4.6s** |

So about 3.6s of a 4.6s note is **prefill** — the model reading the system prompt before it writes a
word. The reply itself is only ~200 tokens. Nothing about the token budget or the voice rules is the
problem; the size of the prompt being read on every single note is.

Three things came out of measuring that:

1. **`reasoning_effort: 'low'` is load-bearing.** Removing the parameter entirely costs **17–20s** and
   returns `completion_tokens: 1200, finish_reason: length` — the whole budget spent on reasoning and
   no answer at all. Measured, not assumed; do not "simplify" this away.

2. **NVIDIA NIM caches no prefix.** Three identical calls all reported `prompt_tokens: 9296` with no
   speedup, so that prefill is paid in full every time. Groq serves the same model under the same slug
   and caches static prefixes automatically, which is the whole reason the provider is configurable.
   The prompt is already laid out optimally for it — static system messages first, the variable note
   and context in one trailing user message — so nothing needed rearranging.

3. **The routing call runs beside the main one, with a 300ms deadline.** It used to be awaited first,
   a fully serial round trip costing ~840ms on every note. Overlapping it is worth about that much in
   the median (6.3s parallel versus 8.9s sequential, interleaved to control for provider load) — but an
   unbounded wait was much worse than the win was worth, because NIM's shared free tier queues the
   second request when two arrive at once, and one run came back at 46.7s. So the verdict is taken if
   it has landed and dropped if not, which is exactly what already happened when the classifier timed
   out. The model declares its own intent in that case, and `intentHint` still outranks both.

**Streaming was considered and rejected.** The reply is a single JSON envelope, so there is nothing to
render until it is complete; streaming would change nothing a user can see.

**The wait is covered, not removed.** Hosted, a note takes 9 to 35 seconds end to end, and for that whole
time the dashboard used to show a skeleton, or an existing plan dimmed to a fifth of its opacity. It now
draws a **sketch**: the same deterministic planner the fallback uses (`templatePlan`), run over what the
app already knows plus whatever the note says that code can read unaided (a deadline, a skipped meal), so
it appears in about a millisecond. It is labelled in her voice, counts the seconds, and is replaced by the
model's plan with a short fade. Four rules keep it honest:

- It is never saved. It does not reach storage, the history, or her context next time.
- It cannot be marked done or skipped, so no follow-up can point at a plan that was never real.
- It carries no flags. The planner raises "worth talking to someone" from patterns in the data, and a
  placeholder is the wrong thing to say that with. The plan she writes after reading the note is.
- Its `model_id` is `sketch`, not `template`. The banner "planned in code, the model was unreachable" is
  true of a fallback and false of a sketch, so it must not appear on one.

When a plan for today already exists it stays on screen and readable under a "mom is rearranging the rest
of your day" chip. If the model fails, the sketch goes away and the usual fallback applies. A note turned
away by a usage cap shows her own line ("come back tomorrow, or sign in with your email") instead of
"could not reach the model", because the function is up and has said no on purpose.

Turn on `VITE_LLM_TIMING=true` to see all of this yourself: it logs elapsed ms, `prompt_tokens` and
`cached_tokens` per call. The `cached_tokens` figure is how you confirm a provider is actually caching
the prompt rather than pretending to.

## Troubleshooting

<details>
<summary>"planned in code, not by the model" banner</summary>

That banner means the model call failed and the deterministic planner took over. Work through it in this order.

**1. Is the edge function deployed?**

```bash
curl -i "$VITE_SUPABASE_URL/functions/v1/plan" -H "Authorization: Bearer $USER_JWT"
```

The Supabase gateway verifies a JWT before your code runs, so this `401`s with `UNAUTHORIZED_NO_AUTH_HEADER` even on a healthy deployment unless you send a signed-in user's access token. With one, a `200` and `{"ok":true}` means deployed and reachable.

There is no `/health` route: the function answers `GET` on its own path, so a `/health` suffix returns `404` even when everything is fine. A `404` on the bare path means the function does not exist yet, and no environment variable can fix that. Deploy it with the `supabase secrets set` and `supabase functions deploy plan` commands shown under [Installation and usage](#installation-and-usage).

**2. Is your model still on NVIDIA NIM?** Model ids get retired without warning.

```bash
npm run check-model
```

This prints `LIVE`, `EOL`, or `NOPE` per id. As of writing, `openai/gpt-oss-20b` and `moonshotai/kimi-k3` respond, while `meta/llama-3.1-8b-instruct` returns `410 Gone` and several older Qwen, Mistral, and Nemotron ids return `404`.

**3. Is it a limit, a pin or metering?** Three responses from the function are deliberate and are not outages.

| Status | Meaning | Fix |
| --- | --- | --- |
| `429` | The account used its hourly or daily cap, or (for a demo account) every demo account together used the shared one. | Wait, or raise `USAGE_LIMIT_HOUR` / `USAGE_LIMIT_DAY` (`USAGE_LIMIT_ANON_*` for demo accounts). |
| `400 unsupported prompt` | The system prompt the app sent does not match the function's pins. | `npm run sync-edge`, then redeploy the function. |
| `503 usage metering unavailable` | The function could not read or write `usage_events`. | Apply `0005_usage_tables.sql`, `0006_anonymous_usage.sql` if the caller is a demo account, and `0008_draft_kind.sql` for a text home draft. `USAGE_METERING=off` is the escape hatch for a private deployment. |

**4. Are you signed in?** Hosted mode is the proxy, and the proxy requires a Supabase user JWT. In browser local mode there is no token, so the proxy correctly refuses.

</details>

<details>
<summary>Measured behaviour</summary>

All numbers below are from live runs against `openai/gpt-oss-20b` on NVIDIA NIM, in the configuration
this repo ships. They are ranges across repeated runs, not a best run, because the honest answer is
that this model is inconsistent and the numbers move.

| Metric | Value |
| --- | --- |
| Intent routing, `npm run test:student` | 30 to 32 of 32 across repeated runs |
| Turns needing the code planner or a recovery path | 0 to 5 of 32, depending on provider load |
| Plan validity, first shot, `npm run eval` | **6 of 8** |
| Plan validity after one repair retry — what the app does | **8 of 8** |
| No medical claims / no scorekeeper language | 8 of 8 on every run |
| Latency, one combined call | 9 to 35s |
| Model output length | around 2.3k characters |

**A warning about measuring this yourself.** `npm run eval` reads `MODEL_API_KEY` from `.env` and prints
"model: NONE" if it cannot find it, because before that fix it silently measured the *template
planner* and reported a confident 8/8 that the model had nothing to do with. A green number that
measures nothing is worse than a red one, because it stops you looking. Check the `model:` line before
believing anything else in this table.

**Read the plan-validity row as two numbers, not one.** The first shot is valid 6 times in 8. The
repair retry recovers the other 2, so the user always ends up with a real plan from the model rather
than the code planner. Both numbers are live; if you see 5/8 *after* repair, something has regressed.

Latency is the genuinely weak number: 9 to 35 seconds, because this is a reasoning model working
through a 35k-character prompt. That bimodal spread is also the most instructive bug of the project —
the timeout was originally 30 seconds, the slowest call I could measure took 21, and so every call in
the slow tail was discarded as "could not reach the model" while the model was answering perfectly
well. Neither the router nor the model was broken. The budget was.

Closing the first-shot gap properly is future work, and schema-constrained decoding is the obvious
route: it would remove the possibility of invalid output rather than detect it afterwards. Until then
`templatePlan` is what makes the failure survivable, and it is not a toy — it writes a real day from
sleep targets, mess windows and actual sleep debt.

Latency is inherent to reasoning models on a long context, and it is why `reasoning_effort` matters.
At the default medium or high, the same call burned the entire token budget on reasoning and
returned zero content (41s, `finish_reason: length`), which surfaced as the unreachable banner. With
`reasoning_effort: 'low'` now the default, the same call returns full output in roughly 12s.

**What the live runs changed.** A harness that only ever ran against the template planner would have
passed while the real thing quietly failed. These three were found only by spending a key:

1. An empty model reply was treated as unrecoverable. gpt-oss sometimes spends the whole budget on
   reasoning and answers with nothing, so one retry now doubles the room. This was the single most
   common reason a real note fell through to the code planner.
2. A reply that arrived as plain sentences instead of the JSON envelope was thrown away, and the
   student got a generic schedule instead of the good answer the model had already written. Her
   prose is now kept as the reply.
3. The repair retry said "that was invalid" without saying what was missing, so a first greeting
   answered with small talk failed the retry and fell through too. It now names the missing field and
   shows the shape it wants.

4. The model sometimes emits JSON that will not parse: a stray quote, or a doubled closing brace
   after the understanding object. Because the classifier had already called the turn a
   conversation, the repair path was skipped entirely and a student who had typed three honest
   sentences got silence. An unreadable reply is now always retried, and if the retry is unreadable
   too, her reply is pulled out of the wreckage with a regex rather than replaced by a schedule.

The routing number also moved from 27/32 to 32/32, by fixing two things the harness had been quietly
scoring as failures: `could not` and `couldn't` were not recognised as a missed need even though
`cannot` was, so the README's own headline example only rescheduled the day for students who happened
to type the contraction; and "what now" was not heard as a request for a day.

One known miss, left visible on purpose: she still occasionally says "you missed dinner again" to a
student who told her they skipped dinner. The prompt bans that construction by name and she does it
anyway. It is reported by `npm run test:student` rather than quietly patched, because a rewriting rule
that decides what she "meant" is the kind of thing that quietly ruins everything else.

</details>

<details>
<summary>Privacy, honestly</summary>

- Notes are scrubbed **before they are stored**, not just before they are sent, so a name typed into a note never reaches the database. That is a stronger promise than the browser-side-only version, and it has a cost: your own history reads back with a few things replaced by `[email]` or `[name removed]`.
- The scrubber works by pattern, so it is only as good as a pattern. A name introduced with "my name is" is always caught, and a capitalised name after "I'm" usually is. A lowercase `im arun` reads exactly like `im tired` and is left alone, on the grounds that destroying the word a note was actually about is worse than letting one name through.
- The model never sees your name, email, or exact birth date, the schemas have no field where PII could land, and the edge proxy drops unknown keys.
- Hosted mode sends anonymized behavioral context to a third party API (NVIDIA NIM, open weight models). The app never sends a name, an email, or a birth date.
- Export or wipe all of your data from Settings at any time. Wipe also deletes conversations and digests.
- What you see in the history tab is exactly what the model saw. There is no separate raw copy kept anywhere.

</details>

<details>
<summary>SEO, thumbnail, and logo</summary>

Link previews read tags from `src/app.html` and never run JavaScript, so the Open Graph and Twitter Card tags live there rather than in `svelte:head`.

- The URL is already `https://momexe.vercel.app` across `canonical`, `og:url`, `og:image` and `twitter:image`. If you ever move it, change all four together — a canonical pointing somewhere else than the OG tags splits the signal.
- `static/og-image.svg` is the thumbnail source of truth at 1200x630. Edit it, then run `npm run og` to regenerate the PNG, since crawlers render the PNG.
- `static/favicon.svg` is the logo, the wobbling mug, also used as the apple touch icon. Replace it freely.
- Update the domain in `static/robots.txt` and `static/sitemap.xml`.

</details>

## Roadmap

- [x] Natural language check ins with negation aware extraction
- [x] Deterministic template planner fallback
- [x] Dual storage backends behind one interface
- [x] Intent routing between conversation and planning
- [x] Cross week memory with weekly digests
- [x] PII scrubbing on every outbound request
- [x] Voice pass with a ban list for scorekeeper language
- [x] Desktop widgets for sleep, meals, and day shape
- [x] Installable app, with in-app nudges before a meal window shuts and at wind-down
- [x] Push notifications while the app is closed (opt in, needs the setup above)
- [x] A first line to send home, in English or Hinglish, with nothing about the recipient kept
- [x] A Sunday note with the good things from the week, and nothing else
- [ ] Export conversations as JSON
- [ ] Weekly digest view in the history tab
- [ ] Decide whether local inference comes back, and if so where it lives

See [open issues](https://github.com/TheLinuxGuy-ssh/Mom.exe/issues) for the full list.

## Contributing

```bash
git clone https://github.com/TheLinuxGuy-ssh/Mom.exe.git
cd Mom.exe
npm install
npm run check && npm test
```

CI runs on every push and pull request and gates exactly those two commands plus a production build
with no environment variables, because the unconfigured local-mode path is the one that has to
always work. Nothing in CI needs a secret, a database, or a GPU.

Branch as `feat/short-slug`, `fix/short-slug`, or `docs/short-slug`. Conventional commit prefixes (`feat:`, `fix:`, `docs:`, `test:`) drive the changelog.

> [!IMPORTANT]
> If you touch `src/lib/llm/prompt.ts`, run `npm run eval` against the live model and paste the results in your pull request. Prompt changes are the easiest thing in this repo to break silently, because nothing in the type system catches them.

## Community and support

- Questions and ideas: [GitHub Discussions](https://github.com/TheLinuxGuy-ssh/Mom.exe/discussions)
- Bugs: [open an issue](https://github.com/TheLinuxGuy-ssh/Mom.exe/issues/new?labels=bug) with your Node version, whether Supabase was configured, and the note you sent.
- Security: see [SECURITY.md](SECURITY.md). Please do not open a public issue first.
- Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## Contributors

All contributions are welcome.

<a href="https://contrib.rocks/image?repo=TheLinuxGuy-ssh/Mom.exe"><img alt="Contributors to Mom.exe" src="https://contrib.rocks/image?repo=TheLinuxGuy-ssh/Mom.exe" width="500"></a>

## Star history

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=TheLinuxGuy-ssh/Mom.exe&type=Date&theme=dark&hide_border=true">
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=TheLinuxGuy-ssh/Mom.exe&type=Date&hide_border=true">
  <img alt="Star history for Mom.exe" src="https://api.star-history.com/svg?repos=TheLinuxGuy-ssh/Mom.exe&type=Date&hide_border=true" width="500">
</picture>

## License

[MIT](LICENSE). Built for a friend, for the Hacktoberfest Weekend Challenge.

## Acknowledgements

- [NVIDIA NIM](https://build.nvidia.com) for serving open weight models
- [Supabase](https://supabase.com) for Postgres, auth, and the edge proxy
- [LottieFiles](https://lottiefiles.com) for the landing animations
- [Svelte](https://svelte.dev) and [SvelteKit](https://kit.svelte.dev) for the framework
- [Tailwind CSS](https://tailwindcss.com) for styling
- [Caveat](https://fonts.google.com/specimen/Caveat) and [Archivo Black](https://fonts.google.com/specimen/Archivo+Black) for the handwriting and display faces
