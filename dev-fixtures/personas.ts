import type { Checkin, CheckinInput, PlanOutput, Profile, ProfileInput, Storage } from '../src/lib/storage/types';
import { situOf } from '../src/lib/storage/types';
import { buildTodayInfo, basisFor } from '../src/lib/engine/context';
import { computeStats } from '../src/lib/engine/stats';
import { hhmmToMin, localDateInTz, minToHHMM, nowMinutesInTz } from '../src/lib/engine/time';

interface Persona {
	key: string;
	label: string;
	profile: ProfileInput;
	checkins: (dayOffset: number) => CheckinInput[];
}

function baseProfile(over: Partial<ProfileInput> = {}): ProfileInput {
	return {
		display_name: 'demo student',
		situation: 'student_hostel',
		birth_year: 2004,
		height_cm: null,
		weight_kg: null,
		class_start: '09:00',
		target_bed: '23:30',
		target_wake: '07:00',
		chronotype: 'night',
		roommates: 'shared_noisy',
		mess: { breakfast: '07:30-09:30', lunch: '12:30-14:30', dinner: '19:30-21:30' },
		diet_pref: 'veg',
		allergies: [],
		caffeine: 'low',
		timezone: 'Asia/Kolkata',
		...over
	};
}

function dateAgo(tz: string, n: number): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() - n * 86400000));
}

export const PERSONAS: { key: string; label: string; build: (tz: string) => { profile: ProfileInput; checkins: CheckinInput[] } }[] = [
	{
		key: 'fresh',
		label: 'Fresh start (1 check-in)',
		build: (tz) => ({
			profile: baseProfile(),
			checkins: [
				{
					local_date: dateAgo(tz, 1),
					quick: 'okay',
					sleep_hours: 6,
					slept_at: '00:45',
					woke_at: '06:45',
					meals: { b: false, l: true, s: true, d: true },
					mood: null,
					notes: 'first week, mess breakfast was closed',
					source: 'note'
				}
			]
		})
	},
	{
		key: 'night-owl',
		label: 'Night Owl (10 days)',
		build: (tz) => ({
			profile: baseProfile({ caffeine: 'high_late' }),
			checkins: Array.from({ length: 10 }, (_, i) => {
				const ago = 10 - i;
				const drift = 60 + i * 9;
				const sleep = 4.2 + ((i * 7) % 10) * 0.18;
				return {
					local_date: dateAgo(tz, ago),
					quick: i % 3 === 0 ? 'rough' : 'okay',
					sleep_hours: Math.round(sleep * 10) / 10,
					slept_at: `${String(1 + Math.floor(drift / 60)).padStart(2, '0')}:${String(drift % 60).padStart(2, '0')}`,
					woke_at: '07:40',
					meals: { b: false, l: true, s: i % 3 !== 0, d: i % 2 === 0 },
					mood: 3,
					notes: i % 2 === 0 ? 'roommates gaming till 2' : 'coffee at 11pm again',
					source: 'note'
				} satisfies CheckinInput;
			})
		})
	},
	{
		key: 'exam-crunch',
		label: 'Exam Crunch',
		build: (tz) => ({
			profile: baseProfile(),
			checkins: Array.from({ length: 5 }, (_, i) => ({
				local_date: dateAgo(tz, 5 - i),
				quick: i < 3 ? 'rough' : 'okay',
				sleep_hours: 4.5,
				slept_at: '03:00',
				woke_at: '07:30',
				meals: { b: false, l: true, s: true, d: false },
				mood: 2,
				notes: i === 0 ? 'DSA assignment due tomorrow' : 'grinding for exam',
				source: 'note'
			}) satisfies CheckinInput)
		})
	},
	{
		key: 'ghost',
		label: 'Ghost (stale data)',
		build: (tz) => ({
			profile: baseProfile(),
			checkins: [
				{
					local_date: dateAgo(tz, 12),
					quick: 'okay',
					sleep_hours: 6.5,
					slept_at: '23:50',
					woke_at: '06:20',
					meals: { b: true, l: true, s: false, d: true },
					mood: null,
					notes: null,
					source: 'note'
				}
			]
		})
	},
	{
		// a working person's demo, so the personalisation is visible end to end: the timeline
		// calls their work 'Work' and 'Focus block', the planner speaks office hours and lunch
		// breaks, and nothing in their plan mentions a mess or a semester.
		key: 'nine-to-five',
		label: 'Nine to five (10 days)',
		build: (tz) => ({
			profile: baseProfile({
				display_name: 'demo worker',
				situation: 'work_office',
				chronotype: 'morning',
				roommates: 'own_room',
				caffeine: 'high_late',
				mess: { breakfast: '08:00-09:00', lunch: '13:00-14:00', dinner: '20:00-22:00' }
			}),
			checkins: Array.from({ length: 10 }, (_, i) => {
				const ago = 10 - i;
				const rough = i === 2 || i === 7;
				return {
					local_date: dateAgo(tz, ago),
					quick: rough ? 'rough' : 'okay',
					sleep_hours: rough ? 4.8 : 6.2,
					slept_at: rough ? '01:40' : '00:10',
					woke_at: '07:30',
					meals: { b: i % 3 !== 0, l: !rough, s: i % 2 === 0, d: true },
					mood: rough ? 2 : 4,
					notes: rough
						? 'standup went long, head straight into meetings'
						: i % 3 === 0
							? 'skipped lunch again, client call over it'
							: 'gym after work today',
					source: 'note'
				} satisfies CheckinInput;
			})
		})
	},
	{
		// a week with good news in it, so the Sunday note has something true to say. Every other persona is
		// about what is going wrong, which is what she is for, and none of them would ever be given a note:
		// nights climbing from six to eight hours, bedtime creeping earlier, and a breakfast missed on one day
		// of the six she was told about.
		key: 'steadier',
		label: 'Getting steadier (10 days)',
		build: (tz) => ({
			profile: baseProfile({ chronotype: 'neutral', roommates: 'shared_quiet', caffeine: 'low' }),
			checkins: Array.from({ length: 10 }, (_, i) => {
				const ago = 10 - i;
				return {
					local_date: dateAgo(tz, ago),
					quick: i < 3 ? 'okay' : 'great',
					sleep_hours: Math.round((6.2 + i * 0.22) * 10) / 10,
					// twelve minutes earlier each night, from ten to one to just after eleven
					slept_at: minToHHMM((50 - i * 12 + 1440) % 1440),
					woke_at: '07:10',
					meals: { b: i !== 6, l: true, s: null, d: true },
					mood: i < 3 ? 3 : 4,
					notes: i % 2 === 0 ? 'slept properly for once' : 'walked to the library after dinner',
					source: 'note'
				} satisfies CheckinInput;
			})
		})
	}
];

