import { describe, expect, it } from 'vitest';
import { appendDurationClause } from '#lib/conversion/parser.js';
import { handleConvertRequest } from '#lib/api/convert-endpoint.js';

function request(query: string) {
	const url = new URL('https://example.test/api/convert');
	url.searchParams.set('q', query);
	return handleConvertRequest(url);
}

function result(query: string) {
	const response = request(query);
	if (!('result' in response.body)) throw new Error(response.body.error.message);
	expect(response.status).toBe(200);
	return response.body.result;
}

function error(query: string) {
	const response = request(query);
	if (!('error' in response.body)) throw new Error(`Unexpected success for "${query}"`);
	expect(response.status).toBe(400);
	expect(response.headers['cache-control']).toBe('no-store');
	return response.body.error;
}

describe('conversational targets', () => {
	it.each(['how many gallons in 5 L', 'wie viele gallon sind in 5 L'])(
		'asks for disambiguation in "%s"',
		(query) => {
			expect(error(query)).toMatchObject({
				kind: 'ambiguous_unit',
				interpretations: [
					expect.objectContaining({ unit_id: 'us_gallon' }),
					expect.objectContaining({ unit_id: 'imperial_gallon' })
				]
			});
		}
	);

	it('reports an out-of-scope target', () => {
		expect(error('how many miles in 5 L')).toMatchObject({
			kind: 'unknown_unit',
			token: 'miles',
			message: expect.stringContaining('Length and distance')
		});
	});

	it.each([
		['how much energy is in 1 L diesel', 'energy'],
		['how much CO2 does 1 L diesel emit', 'emissions'],
		['wie viel CO₂e macht 1 L diesel', 'emissions']
	])('retains the answer groups for "%s"', (query, group) => {
		const out = result(query);
		expect(out.target).toBeUndefined();
		expect(out.groups).toContainEqual(expect.objectContaining({ key: group }));
	});

	it('keeps a conversational target apart from a price in its source', () => {
		const out = result('please how many kWh in 1 L diesel at 1.50 EUR/L');
		expect(out.target).toMatchObject({ unit_id: 'kilowatt_hour', resolved: true });
		expect(out.groups.flatMap((group) => group.results)).toContainEqual(
			expect.objectContaining({ category: 'cost', raw: '1.5' })
		);
	});

	it.each(['5kWh= MJ', '5 kWh =MJ', '5 kWh = ? MJ?', '5 kWh to ? MJ'])(
		'recognizes symbolic targets in "%s"',
		(query) => {
			expect(result(query).target).toMatchObject({ unit_id: 'megajoule', resolved: true });
		}
	);
});

describe('explicit durations', () => {
	it.each(['5 kW for hours', '5 kW for h', '5 kW × h'])('requires an amount in "%s"', (query) => {
		expect(error(query)).toMatchObject({
			kind: 'missing_value',
			message: expect.stringContaining('Give an amount of time')
		});
	});

	it.each(['5 kW for an hour', '5 kW for one hour', '5 kW for 1 h'])(
		'converts the explicit duration in "%s"',
		(query) => {
			expect(result(query).groups.flatMap((group) => group.results)).toContainEqual(
				expect.objectContaining({ unit_id: 'kilowatt_hour', raw: '5', exactness: 'exact' })
			);
		}
	);

	it.each(['×', '*', '·', 'x'])('refuses energy multiplied by time with "%s"', (operator) => {
		expect(error(`6 kWh ${operator} 3 h to kW`)).toMatchObject({
			kind: 'unsupported_value',
			message: expect.stringContaining('energy divided by time')
		});
	});

	it.each(['1 kg × 3 h', '1 L diesel for 3 h', '1 kg to g for 3 h'])(
		'refuses a duration on an unsupported dimension in "%s"',
		(query) => {
			expect(error(query)).toMatchObject({
				kind: 'unsupported_value',
				message: expect.stringContaining('Durations apply to power or energy')
			});
		}
	);

	it.each([
		['5 kW × 3 h to kWh', 'kilowatt_hour', '15'],
		['6 kWh to kW over 3 h', 'kilowatt', '2']
	])('answers "%s" using the duration', (query, unitId, raw) => {
		const out = result(query);
		expect(out.groups.flatMap((group) => group.results)).toContainEqual(
			expect.objectContaining({ unit_id: unitId, raw, is_target: true, exactness: 'exact' })
		);
	});
});

