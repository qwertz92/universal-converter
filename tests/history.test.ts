/**
 * Browser-local conversion history (roadmap 0.3). Tested
 * against a fake store so the behaviour — including a storage that refuses to
 * cooperate — is verified without a browser.
 */

import { describe, expect, it } from 'vitest';
import {
	clearRecent,
	clearSaved,
	createHistoryStore,
	isSaved,
	pushRecent,
	readRecent,
	readSaved,
	save,
	unsave,
	type HistoryEntry,
	type HistoryStore
} from '#lib/ui/history.js';

function fakeStore(initial: Record<string, string> = {}): HistoryStore {
	const data = { ...initial };
	return {
		getItem: (k) => data[k] ?? null,
		setItem: (k, v) => {
			data[k] = v;
		},
		removeItem: (k) => {
			delete data[k];
		}
	};
}

/** A store that throws on every operation (private mode, blocked storage). */
const hostileStore: HistoryStore = {
	getItem() {
		throw new Error('blocked');
	},
	setItem() {
		throw new Error('blocked');
	},
	removeItem() {
		throw new Error('blocked');
	}
};

describe('recent conversions', () => {
	it('starts empty and records the most recent first', () => {
		const s = fakeStore();
		expect(readRecent(s)).toEqual([]);
		pushRecent(s, { query: '1 kWh' });
		expect(pushRecent(s, { query: '10 L diesel' })).toEqual([
			{ query: '10 L diesel' },
			{ query: '1 kWh' }
		]);
	});

	it('moves a repeat to the front instead of duplicating it', () => {
		const s = fakeStore();
		pushRecent(s, { query: '1 kWh' });
		pushRecent(s, { query: '10 L diesel' });
		expect(pushRecent(s, { query: ' 1 kWh ' })).toEqual([
			{ query: '1 kWh' },
			{ query: '10 L diesel' }
		]);
	});

	it('keeps queries that differ only in case apart: mW is not MW', () => {
		const s = fakeStore();
		pushRecent(s, { query: '5 MW to kW' });
		expect(pushRecent(s, { query: '5 mW to kW' })).toEqual([
			{ query: '5 mW to kW' },
			{ query: '5 MW to kW' }
		]);
	});

	it('caps the list at 8 entries', () => {
		const s = fakeStore();
		for (let i = 1; i <= 12; i++) pushRecent(s, { query: `${i} kWh` });
		const list = readRecent(s);
		expect(list).toHaveLength(8);
		expect(list[0].query).toBe('12 kWh');
	});

	it('ignores blank queries and anything longer than a legal query', () => {
		const s = fakeStore();
		expect(pushRecent(s, { query: '   ' })).toEqual([]);
		expect(pushRecent(s, { query: 'x'.repeat(201) })).toEqual([]);
	});

	it('survives malformed or foreign stored values', () => {
		expect(readRecent(fakeStore({ 'uc-recent': 'not json' }))).toEqual([]);
		expect(readRecent(fakeStore({ 'uc-recent': '{"a":1}' }))).toEqual([]);
		expect(readRecent(fakeStore({ 'uc-recent': '["1 kWh", 42, null]' }))).toEqual([
			{ query: '1 kWh' }
		]);
	});

	it('clears', () => {
		const s = fakeStore();
		pushRecent(s, { query: '1 kWh' });
		expect(clearRecent(s)).toEqual([]);
		expect(readRecent(s)).toEqual([]);
	});
});

describe('saved conversions', () => {
	it('saving keeps entries until they are removed, newest first', () => {
		const s = fakeStore();
		save(s, { query: '1 L diesel' });
		expect(save(s, { query: '2 kW for 3 h' })).toEqual([
			{ query: '2 kW for 3 h' },
			{ query: '1 L diesel' }
		]);
		expect(isSaved(readSaved(s), { query: ' 1 L diesel ' })).toBe(true);
		expect(unsave(s, { query: '1 L diesel' })).toEqual([{ query: '2 kW for 3 h' }]);
	});

	it('a label is kept, trimmed and capped', () => {
		const s = fakeStore();
		save(s, { query: '1 m3 natural gas' }, '  boiler sizing  ');
		expect(readSaved(s)[0]).toEqual({ query: '1 m3 natural gas', label: 'boiler sizing' });
		save(s, { query: '1 m3 natural gas' }, 'x'.repeat(200));
		expect(readSaved(s)[0].label).toHaveLength(60);
	});

	it('saving the same query twice moves it to the front without duplicating', () => {
		const s = fakeStore();
		save(s, { query: '1 kWh' });
		save(s, { query: '2 kWh' });
		const list = save(s, { query: '1 kWh ' });
		expect(list).toHaveLength(2);
		expect(list[0].query).toBe('1 kWh');
	});

	it('saving mW does not replace a saved MW', () => {
		const s = fakeStore();
		const saved = save(s, { query: '5 MW to kW' });
		expect(isSaved(saved, { query: '5 mW to kW' })).toBe(false);
		expect(save(s, { query: '5 mW to kW' }).map((e) => e.query)).toEqual([
			'5 mW to kW',
			'5 MW to kW'
		]);
	});

	it('reads an older plain-string saved list without losing it', () => {
		const s = fakeStore({ 'uc-saved': '["1 kWh", {"query":"2 kWh","label":"b"}, 42]' });
		expect(readSaved(s)).toEqual([{ query: '1 kWh' }, { query: '2 kWh', label: 'b' }]);
	});

	it('saved survives malformed storage', () => {
		expect(readSaved(fakeStore({ 'uc-saved': 'nope' }))).toEqual([]);
		expect(readSaved(fakeStore({ 'uc-saved': '{"a":1}' }))).toEqual([]);
	});

	it('recent and saved are independent lists', () => {
		const s = fakeStore();
		pushRecent(s, { query: '1 kWh' });
		save(s, { query: '2 kWh' });
		expect(readRecent(s)).toEqual([{ query: '1 kWh' }]);
		expect(readSaved(s)).toEqual([{ query: '2 kWh' }]);
		clearRecent(s);
		expect(readSaved(s)).toEqual([{ query: '2 kWh' }]);
	});
});

