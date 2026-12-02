/**
 * Copies what the edge function borrows from the app into `supabase/functions/_shared/`.
 *
 *   npm run sync-edge           write the files
 *   npm run sync-edge -- --check   exit 1 if the committed copies are stale (what CI's test does)
 *
 * Run it after touching `src/lib/llm/guard.ts` or the system prompts in `src/lib/llm/prompt.ts`,
 * then redeploy the `plan` function. Skipping it makes a deployed edge reject every call as an
 * "unsupported prompt", which is deliberate: a stale pin must fail loudly rather than let an
 * unrecognised prompt through.
 *
 * Run it after touching `src/lib/engine/nudges.ts` or `marks.ts` too, then redeploy `nudge`. Those
 * two are the rules for what mom says unprompted, and a push function on stale ones would say
 * something the app no longer would.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
	GUARD_DEST,
	MARKS_DEST,
	NUDGES_DEST,
	PROMPT_DEST,
	renderGuard,
	renderMarks,
	renderNudges,
	renderPrompt
} from './sync-edge-lib';

const outputs: [string, string][] = [
	[GUARD_DEST, renderGuard()],
	[PROMPT_DEST, renderPrompt()],
	[NUDGES_DEST, renderNudges()],
	[MARKS_DEST, renderMarks()]
];

const check = process.argv.includes('--check');
let stale = 0;

for (const [dest, content] of outputs) {
	let current: string | null = null;
	try {
		current = readFileSync(dest, 'utf8');
	} catch {
		/* missing counts as stale */
	}
	if (current === content) {
		console.log(`ok       ${dest}`);
		continue;
	}
	if (check) {
		console.error(`STALE    ${dest}`);
		stale++;
		continue;
	}
	mkdirSync(dirname(dest), { recursive: true });
	writeFileSync(dest, content);
	console.log(`written  ${dest}`);
}

if (stale > 0) {
	console.error('run `npm run sync-edge` and commit the result.');
	process.exit(1);
}