describe('numeric context', () => {
	it.each([
		['1 kWh at COP -> MJ', 'missing_value', 'Give a COP value'],
		['5 kW for +3 furlongs', 'unknown_unit', 'Unknown time unit'],
		['5 kW for .5 furlongs', 'unknown_unit', 'Unknown time unit'],
		['5 kW for 3 furlongs', 'unknown_unit', 'Unknown time unit'],
		['1 kWh with a COP of', 'missing_value', 'Give a COP value'],
		['1 kWh at COP to MJ', 'missing_value', 'Give a COP value'],
		['1 kWh at 3 EUR/', 'no_unit', 'Give the unit'],
		['1 kWh at 3 COP/', 'no_unit', 'Give the unit'],
		['5 kW for 3', 'no_unit', 'Give a time unit'],
		['5 kW for 3 kWh', 'unsupported_value', 'is not a time unit'],
		['1 kWh at COP', 'missing_value', 'Give a COP value'],
		['1 kWh at EUR/kWh', 'missing_value', 'Give a price amount']
	])('identifies incomplete context in "%s"', (query, kind, message) => {
		expect(error(query)).toMatchObject({ kind, message: expect.stringContaining(message) });
	});

	it.each([
		'1 2 kWh',
		'1,,2 kWh',
		'1?234 kWh',
		'5 kW for 1 2 h',
		'5 kW for 1,,2 h',
		'5 kW for 1?234 h',
		'1 kWh at 1 2 EUR/kWh',
		'1 kWh at 12 34.56 EUR/kWh',
		'1 kWh at 1,,2 EUR/kWh',
		'1 kWh at 1?234 EUR/kWh',
		'100 kWh at 1 2 COP',
		'100 kWh at COP 1,,2',
		'100 kWh at 1,,2% efficiency',
		'100 kWh at 1?234 COP',
		'1 L 10 L diesel',
		'1 L 1,,2 diesel'
	])('refuses malformed grouping or an extra amount in "%s"', (query) => {
		const response = error(query);
		expect('token' in response && response.token).toBeTruthy();
	});

	it.each(['1e-9000000000000001 kWh', '5 kW for 1e-9000000000000001 h'])(
		'refuses a nonzero value that underflows in "%s"',
		(query) => {
			expect(error(query)).toMatchObject({
				kind: 'unsupported_value',
				message: expect.stringContaining('outside the supported range')
			});
		}
	);

	it.each([
		['1 kWh at 1 234.56 EUR/kWh', 'cost', '1234.56'],
		['100 kWh at 1 500 COP', 'delivered', '150000']
	])('supports conventional space grouping in "%s"', (query, category, raw) => {
		expect(result(query).groups.flatMap((group) => group.results)).toContainEqual(
			expect.objectContaining({ category, raw })
		);
	});

	it.each([
		['100 kWh at 1,500 COP', '150000'],
		['100 kWh at COP 1.500', '150'],
		['100 kWh at 1,500% efficiency', '1500']
	])('reports its reading of an ambiguous efficiency in "%s"', (query, raw) => {
		const out = result(query);
		expect(out.groups.flatMap((group) => group.results)).toContainEqual(
			expect.objectContaining({ category: 'delivered', raw })
		);
		expect(out.assumptions).toContainEqual(
			expect.objectContaining({
				kind: 'parser_note',
				text: expect.stringMatching(/^efficiency: read .+ if you meant/)
			})
		);
	});

	it.each([
		['5 kW for 3 h for 2 h', 'duration'],
		['1 kWh to MJ to J', 'target'],
		['how many kWh in 1 L diesel to MJ', 'target'],
		['1 kWh at 1 EUR/kWh at 2 EUR/kWh', 'price'],
		['100 kWh at 85% efficiency at 3 COP', 'efficiency']
	])('refuses duplicate context in "%s"', (query, clause) => {
		expect(error(query)).toMatchObject({
			kind: 'unsupported_value',
			message: expect.stringContaining(clause)
		});
	});
});

