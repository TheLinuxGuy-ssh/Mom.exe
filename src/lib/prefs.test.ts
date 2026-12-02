import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, loadPrefs, savePrefs, updateNudgePrefs, type KV } from './prefs';

function memory(initial: Record<string, string> = {}): KV & { data: Record<string, string> } {
	const data = { ...initial };
	return {
		data,
		getItem: (k) => (k in data ? data[k]! : null),
		setItem: (k, v) => {
			data[k] = v;
		}
	};
}

describe('prefs', () => {
	it('start switched off', () => {
		expect(loadPrefs(memory())).toEqual({ nudges: { meals: false, bedtime: false } });
		expect(DEFAULT_PREFS.nudges).toEqual({ meals: false, bedtime: false });
	});

	it('round trip', () => {
		const store = memory();
		savePrefs({ nudges: { meals: true, bedtime: false } }, store);
		expect(loadPrefs(store)).toEqual({ nudges: { meals: true, bedtime: false } });
	});

	it('update one kind and leave the other as it was', () => {
		const store = memory();
		updateNudgePrefs({ meals: true }, store);
		updateNudgePrefs({ bedtime: true }, store);
		expect(loadPrefs(store).nudges).toEqual({ meals: true, bedtime: true });
		updateNudgePrefs({ meals: false }, store);
		expect(loadPrefs(store).nudges).toEqual({ meals: false, bedtime: true });
	});

	it('survive garbage in storage by being off', () => {
		for (const bad of ['not json', '[]', 'null', '{"nudges":"yes"}', '{"nudges":{"meals":"true"}}']) {
			expect(loadPrefs(memory({ 'momexe:prefs': bad })), bad).toEqual({ nudges: { meals: false, bedtime: false } });
		}
	});

	it('work, as off, with no storage at all', () => {
		expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
		expect(() => savePrefs({ nudges: { meals: true, bedtime: true } }, null)).not.toThrow();
		expect(updateNudgePrefs({ meals: true }, null).nudges.meals).toBe(true);
	});

	it('do not throw when storage does', () => {
		const angry: KV = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('full');
			}
		};
		expect(loadPrefs(angry)).toEqual(DEFAULT_PREFS);
		expect(() => savePrefs({ nudges: { meals: true, bedtime: true } }, angry)).not.toThrow();
	});

	it('write only what is known, so a key from another version is not carried forward', () => {
		const store = memory({ 'momexe:prefs': '{"nudges":{"meals":true,"bedtime":true,"weekly":true},"theme":"x"}' });
		savePrefs(loadPrefs(store), store);
		expect(JSON.parse(store.data['momexe:prefs']!)).toEqual({ nudges: { meals: true, bedtime: true } });
	});
});