describe('storage resilience', () => {
	it.each([undefined, hostileStore])(
		'retains the session without writable browser storage',
		(storage) => {
			const store = createHistoryStore(storage);
			const first = { query: '1 kWh' };
			const second = { query: '2 kWh' };
			pushRecent(store, first);
			expect(pushRecent(store, second)).toEqual([second, first]);
			save(store, first);
			expect(save(store, second)).toEqual([second, first]);
			expect(unsave(store, first)).toEqual([second]);
			clearRecent(store);
			clearSaved(store);
			expect(readRecent(store)).toEqual([]);
			expect(readSaved(store)).toEqual([]);
		}
	);

	it('preserves earlier data after a quota failure and uses the in-memory updates on the next action', () => {
		const persistent = fakeStore({ 'uc-saved': '["1 kWh"]' });
		const store = createHistoryStore({
			...hostileStore,
			getItem: persistent.getItem
		});
		const old = { query: '1 kWh' };
		const second = { query: '2 kWh' };
		const third = { query: '3 kWh' };
		expect(save(store, second)).toEqual([second, old]);
		expect(save(store, third)).toEqual([third, second, old]);
		clearSaved(store);
		expect(readSaved(store)).toEqual([]);
		expect(readSaved(persistent)).toEqual([old]);
	});
});

describe('defects found by adversarial review', () => {
	it('a stored list whose entries differ only by padding does not yield duplicates', () => {
		// The module's own trim CREATES the duplicate, and HistoryPanel keys its
		// {#each} by the query text — a duplicate key is a hard Svelte error that
		// takes the whole page down in production.
		// "1 KWH" stays: case is not folded (mW is not MW), and its key is distinct.
		const s = fakeStore({ 'uc-recent': '["1 kWh","  1 kWh  ","1 KWH"]' });
		expect(readRecent(s)).toEqual([{ query: '1 kWh' }, { query: '1 KWH' }]);
	});

	it('the same applies to the saved list', () => {
		const s = fakeStore({ 'uc-saved': '[{"query":"1 kWh"},{"query":"  1 kWh "}]' });
		expect(readSaved(s)).toEqual([{ query: '1 kWh' }]);
	});

	it('re-saving without a label keeps the label that is already there', () => {
		const s = fakeStore();
		save(s, { query: '1 m3 natural gas' }, 'boiler sizing');
		expect(save(s, { query: '1 m3 natural gas' })[0]).toEqual({
			query: '1 m3 natural gas',
			label: 'boiler sizing'
		});
	});

	it('an explicit new label still replaces the old one', () => {
		const s = fakeStore();
		save(s, { query: '1 kWh' }, 'old');
		expect(save(s, { query: '1 kWh' }, 'new')[0].label).toBe('new');
	});
});

describe('restorable conversion options', () => {
	it('keeps the same text separate for each electricity grid and removes only the chosen one', () => {
		const store = fakeStore();
		const unknownGrid: HistoryEntry = { query: '2 kWh electricity', basis: 'lhv', grid: null };
		const uk = { ...unknownGrid, grid: { region: 'UK', year: 2025 } };
		const us = { ...unknownGrid, grid: { region: 'US', year: 2023 } };
		pushRecent(store, uk);
		pushRecent(store, us);
		expect(pushRecent(store, unknownGrid)).toEqual([unknownGrid, us, uk]);
		save(store, uk);
		save(store, us);
		expect(isSaved(readSaved(store), unknownGrid)).toBe(false);
		expect(unsave(store, uk)).toEqual([us]);
	});

	it('persists HHV and LHV independently, keeping their labels', () => {
		const store = fakeStore();
		const hhv: HistoryEntry = { query: '10 L diesel', basis: 'hhv' };
		const lhv: HistoryEntry = { ...hhv, basis: 'lhv' };
		save(store, hhv, 'gross');
		save(store, lhv, 'net');
		expect(save(store, hhv)).toEqual([
			{ ...hhv, label: 'gross' },
			{ ...lhv, label: 'net' }
		]);
		expect(readSaved(store)).toEqual([
			{ ...hhv, label: 'gross' },
			{ ...lhv, label: 'net' }
		]);
	});
});

describe('migration', () => {
	it('retains legacy entries next to the new contextual shapes', () => {
		const electricity: HistoryEntry = {
			query: '2 kWh electricity',
			basis: 'lhv',
			grid: { region: 'UK', year: 2025 }
		};
		const legacy = { query: electricity.query };
		const data = JSON.stringify([electricity.query, electricity]);
		const store = fakeStore({ 'uc-recent': data, 'uc-saved': data });
		expect(readRecent(store)).toEqual([legacy, electricity]);
		expect(readSaved(store)).toEqual([legacy, electricity]);
	});
});