describe('price labels', () => {
	it('rejects a percentage as a currency and preserves currency symbols', () => {
		expect(error('1 kWh at 5 %/kWh').kind).toBe('unsupported_value');
		expect(result('1 kWh at 5 US$/kWh').groups.flatMap((group) => group.results)).toContainEqual(
			expect.objectContaining({ category: 'cost', unit_label: 'US$' })
		);
	});

	it('preserves a currency symbol followed by letters', () => {
		const rows = result('1 kWh at 25 €ct/kWh').groups.flatMap((group) => group.results);
		expect(rows).toContainEqual(
			expect.objectContaining({ category: 'cost', unit_label: '€ct', raw: '25' })
		);
	});

	it('offers both gallons for a price per gallon', () => {
		expect(error('5 L at 5 EUR/gallon')).toMatchObject({
			kind: 'ambiguous_unit',
			token: 'gallon',
			interpretations: [
				expect.objectContaining({ unit_id: 'us_gallon' }),
				expect.objectContaining({ unit_id: 'imperial_gallon' })
			]
		});
	});

	it.each(['1 kWh at 5 COP/kWh', '1 kWh at 5 COP / kWh'])(
		'reads COP as currency in "%s"',
		(query) => {
			const rows = result(query).groups.flatMap((group) => group.results);
			expect(rows).toContainEqual(
				expect.objectContaining({ category: 'cost', unit_label: 'COP', raw: '5' })
			);
			expect(rows).not.toContainEqual(expect.objectContaining({ category: 'delivered' }));
		}
	);

	it('keeps a COP price and a separate COP efficiency', () => {
		const rows = result('1 kWh at 5 COP / kWh at 3 COP').groups.flatMap((group) => group.results);
		expect(rows).toContainEqual(
			expect.objectContaining({ category: 'cost', unit_label: 'COP', raw: '5' })
		);
		expect(rows).toContainEqual(
			expect.objectContaining({ category: 'delivered', unit_label: 'kWh', raw: '3' })
		);
	});

	it('keeps a bare COP as an efficiency', () => {
		const rows = result('1 kWh at 3 COP').groups.flatMap((group) => group.results);
		expect(rows).toContainEqual(
			expect.objectContaining({ category: 'delivered', unit_label: 'kWh', raw: '3' })
		);
		expect(rows).not.toContainEqual(expect.objectContaining({ category: 'cost' }));
	});
});

it.each([
	['5 kW at 0.32 EUR/kWh for 24 h', '5 kW for 24 h at 0.32 EUR/kWh'],
	['5 kW electricity at 100 EUR/t CO2e for 24 h', '5 kW electricity for 24 h at 100 EUR/t CO2e'],
	['6 kWh to kW @ 0.3 EUR/kW for 3 h', '6 kWh to kW for 3 h @ 0.3 EUR/kW']
])('accepts a duration selected after a price in %s', (prompt, canonical) => {
	expect(result(prompt).groups).toEqual(result(canonical).groups);
});

it.each([
	'5 kW at 0.32 EUR/kWh?',
	'how many kWh does 5 kW at 0.32 EUR/kWh produce?',
	'how much energy does 5 kW to ? kWh at 0.32 EUR/kWh produce?',
	'how much energy does 5 kW = ? kWh at 0.32 EUR/kWh produce?',
	'please how many kWh does 5 kW at 0.32 EUR/kWh produce?'
])('applies the duration inside the measurement in %s', (question) => {
	const out = result(appendDurationClause(question, 'for 24 h'));
	expect(out.groups.flatMap((g) => g.results)).toContainEqual(
		expect.objectContaining({ category: 'cost', raw: '38.4' })
	);
});

it('does not misdiagnose a negative duration as a price unit', () => {
	expect(error('5 kW at 0.32 EUR/kWh for -1 h')).toMatchObject({
		kind: 'unsupported_value',
		message: expect.stringContaining('duration cannot be negative')
	});
});
