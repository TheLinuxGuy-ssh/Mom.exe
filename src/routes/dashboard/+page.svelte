<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import History from 'lucide-svelte/icons/history';
	import House from 'lucide-svelte/icons/house';
	import Settings from 'lucide-svelte/icons/settings';
	import LogOut from 'lucide-svelte/icons/log-out';
	import type { Checkin, Message, Plan, PlanBlock, Profile } from '$lib/storage/types';
	import { situOf } from '$lib/storage/types';
	import { getStorage } from '$lib/storage';
	import { getSession, clearSession } from '$lib/auth/session';
	import { getAuthToken, getSessionUser, signOut as supabaseSignOut } from '$lib/auth/supabase';
	import { newVisitId } from '$lib/visit';
	import { emptyNoteMessage, hasSomethingToSend, shouldDismissChat } from '$lib/engine/prompt-rules';
	import { buildContext, buildTodayInfo, buildPriorPlan } from '$lib/engine/context';
	import { computeStats } from '$lib/engine/stats';
	import {
		heuristicExtract,
		mergeUnderstanding,
		mergeCheckinRow,
		hasAnySignal
	} from '$lib/engine/extract';
	import { scrubText } from '$lib/engine/scrub';
	import { daysAgoLocalDate, localDateInTz } from '$lib/engine/time';
	import { sketchFor, sketchIsStale } from '$lib/engine/sketch';
	import { marksFromFollowups } from '$lib/engine/marks';
	import {
		inTurn,
		mealKeyOf,
		mealsOwedByMarks,
		recordMealsEaten,
		type FillMode,
		type MealKey
	} from '$lib/engine/meal-marks';
	import { homeFacts } from '$lib/engine/home-text';
	import {
		buildWeeklyNote,
		knownDaysInWeek,
		noNoteMessage,
		weeklyDue,
		type WeeklyNote as WeeklyNoteData
	} from '$lib/engine/weekly';
	import { dismissWeek, loadWeekly } from '$lib/prefs';
import {
	DIGEST_BATCH,
	DIGEST_WEEKS,
	MEMORY_WINDOW,
	selectDigestBatches,
	toContextWindow
} from '$lib/engine/memory';
	import { generateFromNote } from '$lib/llm/generate';
	import Composer from '$lib/components/Composer.svelte';
import ConversationDialog from '$lib/components/ConversationDialog.svelte';

