import { expect, it } from 'vitest';
import { readUrlState, resultQuery } from '#lib/ui/query-state.js';

it.each(['2025x', '2025.9', '2025e1'])('does not silently reinterpret the grid year %s', (year) => {
	const url = new URL(`https://example.test/convert?region=UK&year=${year}`);
	expect(readUrlState(url, [{ region: 'UK', year: 2025 }])).toEqual({ q: '', basis: 'lhv' });
});

it('uses the catalog spelling for a case-insensitive shared grid query', () => {
	const url = new URL('https://example.test/convert?q=1+kWh+electricity&region=+uk+&year=2025');
	expect(readUrlState(url, [{ region: 'UK', year: 2025 }])).toEqual({
		q: '1 kWh electricity',
		basis: 'lhv',
		region: 'UK',
		year: 2025
	});
});

it('shares only the effective calculation, including its basis and active grid', () => {
	const search = resultQuery({
		query: '1 kWh electricity to kg CO2e',
		grid: { region: 'EU-27', year: 2025 },
		basis: 'hhv'
	});
	expect(search).toBe('?q=1+kWh+electricity+to+kg+CO2e&basis=hhv&region=EU-27&year=2025');
});

it('keeps punctuation, escaped plus signs and an explicitly unset grid in a link', () => {
	const query = '1e+2 m³ natural gas at 0,5 EUR/kWh';
	const search = resultQuery({ query, grid: null, basis: 'lhv' });
	expect([...new URLSearchParams(search)]).toEqual([['q', query]]);
});