/**
 * A representative day for demo accounts. Built by hand rather than via templatePlan, because
 * that planner is a last-resort fallback: it only schedules study when there is a deadline, and
 * never schedules people time at all, which left the day-shape widget showing one 96%-rest slice.
 *
 * Laid out backwards from the target bed time so sleep always ends when it is meant to, then
 * anything already in the past is dropped. A demo account opened at 4am therefore shows the whole
 * coming day, and one opened at 10pm shows only the evening.
 */
function demoPlan(profile: Profile, now: Date): PlanOutput {
	const tz = profile.timezone;
	const nowMin = nowMinutesInTz(tz, now);
	const [bh, bm] = profile.target_bed.split(':').map(Number);
	const bed = bh * 60 + bm;

	// start offset, duration, action, detail, why - all measured back from bedtime
	const shape: [number, number, string, string, string][] = [
		[600, 20, 'light_exposure', 'Twenty minutes of daylight. Future tonight-you says thanks.', 'low sleep days start with light'],
		[510, 90, 'study_block', 'One focused block on the thing that is due. Phone in the bag.', 'you mentioned a deadline'],
		[390, 45, 'social_time', 'Call home properly, not the two-line version.', 'you have not spoken to anyone all day'],
		[300, 30, 'exercise', 'Walk the block. Do not negotiate with the weather.', 'you have been sitting since morning'],
		[210, 30, 'eat_meal', 'Eat something that is not chai.', (situOf(profile.situation) === 'student_hostel' ? 'mess closes at ' : 'dinner window ends at ') + profile.mess.dinner.split('-')[1]],
		[150, 10, 'hydration', 'Water, before you think you want coffee.', 'you have been running on empty'],
		[105, 30, 'wind_down', 'Screens off, lights low. No negotiating.', 'last caffeine window shut hours ago'],
		[60, 60, 'sleep', 'Sleep. The whole point of the day.', 'your target bed time']
	];

	const blocks = shape
		.map(([offset, mins, action, detail, why]) => ({
			start: minToHHMM(bed - offset),
			end: minToHHMM(bed - offset + mins),
			action,
			detail,
			why
		}))
		.filter((b) => hhmmToMin(b.end) > nowMin);

	return {
		summary: 'eat properly, get to bed on time, and call home in the middle of it.',
		blocks,
		flags: []
	};
}

export async function seedPersona(storage: Storage, userId: string, key: string): Promise<void> {
	const persona = PERSONAS.find((p) => p.key === key);
	if (!persona) return;
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const { profile, checkins } = persona.build(tz);

	// Seed a plan too. Without one the dashboard has a timeline with nothing in it and an
	// empty day-shape widget, so a demo account looks broken rather than populated.
	const today = localDateInTz(tz);
	const stored: Checkin[] = checkins.map((c) => ({
		id: `${userId}-${c.local_date}`,
		user_id: userId,
		created_at: `${c.local_date}T20:00:00Z`,
		...c
	}));
	const now = new Date();
	const fullProfile: Profile = { id: userId, created_at: now.toISOString(), ...profile };
	const todayCheckin = stored.find((c) => c.local_date === today) ?? null;
	const stats = computeStats(stored, [], tz, today);
	const output = demoPlan(fullProfile, now);

	// None of these writes depends on another, so they go out together. One at a time, a ten day
	// persona was a dozen sequential round trips to Supabase, which was most of the wait on the demo
	// page. (LocalStorage does its work synchronously under its async signatures, so there is no
	// interleaving to worry about there either.)
	await Promise.all([
		storage.saveProfile(userId, profile),
		...checkins.map((c) => storage.upsertCheckin(userId, c)),
		storage.savePlan(userId, {
			local_date: today,
			as_of: new Date().toISOString(),
			context_snapshot: { seeded: true },
			output,
			basis: basisFor(stats.known_days_of_last_14),
			model_id: 'template',
			// The timeline prints this after "planned in code, not by the model.". Left empty it falls
			// back to "the model was unreachable", which is false here and is the first thing a demo
			// visitor would read.
			fallback_reason: 'a starter day so there is something to look at. write her a note and she plans it for real.',
			supersedes_plan_id: null
		})
	]);
}