import SleepWidget from '$lib/components/SleepWidget.svelte';
import MealsWidget from '$lib/components/MealsWidget.svelte';
import DayShape from '$lib/components/DayShape.svelte';
import CatVisit from '$lib/components/CatVisit.svelte';
	import HomeTextDialog from '$lib/components/HomeTextDialog.svelte';
	import WeeklyNote from '$lib/components/WeeklyNote.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import Timeline from '$lib/components/Timeline.svelte';
	import SleepStrip from '$lib/components/SleepStrip.svelte';
	import MealStrip from '$lib/components/MealStrip.svelte';
	import MomRead from '$lib/components/MomRead.svelte';
	import Mascot from '$lib/components/Mascot.svelte';
	import DashboardSkeleton from '$lib/components/DashboardSkeleton.svelte';
	import PlanSkeleton from '$lib/components/PlanSkeleton.svelte';
	import { LONG_TOAST_MS, toast } from '$lib/stores/toast';
	import { invalidateNudges } from '$lib/nudges/browser';
	import { disablePush, reconcilePush } from '$lib/pwa/push-browser';

	let profile = $state<Profile | null>(null);
	let checkins = $state<Checkin[]>([]);
	let plan = $state<Plan | null>(null);
	/**
	 * A draft of today, drawn in code, shown only while there is no real plan. Never saved, and it
	 * lives apart from `plan` on purpose, so nothing that reads or writes the plan (marks, replans,
	 * the context sent to the model) can ever mistake it for one. See `engine/sketch.ts`.
	 */
	let sketch = $state<Plan | null>(null);
	let marks = $state<Record<string, 'yes' | 'no'>>({});
	let messages = $state<Message[]>([]);
	/**
	 * One conversation per opening the app. Reopening starts a clean chat box, which is what
	 * actually happened: they closed it. The transcript is not lost, it is filed under this id in
	 * the history, and the context engine below still reads the last 20 messages across every
	 * session, so mom carries the thread forward even though the screen starts empty.
	 */
	let sessionId = $state(newVisitId());
	let chatOpen = $state(false);
	/** the text-home dialog: from the header, a social block, the cat, or a link to /dashboard?home=1 */
	let homeOpen = $state(false);
	/**
	 * The Sunday note, when there is one to show: up to two good things from the week, each with how
	 * many days it is about. Read only on a Sunday it has not been put away, or when asked for by name
	 * with /dashboard?week=1. See `engine/weekly.ts` for what it will and will not say.
	 */
	let weekly = $state<WeeklyNoteData | null>(null);
	/** signing out is easy to do by accident from a row of small icon buttons */
	let askSignOut = $state(false);
	let now = $state(new Date());
	let busy = $state(false);
	let loading = $state(true);
	let waited = $state(0);

	const session = getSession();
	/** a throwaway account from /demo: its history is invented and it cannot be signed back into */
	const isDemo = session?.demo === true;
	const today = $derived(profile ? localDateInTz(profile.timezone, now) : '');
	const todayCheckin = $derived(checkins.find((c) => c.local_date === today) ?? null);
	/** the good news in today's check-in, which is all the text-home draft is ever shown of it */
	const todayGoodNews = $derived(homeFacts(todayCheckin));

	/**
	 * Only this visit's lines, so reopening the app opens an empty conversation. `messages` still
	 * holds everything, because that is what the context window and the history are built from.
	 * Newest-first, which is what the dialog expects and reverses for display.
	 */
	const sessionMessages = $derived(messages.filter((m) => m.session_id === sessionId));

	/**
	 * What they just typed, shown while she is still reading it. The exchange is only written to
	 * storage once the model has answered, which is 5-15s later, so without this the student's own
	 * message would appear at the same moment as her reply and the wait would look like nothing
	 * happened. This is the echo of a message that already exists; the dialog retires it as soon as
	 * the stored copy arrives, matched by text and time.
	 */
	let pendingChat = $state<Message | null>(null);
	let flipping = $state(false);
	let signingOut = $state(false);

	$effect(() => {
		const timer = setInterval(() => (now = new Date()), 15000);
		return () => clearInterval(timer);
	});

	/**
	 * Midnight, handled. The clock ticks every 15s so `today` moves on, but nothing re-read: the
	 * page went on showing yesterday's plan, yesterday's check-in and a conversation thread about
	 * yesterday, with no way to get to today without a reload. A new day is also a new visit, since
	 * the chat panel is meant to open onto the current sitting and nothing older.
	 */
	let lastDay = $state('');
	$effect(() => {
		const day = today;
		if (!day || !profile) return;
		if (lastDay === '') {
			lastDay = day;
			return;
		}
		if (day === lastDay) return;
		lastDay = day;
		sessionId = newVisitId();
		// a Sunday may have just begun, or just ended, with the page still open
		void refresh().then(() => readWeekly());
	});

	$effect(() => {
		if (!busy) {
			waited = 0;
			return;
		}
		const timer = setInterval(() => (waited += 1), 1000);
		return () => clearInterval(timer);
	});

	// A sketch with nothing in flight is built from "now", so a tab left open for an hour would show
	// a day that started an hour ago. Remade when it gets old. Untracked, because the write below
	// must not feed back into the effect that decided to make it.
	$effect(() => {
		void now;
		untrack(() => {
			if (busy || plan || !sketch || !sketchIsStale(sketch, now)) return;
			settleSketch();
		});
	});

	onMount(async () => {
		if (!session) {
			goto('/login');
			return;
		}
		// signing in does not reload the page, so the first check at start-up may have been for nobody.
		// It does nothing the second time for the same account
		void reconcilePush();
		try {
			if (session.mode === 'supabase') {
				await getSessionUser();
			}
			const storage = getStorage();
			const p = await storage.getProfile(session.userId).catch(() => null);
			if (!p) {
				goto('/onboarding');
				return;
			}
			profile = p;
			await refresh();
			const preview = openFromLink();
			await readWeekly(preview);
		} finally {
			// loading is cleared whatever happens above. one rejected read used to leave the page on
			// its skeleton forever, which looks exactly like the app is still thinking
			loading = false;
		}
	});

	/**
	 * `/dashboard?home=1` opens the text-home dialog, which is what a link to it from anywhere else (a
	 * nudge, a message, a bookmark) points at, and `/dashboard?week=1` asks for this week's note on any
	 * day, which is what settings links to. The parameters are dropped once they have done their job, so
	 * a reload does not do it again. Returns whether this week's note was asked for.
	 */
	function openFromLink(): boolean {
		const params = new URLSearchParams(window.location.search);
		const home = params.get('home') === '1';
		const week = params.get('week') === '1';
		if (!home && !week) return false;
		if (home) homeOpen = true;
		void goto('/dashboard', { replaceState: true, noScroll: true, keepFocus: true });
		return week;
	}

	/**
	 * Looks for this week's note. The two extra reads it needs (which wind-downs were marked) happen
	 * only when the note is due, so an ordinary day costs nothing, and nothing that goes wrong in here
	 * can take the dashboard with it: a note is a nicety, not a dependency.
	 */
	async function readWeekly(preview = false): Promise<void> {
		weekly = null;
		if (!session || !profile) return;
		const tz = profile.timezone;
		const todayStr = localDateInTz(tz);
		const saved = loadWeekly();
		if (!weeklyDue({ today: todayStr, on: saved.on, dismissed: saved.dismissed, preview })) return;
		try {
			const storage = getStorage();
			const userId = session.userId;
			const followups = await storage
				.listPlans(userId, 14)
				.then((plans) => storage.listFollowups(userId, plans.map((p) => p.id)))
				.catch(() => []);
			weekly = buildWeeklyNote(checkins, followups, tz, todayStr);
		} catch (err) {
			console.error(err);
			weekly = null;
		}
		// asked for by name, so silence would look like a broken link. Neither answer is a verdict
		if (preview && !weekly) toast(noNoteMessage(knownDaysInWeek(checkins, todayStr)));
	}

	function putWeeklyAway(): void {
		if (weekly) dismissWeek(weekly.week);
		weekly = null;
	}

	/**
	 * Each read degrades on its own. The dashboard is assembled from four separate calls, and if
	 * any one of them throws the student gets an empty page with no explanation at all — losing the
	 * chat history is a nuisance, losing the plan while the week strip still renders is confusing,
	 * and neither is worth a blank screen. So a failed read keeps the screen it can still draw.
	 */
	async function refresh(): Promise<void> {
		if (!session || !profile) return;
		const storage = getStorage();
		const tz = profile.timezone;
		const todayStr = localDateInTz(tz);
		checkins = await storage
			.listCheckins(session.userId, daysAgoLocalDate(tz, 14))
			.catch(() => []);
		plan = await storage.getActivePlan(session.userId, todayStr).catch(() => null);
		if (plan) {
			await loadMarks(plan.id);
			await catchUpMeals(plan);
		}
		// before the messages are read, which are slower and nothing to do with it: there should be
		// no frame in which there is neither a plan nor a draft of one
		settleSketch();
		// a meal logged, a new plan, a replan: whatever just happened may change what she should say
		// next, so what she last read is out of date. (Marking a block is the one change that does not
		// end in a refresh, and invalidates for itself.)
		invalidateNudges();
		messages = await storage.listMessages(session.userId, 200).catch(() => []);
	}

	/**
	 * Keeps the sketch honest. None once a real plan exists; otherwise a draft of today from what is
	 * already loaded, which is what the dashboard shows instead of an empty state. Called wherever
	 * the answer to "is there a plan?" may have changed.
	 */
	function settleSketch(): void {
		sketch = plan || !profile ? null : sketchFor({ profile, checkins, now: new Date() });
	}

	async function loadMarks(planId: string): Promise<void> {
		if (!session) return;
		const rows = await getStorage()
			.listFollowups(session.userId, [planId])
			.catch(() => []);
		// the same reading the nudge scheduler uses, so what is drawn as marked and what she leaves
		// alone are never two different answers
		marks = marksFromFollowups(rows);
	}

	/**
	 * Ticks and the catch-up below both read the day's row, add to it and write it back, so they take
	 * turns: a second tick a moment after the first must read the row the first wrote, not the one
	 * before it, or the first meal goes back to unknown.
	 */
	const mealTurn = inTurn();

	/**
	 * Records meals as eaten on the day's check-in and puts the saved row on screen. The strip, the
	 * seven-day grid and "mom read:" all draw from the check-ins, which is why a tick on the plan used
	 * to leave them saying "?". See `engine/meal-marks.ts` for what a tick does and does not claim.
	 */
	async function saveMeals(date: string, keys: readonly MealKey[], mode: FillMode): Promise<void> {
		if (!session) return;
		const userId = session.userId;
		const saved = await mealTurn(() => recordMealsEaten({ storage: getStorage(), userId }, date, keys, mode));
		if (!saved) return;
		checkins = [...checkins.filter((c) => c.local_date !== saved.local_date), saved].sort((a, b) =>
			a.local_date < b.local_date ? -1 : 1
		);
		// what she last read about today's meals is out of date, and a meal she has now been told about
		// is one she must not ask after
		invalidateNudges();
	}

	/**
	 * Meals ticked before a tick recorded its meal, or whose meal did not save, still count. Runs on
	 * every refresh and writes only when a marked meal is one the day's row knows nothing about, so
	 * most of the time it reads and does nothing. A meal she has since marked missed stays missed.
	 */
	async function catchUpMeals(p: Plan): Promise<void> {
		if (!profile) return;
		const owed = mealsOwedByMarks(p.output.blocks, marks, profile.mess);
		if (owed.length === 0) return;
		const row = checkins.find((c) => c.local_date === p.local_date);
		if (owed.every((k) => row?.meals?.[k] != null)) return;
		try {
			await saveMeals(p.local_date, owed, 'unknown');
		} catch (err) {
			// best effort and silent: nothing was asked of the student, and the next refresh tries again
			console.error(err);
		}
	}

	function applyRemoved(
		patch: ReturnType<typeof heuristicExtract>,
		removedKeys: string[]
	): ReturnType<typeof heuristicExtract> {
		for (const key of removedKeys) {
			if (key.startsWith('meals.')) {
				const slot = key.split('.')[1] as 'b' | 'l' | 's' | 'd';
				if (patch.meals) patch.meals[slot] = null;
			} else if (key.startsWith('disturbance.')) {
				const d = key.split('.')[1];
				patch.disturbances = patch.disturbances.filter((x) => x !== d);
			} else {
				(patch as unknown as Record<string, unknown>)[key] = null;
			}
		}
		return patch;
	}

	async function runOneShot(note: string | null, quick: string | null, removedKeys: string[]): Promise<boolean> {
		if (!session || !profile || busy) return false;
		busy = true;
		try {
			return await planOnce(note, quick, removedKeys);
		} finally {
			busy = false;
		}
	}

	/**
	 * The actual planning work, with no re-entrancy guard of its own. A chat that hands off to a
	 * replan runs while the chat turn is still marked busy, so going through runOneShot would
	 * bounce off its guard and the replan would silently never happen.
	 */
	/**
	 * `fromHandoff` means the caller already logged the student's line as chat and is replanning
	 * off the back of it, so the placeholder "asked for a fresh plan" would put their words in the
	 * log twice.
	 */
	async function planOnce(
		note: string | null,
		quick: string | null,
		removedKeys: string[],
		fromHandoff = false
	): Promise<boolean> {
		if (!session || !profile) return false;
		// A draft of the day goes on screen now, before any storage read or model call, built in code
		// from what the note already says. The model's plan replaces it when it lands. Only when there
		// is no plan: an existing one stays readable instead, with a chip saying it is being redone.
		if (!plan) sketch = sketchFor({ profile, checkins, note, quick, removedKeys, now: new Date() });
		try {
			const storage = getStorage();
			const tz = profile.timezone;
			const todayStr = localDateInTz(tz);

			const allCheckins = await storage.listCheckins(session.userId, daysAgoLocalDate(tz, 14));
			const todayCheck = allCheckins.find((c) => c.local_date === todayStr) ?? null;
			const todayInfo = buildTodayInfo(profile, todayCheck, tz);
			const followups = await storage.listFollowups(
				session.userId,
				await storage.listPlans(session.userId, 10).then((ps) => ps.map((p) => p.id))
			);
			const stats = computeStats(allCheckins, followups, tz, todayStr);
			const priorPlan = buildPriorPlan(plan, marks, new Date(), tz);

			// conversation memory: recent window verbatim, older weeks as digests, and
			// anything that has aged out of both queued for summarising on this same call
			const stored = await storage.listMessages(session.userId, 200);
			// four weeks go into the model's context; the full history is what says which weeks
			// have already been summarized, and passing only four made old weeks re-digest forever
			const digests = await storage.listWeekDigests(session.userId, DIGEST_WEEKS);
			const knownDigestWeeks = await storage.listWeekDigests(session.userId, 52);
			const conversation = {
				recent: toContextWindow(stored, MEMORY_WINDOW),
				older_digests: digests.map((d) => ({ week_start: d.week_start, text: d.content })),
				to_digest: selectDigestBatches(stored, knownDigestWeeks, MEMORY_WINDOW, DIGEST_BATCH, todayStr)
			};

			const { payload: ctxPayload, basis } = buildContext(
				profile,
				allCheckins,
				followups,
				todayInfo,
				new Date(),
				priorPlan,
				conversation
			);

			const authToken = await getAuthToken();
			const result = await generateFromNote({
				note,
				context: ctxPayload,
				profile,
				stats,
				today: todayInfo,
				authToken
			});

			// Facts are worth keeping even when the note was only conversation: if they said
			// they slept four hours mid-chat, today should know that.
			const heur = applyRemoved(heuristicExtract(note ?? ''), removedKeys);
			if (quick) heur.quick = quick as 'rough' | 'okay' | 'great';
			const merged = mergeUnderstanding(heur, result.understanding, quick);
			const hasNewFacts = hasAnySignal(merged);

			if ((note || quick || hasNewFacts) && result.intent === 'plan') {
				const row = mergeCheckinRow(todayCheck, merged, note ?? '', todayStr, removedKeys);
				await storage.upsertCheckin(session.userId, row);
			} else if (hasNewFacts && note) {
				// chat: record the note so the pattern sticks, but do not let the chat itself
				// stand in for a check-in the student did not intend as one
				const row = mergeCheckinRow(todayCheck, merged, '', todayStr, removedKeys);
				await storage.upsertCheckin(session.userId, row);
			}

			await persistDigest(storage, result.digest);

			if (result.intent === 'chat') {
				await logExchange(storage, {
					date: todayStr,
					role: 'user',
					kind: 'chat',
					content: note ?? ''
				});
				// she decided the day needs redoing: get the chat out of the way first, so the plan
				// lands on a clean dashboard rather than behind a dialog the student has to close.
				// Checked before logging her reply, because the replan logs the plan as the answer and
				// writing this line out as well printed the same answer twice.
				if (result.handoff === 'replan') {
					closeChat();
					await planOnce(null, null, [], true);
					return true;
				}

				if (result.advice) {
					await logExchange(storage, {
						date: todayStr,
						role: 'mom',
						kind: 'chat',
						content: result.advice
					});
				}
				await refresh();

				if (!result.advice) {
					if (result.refused && result.fallbackReason) {
						// turned away by a usage cap. Her own line says when to come back or what to do
						// instead, which "could not reach the model, try again" would have buried
						toast(result.fallbackReason, 'warn', LONG_TOAST_MS);
					} else {
						toast(result.fallbackReason ? 'mom could not reach the model, try again' : 'mom had nothing to say', 'warn');
					}
					return false;
				}

				chatOpen = true;
				return true;
			}

			if (!result.output) {
				toast(result.fallbackReason ?? 'could not plan right now', 'warn');
				return false;
			}

			if (note || quick || hasNewFacts) {
				const row = mergeCheckinRow(todayCheck, merged, note ?? '', todayStr, removedKeys);
				await storage.upsertCheckin(session.userId, row);
			}

			const saved = await storage.savePlan(session.userId, {
				local_date: todayStr,
				as_of: new Date().toISOString(),
				context_snapshot: { ...ctxPayload, note_understanding: result.understanding },
				output: { ...result.output, advice: result.advice ?? undefined },
				basis,
				model_id: result.model_id,
				fallback_reason: result.fallbackReason ?? null,
				supersedes_plan_id: plan?.id ?? null
			});

			if (!fromHandoff) {
				await logExchange(storage, {
					date: todayStr,
					role: 'user',
					kind: note ? 'note' : 'replan',
					content: note ?? '(asked for a fresh plan)'
				});
			}

			// One reply in the conversation, never two. Writing advice AND summary into one stored
			// message is what made her look like she was answering twice: the two fields routinely
			// say the same thing in different words, and joined together they pass the length at
			// which a reply is split into bubbles, so a single line came out as two on screen.
			// Take whichever she actually wrote; the plan itself is on the timeline either way.
			const replyInChat = result.advice?.trim() || saved.output.summary.trim();
			if (replyInChat) {
				await logExchange(storage, {
					date: todayStr,
					role: 'mom',
					kind: 'replan',
					content: replyInChat
				});
			}

			plan = saved;
			marks = {};
			await refresh();

			// Get out of the way once the new day is actually on the timeline.
			//
			// Asking for a change from inside the conversation is the ordinary way to use this app,
			// and `intentHint` decides "shift my dinner to 9pm" is a planning request in code, before
			// any model is asked. So this branch, not the handoff one above, is where a chat-submitted
			// replan lands — which left the student staring at a dialog covering the plan she had just
			// rewritten, with no way to tell it had happened. They had to close it themselves.
			//
			// Deliberately not model-driven. A `dismiss` flag would mean a prompt instruction, a schema
			// field, and a new way to fail, all to be told something this function already knows: it
			// is holding the saved plan. The rule itself is `shouldDismissChat`, which is tested,
			// because this component is not.
			if (shouldDismissChat({ chatOpen, planSaved: true })) closeChat();

			if (result.usedTemplate) {
				toast('planned in code. the model was unreachable', 'warn');
			} else {
				toast('noted. planned.');
			}
			return true;
		} catch (e) {
			toast(e instanceof Error ? e.message : 'could not reach mom, try again', 'warn');
			return false;
		} finally {
			// whichever way it ended: no sketch once a plan exists, and back to the idle draft when
			// there is still none (a chat answer, or a failure), so the note-aware draft does not
			// linger under a label that says it came from setup answers alone
			settleSketch();
		}
	}

	async function submitNote(payload: { text: string; quick: string | null; removedKeys: string[] }): Promise<boolean> {
		const raw = payload.text.trim();
		// The composer already refuses this, and it is checked again here on purpose: this is the
		// only boundary between a student's keystrokes and a paid model round trip, and the composer
		// is a component that can be edited without anyone reading this file.
		if (!hasSomethingToSend(raw, payload.quick)) {
			toast(emptyNoteMessage(), 'warn');
			return false;
		}
		return runOneShot(scrubText(raw) || null, payload.quick, payload.removedKeys);
	}

	/**
	 * One place closes the chat, so the handoff and the close button can never disagree about
	 * whether it is open.
	 */
	function closeChat(): void {
		chatOpen = false;
	}

	/**
	 * A line typed inside the conversation. Same single path as the composer: she decides
	 * whether this is talk or a request to replan, and the dialog opens or hands off on her
	 * answer rather than the student choosing a mode first.
	 */
	async function submitChat(text: string): Promise<boolean> {
		// punctuation and "idk" are what arrive when someone hits enter without really typing. the
		// classifier sends those to the planner, which would burn a plan generation and overwrite a
		// good one with a reply to nothing
		const trimmed = text.trim();
		if (trimmed === '' || /^[.!?…\s]+$/.test(trimmed) || /^(idk|idc|lol|hmm+|huh)\b/i.test(trimmed)) {
			return false;
		}
		// on screen before the model is even called, so the wait reads as her thinking rather than
		// as a dead button
		pendingChat = {
			id: `pending-${Date.now()}`,
			user_id: session?.userId ?? '',
			local_date: profile ? localDateInTz(profile.timezone, now) : '',
			role: 'user',
			kind: 'chat',
			content: scrubText(trimmed),
			created_at: new Date().toISOString(),
			session_id: sessionId
		};
		try {
			return await runOneShot(scrubText(trimmed), null, []);
		} finally {
			// whatever happened, the echo has done its job: either the stored copy has taken over, or
			// the exchange failed and there is nothing to show for it
			pendingChat = null;
		}
	}

	async function flipMeal(slot: 'b' | 'l' | 's' | 'd'): Promise<void> {
		if (!session || !profile || !todayCheckin || flipping) return;
		const meals = { ...(todayCheckin.meals ?? { b: null, l: null, s: null, d: null }) };
		meals[slot] = meals[slot] === true ? false : true;
		const { id: _id, user_id: _u, created_at: _c, ...rest } = todayCheckin;
		// show the tap immediately, then put it back if the write failed. the tap used to await an
		// unguarded write, so a dropped connection looked exactly like the app ignoring you
		const previous = todayCheckin;
		const shown = { ...previous, meals };
		checkins = checkins.map((c) => (c.local_date === today ? shown : c));
		flipping = true;
		try {
			await getStorage().upsertCheckin(session.userId, { ...rest, meals, source: 'note' });
		} catch (err) {
			console.error(err);
			checkins = checkins.map((c) => (c.local_date === today ? previous : c));
			toast('could not save that. check your connection.', 'warn');
			return;
		} finally {
			flipping = false;
		}
		await refresh();
	}

	async function markBlock(block: PlanBlock, followed: 'yes' | 'no'): Promise<void> {
		if (!session || !plan) return;
		const ref = `${block.start}-${block.end}`;
		const previous = marks[ref];
		// the day this plan is for, taken now: a replan can land while the mark is being saved
		const day = plan.local_date || today;
		marks = { ...marks, [ref]: followed };
		try {
			await getStorage().saveFollowups(session.userId, plan.id, [
				{ action: block.action, block_ref: ref, followed }
			]);
			// she leaves a marked block alone, so what she last read is now wrong. This path does not
			// go through `refresh`, which is why it has to say so itself.
			invalidateNudges();
		} catch {
			// put it back. leaving the mark on screen told the planner a block was done or skipped
			// when storage says it never was, and the student could not see that it had not saved
			const rolled = { ...marks };
			if (previous === undefined) delete rolled[ref];
			else rolled[ref] = previous;
			marks = rolled;
			toast('could not save that', 'warn');
			return;
		}

		// a meal task done is a meal eaten. Skipped says nothing about the meal, so only a yes goes on
		// to the day's meals, and under the plan's own date: a tab left open past midnight still shows
		// yesterday's plan, and what she ate with it belongs to yesterday
		if (followed !== 'yes') return;
		const meal = mealKeyOf(block, profile?.mess);
		if (!meal) return;
		try {
			await saveMeals(day, [meal], 'overwrite');
		} catch (err) {
			console.error(err);
			toast('marked it, but the meal did not save. check your connection.', 'warn');
		}
	}

	/**
	 * Digests are best-effort: if the model call came back with them we store them, and if
	 * saving fails the raw messages are still on disk, so nothing is actually lost and the
	 * next call simply tries again.
	 */
	async function persistDigest(storage: ReturnType<typeof getStorage>, digest: { week: string; text: string }[]): Promise<void> {
		if (!session || digest.length === 0) return;
		for (const d of digest) {
			try {
				await storage.saveWeekDigest(session.userId, { week_start: d.week, content: d.text });
			} catch {
				// one week failing must not abandon the rest. the raw messages are still on disk and
				// the week is simply uncovered, so it gets picked up on a later call
				continue;
			}
		}
	}

	async function logExchange(
		storage: ReturnType<typeof getStorage>,
		row: { date: string; role: 'user' | 'mom'; kind: Message['kind']; content: string }
	): Promise<void> {
		if (!session) return;
		const content = row.content.trim();
		if (!content) return;
		try {
			await storage.appendMessages(session.userId, [
				{
					local_date: row.date,
					role: row.role,
					kind: row.kind,
					content: content.slice(0, 2000),
					session_id: sessionId
				}
			]);
		} catch {
			/* the conversation log is a convenience, never a blocker for the plan */
		}
	}

	/** `to` is where they land afterwards: the demo strip sends people to /demo or /login instead */
	async function signOut(to = '/'): Promise<void> {
		askSignOut = false;
		signingOut = true;
		try {
			// first, while the session can still tell the server to forget this device. Otherwise she
			// would keep nudging a phone whose owner has signed out
			await disablePush();
			await supabaseSignOut();
		} catch (err) {
			// the local session is cleared either way. leaving the student on the dashboard because
			// a network call failed is the one outcome worse than an ambiguous server state
			console.error(err);
		} finally {
			signingOut = false;
			clearSession();
			await goto(to);
		}
	}
