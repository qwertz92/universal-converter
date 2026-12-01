/** Browser-local recent and saved conversions, including their calculation options. */
import type { HeatingBasis } from '#lib/conversion/types.js';

export interface HistoryStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface GridSelection {
	region: string;
	year: number;
}

export interface HistoryEntry {
	/** The effective query, including any units filled in by a pin. */
	query: string;
	/** Absent for older entries that stored only text. */
	basis?: HeatingBasis;
	/** Null marks an electricity conversion made without a grid selection. */
	grid?: GridSelection | null;
}

export interface SavedEntry extends HistoryEntry {
	label?: string;
}

const RECENT_KEY = 'uc-recent';
const SAVED_KEY = 'uc-saved';
const MAX_RECENT = 8;
const MAX_SAVED = 50;
const MAX_LENGTH = 200; // The same limit as the query parser.

/** Retain the last known list if storage is blocked or a write fails. */
export function createHistoryStore(storage?: HistoryStore): HistoryStore {
	const memory = new Map<string, string | null>();
	const failedWrites = new Set<string>();

	function persist(key: string, value: string | null): void {
		memory.set(key, value);
		if (!storage) return;
		try {
			if (value === null) storage.removeItem(key);
			else storage.setItem(key, value);
			failedWrites.delete(key);
		} catch {
			failedWrites.add(key);
		}
	}

	return {
		getItem(key) {
			if (storage && !failedWrites.has(key)) {
				try {
					memory.set(key, storage.getItem(key));
				} catch {
					// Use the last list this converter could read or write.
				}
			}
			return memory.get(key) ?? null;
		},
		setItem: persist,
		removeItem(key) {
			persist(key, null);
		}
	};
}

/** Browser storage may contain old or manually edited JSON. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function usableQuery(query: string): string | undefined {
	const trimmed = query.trim();
	if (trimmed === '' || trimmed.length > MAX_LENGTH) return undefined;
	return trimmed;
}

function readGrid(value: JsonValue | undefined): HistoryEntry['grid'] {
	if (value === null) return null;
	if (typeof value !== 'object' || Array.isArray(value)) return undefined;
	const { region, year } = value;
	if (typeof region !== 'string' || !region.trim()) return undefined;
	if (typeof year !== 'number' || !Number.isSafeInteger(year) || year <= 0) return undefined;
	return { region: region.trim(), year };
}

function readEntry(value: JsonValue): SavedEntry | undefined {
	if (typeof value === 'string') {
		const query = usableQuery(value);
		return query ? { query } : undefined;
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	if (typeof value.query !== 'string') return undefined;
	const query = usableQuery(value.query);
	if (!query) return undefined;

	const entry: SavedEntry = { query };
	if (typeof value.label === 'string' && value.label.trim()) {
		entry.label = value.label.trim().slice(0, 60);
	}
	if (value.basis === 'lhv' || value.basis === 'hhv') entry.basis = value.basis;
	const grid = readGrid(value.grid);
	if (grid !== undefined) entry.grid = grid;
	return entry;
}

/** Query text is case sensitive: mW and MW are distinct. */
export function historyKey(entry: HistoryEntry): string {
	return JSON.stringify({
		query: entry.query.trim(),
		basis: entry.basis,
		grid: entry.grid && [entry.grid.region, entry.grid.year]
	});
}

function readList(store: HistoryStore, key: string, limit: number): SavedEntry[] {
	let parsed: JsonValue;
	try {
		parsed = JSON.parse(store.getItem(key) ?? 'null');
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];

	const list: SavedEntry[] = [];
	const seen = new Set<string>();
	for (const value of parsed) {
		const entry = readEntry(value);
		if (!entry) continue;
		const signature = historyKey(entry);
		if (seen.has(signature)) continue;
		seen.add(signature);
		list.push(entry);
		if (list.length === limit) break;
	}
	return list;
}

export function readRecent(store: HistoryStore): HistoryEntry[] {
	return readList(store, RECENT_KEY, MAX_RECENT);
}

export function pushRecent(store: HistoryStore, entry: HistoryEntry): HistoryEntry[] {
	const existing = readRecent(store);
	const query = usableQuery(entry.query);
	if (!query) return existing;
	const signature = historyKey(entry);
	const next = [
		{ ...entry, query },
		...existing.filter((item) => historyKey(item) !== signature)
	].slice(0, MAX_RECENT);
	store.setItem(RECENT_KEY, JSON.stringify(next));
	return next;
}

export function clearRecent(store: HistoryStore): HistoryEntry[] {
	store.removeItem(RECENT_KEY);
	return [];
}

export function readSaved(store: HistoryStore): SavedEntry[] {
	return readList(store, SAVED_KEY, MAX_SAVED);
}

export function isSaved(saved: SavedEntry[], entry: HistoryEntry): boolean {
	const signature = historyKey(entry);
	return saved.some((item) => historyKey(item) === signature);
}

/** Save a conversion and keep its existing label unless explicitly replaced. */
export function save(store: HistoryStore, entry: HistoryEntry, label?: string): SavedEntry[] {
	const existing = readSaved(store);
	const query = usableQuery(entry.query);
	if (!query) return existing;
	const signature = historyKey(entry);
	const keptLabel =
		label?.trim().slice(0, 60) || existing.find((item) => historyKey(item) === signature)?.label;
	const saved: SavedEntry = { ...entry, query };
	if (keptLabel) saved.label = keptLabel;
	const next = [saved, ...existing.filter((item) => historyKey(item) !== signature)].slice(
		0,
		MAX_SAVED
	);
	store.setItem(SAVED_KEY, JSON.stringify(next));
	return next;
}

export function unsave(store: HistoryStore, entry: HistoryEntry): SavedEntry[] {
	const signature = historyKey(entry);
	const next = readSaved(store).filter((item) => historyKey(item) !== signature);
	store.setItem(SAVED_KEY, JSON.stringify(next));
	return next;
}

export function clearSaved(store: HistoryStore): SavedEntry[] {
	store.removeItem(SAVED_KEY);
	return [];
}
