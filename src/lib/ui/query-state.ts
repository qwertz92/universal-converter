/**
 * Shareable converter URL state (spec frontend brief): `?q=` holds the free-text
 * query, `?basis=` the heating-value basis, `?region=`/`?year=` the grid
 * electricity choice (rulebook §C.6). Kept tiny and framework-light so the
 * Converter component can read/write it with SvelteKit's `goto`.
 */

import type { HeatingBasis } from '#lib/conversion/types.js';
import type { HistoryEntry } from './history.js';

export interface ConverterUrlState {
	q: string;
	basis: HeatingBasis;
	/** Grid region for electricity emissions (only meaningful together with `year`). */
	region?: string;
	/** Grid year for electricity emissions. */
	year?: number;
}

export function readUrlState(
	/** Only `searchParams.get` is read, so SvelteKit 3's readonly `page.url`
	 *  (whose `searchParams` has no `set`/`append`) is accepted as well as a `URL`. */
	url: { searchParams: Pick<URLSearchParams, 'get'> },
	/** Region/year pairs that actually have a cited factor. A pair outside this
	 *  list is dropped rather than bound to the picker, where it rendered as an
	 *  empty select with no explanation. */
	known?: { region: string; year: number }[]
): ConverterUrlState {
	const q = url.searchParams.get('q') ?? '';
	const basisParam = url.searchParams.get('basis');
	const basis: HeatingBasis = basisParam === 'hhv' ? 'hhv' : 'lhv';
	const region = url.searchParams.get('region')?.trim();
	const yearRaw = url.searchParams.get('year');
	const yearNum = Number(yearRaw);
	const year =
		Number.isSafeInteger(yearNum) && yearNum > 0 && String(yearNum) === yearRaw?.trim()
			? yearNum
			: undefined;
	// Half-set grid state is meaningless — require both, else neither.
	if (!region || year === undefined) return { q, basis };
	if (known) {
		const match = known.find(
			(k) => k.region.toLowerCase() === region.toLowerCase() && k.year === year
		);
		return match ? { q, basis, region: match.region, year } : { q, basis };
	}
	return { q, basis, region, year };
}

/** Share exactly the executed query, with pins expanded and only its relevant settings. */
export function resultQuery(entry: HistoryEntry): string {
	return buildQueryString({ q: entry.query, basis: entry.basis ?? 'lhv', ...entry.grid });
}

/** Build a query string with a leading '?' or an empty string. */
export function buildQueryString(state: ConverterUrlState): string {
	const params = new URLSearchParams();
	if (state.q.trim()) params.set('q', state.q.trim());
	if (state.basis === 'hhv') params.set('basis', 'hhv');
	if (state.region !== undefined && state.year !== undefined) {
		params.set('region', state.region);
		params.set('year', String(state.year));
	}
	const s = params.toString();
	return s ? `?${s}` : '';
}