</script>

<svelte:head><title>Today — Mom.exe</title></svelte:head>

{#if loading}
	<DashboardSkeleton />
{:else if profile}
<CatVisit ontext={() => (homeOpen = true)} />
	<div
		class="mx-auto w-[min(1180px,calc(100%-1.5rem))] py-6
			xl:grid xl:grid-cols-[240px_minmax(0,880px)_240px] xl:gap-8 xl:items-start h-full"
	>
		<aside class="hidden xl:block space-y-5">
			<SleepWidget {checkins} {today} target={7.5} />
			<MealsWidget {checkins} {today} />
		</aside>

		<div class="space-y-8 min-w-0">
			{#if isDemo}
				<div
					class="rounded-2xl border-2 border-ink bg-yellow px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
					role="note"
				>
					<p class="text-xs font-bold leading-snug">
						{#if session?.mode === 'supabase'}
							demo account. the history is made up; what she says back is real.
						{:else}
							demo account. the history is made up and stays in this browser.
						{/if}
					</p>
					<div class="flex items-center gap-3 text-xs font-black">
						<button
							type="button"
							class="underline cursor-pointer disabled:opacity-50"
							disabled={signingOut}
							onclick={() => void signOut('/demo')}
						>
							another persona
						</button>
						<button
							type="button"
							class="btn !bg-lime !rounded-full px-3 py-1.5"
							disabled={signingOut}
							onclick={() => void signOut('/login')}
						>
							start for real
						</button>
					</div>
				</div>
			{/if}

			<header class="flex items-center justify-between gap-3">
				<div>
					<p class="font-display text-xl tracking-tight uppercase select-none">Mom.exe</p>
					<p class="text-[11px] font-bold text-mute">hi {profile.display_name || 'beta'}</p>
				</div>
				<div class="flex items-center gap-2">
					<button
						type="button"
						class="btn !rounded-full p-2.5"
						title="text home"
						aria-label="text home"
						onclick={() => (homeOpen = true)}
					><House class="w-4 h-4" /></button
					>
					<a href="/history" class="btn !rounded-full p-2.5" title="plan history"><History class="w-4 h-4" /></a>
					<a href="/settings" class="btn !rounded-full p-2.5" title="settings"><Settings class="w-4 h-4" /></a>
					<button
						type="button"
						class="btn !rounded-full p-2.5"
						title="log out"
						aria-label="log out"
						onclick={() => (askSignOut = true)}
					><LogOut class="w-4 h-4" /></button
					>
				</div>
			</header>

			{#if weekly}
				<WeeklyNote note={weekly} ondismiss={putWeeklyAway} />
			{/if}

			<Composer busy={busy} onsubmit={submitNote} />


			{#if todayCheckin && (todayCheckin.quick || todayCheckin.notes || todayCheckin.sleep_hours != null || todayCheckin.meals)}
				<div class="{busy ? 'opacity-25 pointer-events-none' : ''} transition-opacity">
					<MomRead checkin={todayCheckin} onflip={(slot) => void flipMeal(slot)} />
				</div>
			{/if}

			{#if plan}
				<div class="plan-in">
					<Timeline {plan} {now} tz={profile.timezone} {marks} {busy} {waited} onmark={markBlock} ontext={() => (homeOpen = true)} situation={situOf(profile.situation)} />
				</div>
			{:else if sketch}
				<!-- a draft of the day, drawn in code, so there is something to read while the model works.
				     it has no marks to give and is never saved; the real plan replaces it (engine/sketch.ts) -->
				<div class="plan-in">
					<Timeline plan={sketch} {now} tz={profile.timezone} marks={{}} {busy} {waited} onmark={markBlock} ontext={() => (homeOpen = true)} situation={situOf(profile.situation)} />
				</div>
			{:else if busy}
				<PlanSkeleton
					counter={waited}
					note="open-weight models think for 10-25s before answering. if it takes too long, i plan in code instead and you still get a real plan."
				/>
			{:else}
				<div class="grid place-items-center gap-4 py-8 text-center">
					<Mascot size={220} labels={false} />
					<div class="max-w-sm">
						<p class="font-display text-2xl uppercase tracking-tight">NO PLAN YET.</p>
						<p class="text-sm font-semibold text-mute mt-1 leading-relaxed">
							You do not need to log anything first. Write a note above, or just hit the button and mom
							plans around your setup answers.
						</p>
					</div>
				</div>
			{/if}

			<footer class="card !rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 xl:hidden">
				<MealStrip meals={todayCheckin?.meals ?? null} />
				<SleepStrip {checkins} {today} />
			</footer>

				<p class="text-center text-[11px] font-semibold text-mute">
					wellness coach, not medical advice. missing days are unknown, never zero.
				</p>
			</div>

		<aside class="hidden xl:block space-y-5">
			<DayShape blocks={(plan ?? sketch)?.output.blocks ?? []} />
		</aside>
	</div>

	<!--
		Both dialogs sit out here at the top level of the page, never inside the grid above. Mounted
		nested, the dimmer was cut off partway down the screen; at depth 0 — where the logout dialog
		already lived — it covers the page. Nothing in the CSS explains the difference, so rather than
		guess, every dialog in the app is mounted at depth 0 and shares one backdrop via `Modal`.
	-->
	<ConversationDialog
		open={chatOpen}
		messages={sessionMessages}
		pending={pendingChat}
		{busy}
		{waited}
		onsubmit={submitChat}
		onclose={closeChat}
	/>

	<HomeTextDialog open={homeOpen} onclose={() => (homeOpen = false)} facts={todayGoodNews} />

	<ConfirmDialog
		open={askSignOut}
		title="log out?"
		confirmLabel="log out"
		busy={signingOut}
		onconfirm={() => void signOut()}
		oncancel={() => (askSignOut = false)}
	>
		{#if isDemo}
			This is a demo account, so logging out drops it for good. To keep exploring, pick another
			persona or start for real from the strip at the top instead.
		{:else}
			Your check-ins and plans will be here when you return.
		{/if}
	</ConfirmDialog>
{/if}