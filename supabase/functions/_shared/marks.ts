/**
 * The marks on a plan, from its follow-up rows: `block_ref` ("HH:MM-HH:MM") to what the student said.
 *
 * Rows come back newest first, so the first row seen for a block is the mark they gave it last, and
 * assigning unconditionally would let an older row win. A row that says "n/a" is not a mark at all
 * and is skipped, so an older yes or no under it still stands.
 *
 * One function because three places read marks, the dashboard to draw them, the nudge scheduler in
 * the browser and the push function on the server to leave a block alone once it has one, and they
 * must not disagree about what counts. Import-free for the last of those: `npm run sync-edge` copies
 * this file verbatim into `supabase/functions/_shared/`.
 */

/** The two columns that matter, so a row from the app's storage and one straight from PostgREST both fit. */
export interface FollowupRow {
	block_ref: string;
	followed: string;
}

export function marksFromFollowups(rows: readonly FollowupRow[]): Record<string, 'yes' | 'no'> {
	const map: Record<string, 'yes' | 'no'> = {};
	for (const r of rows) {
		// only a yes or a no is a mark. "n/a" is not one, and neither is anything else a row might hold
		if (r.followed !== 'yes' && r.followed !== 'no') continue;
		if (map[r.block_ref] === undefined) map[r.block_ref] = r.followed;
	}
	return map;
}
