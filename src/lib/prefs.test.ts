import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, loadPrefs, savePrefs, updateNudgePrefs, updatePush, type KV } from './prefs';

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
		expect(loadPrefs(memory())).toEqual({ nudges: { meals: false, bedtime: false }, push: false });
		expect(DEFAULT_PREFS.nudges).toEqual({ meals: false, bedtime: false });
		expect(DEFAULT_PREFS.push).toBe(false);
	});

	it('round trip', () => {
		const store = memory();
		savePrefs({ nudges: { meals: true, bedtime: false }, push: true }, store);
		expect(loadPrefs(store)).toEqual({ nudges: { meals: true, bedtime: false }, push: true });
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
			expect(loadPrefs(memory({ 'momexe:prefs': bad })), bad).toEqual({ nudges: { meals: false, bedtime: false }, push: false });
		}
	});

	it('work, as off, with no storage at all', () => {
		expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
		expect(() => savePrefs({ nudges: { meals: true, bedtime: true }, push: true }, null)).not.toThrow();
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
		expect(() => savePrefs({ nudges: { meals: true, bedtime: true }, push: true }, angry)).not.toThrow();
	});

	it('write only what is known, so a key from another version is not carried forward', () => {
		const store = memory({ 'momexe:prefs': '{"nudges":{"meals":true,"bedtime":true,"weekly":true},"theme":"x"}' });
		savePrefs(loadPrefs(store), store);
		expect(JSON.parse(store.data['momexe:prefs']!)).toEqual({ nudges: { meals: true, bedtime: true }, push: false });
	});
});

describe('the background push choice', () => {
	it('starts off, and an older version\'s prefs cannot switch it on', () => {
		expect(loadPrefs(memory()).push).toBe(false);
		expect(loadPrefs(memory({ 'momexe:prefs': '{"nudges":{"meals":true,"bedtime":true}}' })).push).toBe(false);
	});

	it('is on only for a real true', () => {
		for (const value of ['"true"', '1', '"yes"', 'null', '{}', '[]', '0', 'false']) {
			expect(loadPrefs(memory({ 'momexe:prefs': `{"push":${value}}` })).push, value).toBe(false);
		}
		expect(loadPrefs(memory({ 'momexe:prefs': '{"push":true}' })).push).toBe(true);
	});

	it('is set on its own, and leaves the kinds as they were', () => {
		const store = memory();
		updateNudgePrefs({ meals: true }, store);
		expect(updatePush(true, store)).toEqual({ nudges: { meals: true, bedtime: false }, push: true });
		expect(loadPrefs(store).push).toBe(true);
		expect(loadPrefs(store).nudges).toEqual({ meals: true, bedtime: false });
		expect(updatePush(false, store).push).toBe(false);
		expect(loadPrefs(store).nudges.meals).toBe(true);
	});

	it('is not lost when a kind is changed afterwards', () => {
		const store = memory();
		updatePush(true, store);
		updateNudgePrefs({ bedtime: true }, store);
		expect(loadPrefs(store)).toEqual({ nudges: { meals: false, bedtime: true }, push: true });
	});

	it('is written as a boolean whatever it was given', () => {
		const store = memory();
		savePrefs({ nudges: { meals: false, bedtime: false }, push: 'yes' as unknown as boolean }, store);
		expect(JSON.parse(store.data['momexe:prefs']!).push).toBe(false);
	});

	it('works with no storage, and with storage that throws', () => {
		expect(updatePush(true, null).push).toBe(true);
		const angry: KV = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('full');
			}
		};
		expect(() => updatePush(true, angry)).not.toThrow();
	});
});
