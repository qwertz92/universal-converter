import { expect, it } from 'vitest';
import { readUrlState } from '#lib/ui/query-state.js';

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
