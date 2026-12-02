import type { Followup } from '../storage/types';

/**
 * The marks on a plan, from its follow-up rows: `block_ref` ("HH:MM-HH:MM") to what the student said.
 *
 * Rows come back newest first, so the first row seen for a block is the mark they gave it last, and
 * assigning unconditionally would let an older row win. A row that says "n/a" is not a mark at all
 * and is skipped, so an older yes or no under it still stands.
 *
 * One function because two places read marks, the dashboard to draw them and the nudge scheduler to
 * leave a block alone once it has one, and they must not disagree about what counts.
 */
export function marksFromFollowups(
	rows: readonly Pick<Followup, 'block_ref' | 'followed'>[]
): Record<string, 'yes' | 'no'> {
	const map: Record<string, 'yes' | 'no'> = {};
	for (const r of rows) {
		if (r.followed === 'na') continue;
		if (map[r.block_ref] === undefined) map[r.block_ref] = r.followed;
	}
	return map;
}
