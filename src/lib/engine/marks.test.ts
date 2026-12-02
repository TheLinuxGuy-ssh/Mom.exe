import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { marksFromFollowups } from './marks';

const row = (block_ref: string, followed: 'yes' | 'no' | 'na') => ({ block_ref, followed });

describe('marksFromFollowups', () => {
	it('maps each block to what the student said', () => {
		expect(marksFromFollowups([row('07:30-08:00', 'yes'), row('09:00-09:30', 'no')])).toEqual({
			'07:30-08:00': 'yes',
			'09:00-09:30': 'no'
		});
	});

	it('takes the newest row for a block, and rows arrive newest first', () => {
		// said "no", then changed their mind to "yes": the later row comes first
		expect(marksFromFollowups([row('07:30-08:00', 'yes'), row('07:30-08:00', 'no')])).toEqual({
			'07:30-08:00': 'yes'
		});
	});

	it('does not count "n/a" as a mark, and lets an older answer stand beneath it', () => {
		expect(marksFromFollowups([row('07:30-08:00', 'na')])).toEqual({});
		expect(marksFromFollowups([row('07:30-08:00', 'na'), row('07:30-08:00', 'yes')])).toEqual({
			'07:30-08:00': 'yes'
		});
	});

	it('is empty for nothing', () => {
		expect(marksFromFollowups([])).toEqual({});
	});
});

describe('rows that are not from the app', () => {
	// the push function reads these straight from the database, where `followed` is only text
	it('counts only a yes or a no, whatever else a row says', () => {
		const odd = (followed: string) => ({ block_ref: '07:30-08:00', followed });
		expect(marksFromFollowups([odd('maybe')])).toEqual({});
		expect(marksFromFollowups([odd('')])).toEqual({});
		expect(marksFromFollowups([odd('YES')])).toEqual({});
		expect(marksFromFollowups([odd('maybe'), odd('no')])).toEqual({ '07:30-08:00': 'no' });
	});

	it('cannot be made to touch the prototype by a block ref', () => {
		const rows = [{ block_ref: '__proto__', followed: 'yes' }, { block_ref: 'constructor', followed: 'no' }];
		const marks = marksFromFollowups(rows);
		expect(Object.keys(marks)).toEqual([]);
		expect(({} as Record<string, unknown>)['yes']).toBeUndefined();
	});
});

describe('portability', () => {
	// the push function runs this same file, copied into a Deno bundle where `../anything` is nothing
	const source = readFileSync(resolve(import.meta.dirname, 'marks.ts'), 'utf8');

	it('has no imports', () => {
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(source).not.toMatch(/\brequire\(/);
		expect(source).not.toMatch(/\bimport\(/);
	});
});
