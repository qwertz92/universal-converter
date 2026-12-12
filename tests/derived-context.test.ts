import { expect, it } from 'vitest';
import { getConverter } from '#lib/index.js';
import type { EngineOptions } from '#lib/conversion/types.js';

function rows(q: string, options?: EngineOptions) {
	const result = getConverter().convertText(q, options);
	if ('error' in result) throw new Error(result.error.message);
	return result.groups.flatMap((g) => g.results);
}

it.each(['kWh', 'therm'])(
	'never substitutes LHV for a requested HHV target in %s or its derivatives',
	(unit) => {
		const results = rows(`1 kg lignite to ${unit} at 85% efficiency at 1 EUR/kWh`, {
			basis: 'hhv'
		});
		expect(results.find((r) => r.is_target)).toMatchObject({
			raw: null,
			exactness: 'context_required',
			basis: 'hhv',
			missing: ['heating_value']
		});
		expect(
			results.some((r) => r.basis === 'lhv' && r.unit_id === 'kilowatt_hour' && r.raw !== null)
		).toBe(true);
		for (const category of ['cost', 'delivered'])
			expect(results.find((r) => r.category === category)).toMatchObject({
				basis: 'hhv',
				raw: null,
				missing: ['heating_value']
			});
	}
);

it('keeps direct pricing independent of a missing heating value', () => {
	expect(
		rows('1 kg lignite at 9 EUR/kg', { basis: 'hhv' }).find((r) => r.category === 'cost')?.raw
	).toBe('9');
});

it.each(['lhv', 'hhv'] as const)('qualifies cost and delivered energy computed on %s', (basis) => {
	const results = rows('100 m³ natural gas at 85% efficiency at 0.3 EUR/kWh', { basis });
	for (const category of ['cost', 'delivered']) {
		const row = results.find((r) => r.category === category);
		expect(row?.basis).toBe(basis);
		expect(row?.assumptions.some((a) => a.kind === 'heating_value_basis')).toBe(true);
	}
});

it('attributes condensing boiler efficiency above 100% to net heat input', () => {
	const warnings = rows('1 kWh at 105% efficiency').find(
		(r) => r.category === 'delivered'
	)?.warnings;
	expect(warnings?.[0].text).toContain('LHV');
});

it('keeps density and gas reference conditions on energy rows derived via mass', () => {
	const row = rows('1 m³ hydrogen to MJ').find((r) => r.is_target);
	expect(row?.assumptions.find((a) => a.kind === 'density')?.text).toContain('0.08988');
});

it('shows each density step in matching units', () => {
	expect(rows('1 L diesel to kg').find((r) => r.is_target)?.formula).toContain('0.001 m³');
	expect(rows('1 tonne diesel to L').find((r) => r.is_target)?.formula).toMatch(
		/1,?000 kg.*kg\/m³.*m³ = .* L/
	);
});

it('preserves the spread of a heating value and inverts its bounds for a fixed input energy', () => {
	const density = rows('1 kg lignite').find((r) => r.category === 'energy_density');
	expect(density?.exactness).toBe('estimated');
	expect(Number(density?.range?.low)).toBe(5.5);
	expect(Number(density?.range?.high)).toBe(21.6);
	expect(rows('1 GJ lignite to kg').find((r) => r.is_target)?.range).toEqual({
		low: '46.2',
		high: '182'
	});
	expect(rows('-1 GJ lignite to kg').find((r) => r.is_target)?.range).toEqual({
		low: '-182',
		high: '-46.2'
	});
});

it('does not ask for a grid selection when the quantity is a mass', () => {
	const results = rows('1 kg electricity', { region: 'UK', year: 2025 });
	expect(results.some((r) => r.missing?.includes('region'))).toBe(false);
	expect(results.some((r) => r.exactness === 'unsupported')).toBe(true);
});

it('carries the source interval through positive multipliers', () => {
	const results = rows('1 kg lignite at 85% efficiency at 1 EUR/kWh');
	expect(results.find((r) => r.category === 'delivered')?.range).toEqual({
		low: '1.29',
		high: '5.1'
	});
	expect(results.find((r) => r.category === 'cost')?.range).toEqual({ low: '1.52', high: '6' });
});

it.each([
	['7 s at 18 EUR/h', '0.035', '~0.04'],
	['7 kW for 1 s at 18 EUR/kWh', '0.035', '~0.04'],
	['-7 kW for 1 s at 18 EUR/kWh', '-0.035', '~-0.04'],
	['48 s at 0.375 EUR/h', '0.005', '~0.01'],
	['7 kWh over 3 h at 0.015 EUR/kW', '0.035', '~0.04'],
	['7 s at 17.99999999 EUR/h', undefined, '~0.03']
])('applies the tariff before dividing, including cent boundaries for %s', (q, raw, value) => {
	const cost = rows(q).find((r) => r.category === 'cost');
	expect(cost?.value).toBe(value);
	if (raw) expect(cost?.raw).toBe(raw);
});

it('propagates heating intervals through emissions while holding the factor fixed', () => {
	const out = rows('1 kg lignite to t CO2');
	const target = out.find((row) => row.is_target);
	expect(target?.range).toEqual({ low: '0.000555', high: '0.00219' });
	expect(target?.explanation).toContain('fixed emission factor');
	expect(target?.warnings.some((w) => w.kind === 'factor_uncertainty')).toBe(true);
	expect(rows('-1 kg lignite to kg CO2').find((row) => row.is_target)?.range).toEqual({
		low: '-2.19',
		high: '-0.555'
	});
	expect(rows('1 GJ lignite to kg CO2').find((row) => row.is_target)?.range).toBeUndefined();
});

it('carries the inverse HHV interval through density into volume and cost', () => {
	const out = rows('1 GJ hydrogen to m³ at 30 EUR/m³', { basis: 'hhv' });
	expect(out.find((row) => row.is_target)?.range).toEqual({ low: '78.25', high: '78.47' });
	const range = out.find((row) => row.category === 'cost')?.range;
	expect(Number(range?.low)).toBeLessThanOrEqual(78.25 * 30);
	expect(Number(range?.high)).toBeGreaterThanOrEqual(78.47 * 30);
});

it('identifies a missing heating basis for fuel emissions', () => {
	const query = '1 kWh CNG to kg CO2e';
	expect(rows(query, { basis: 'hhv' }).find((row) => row.is_target)).toMatchObject({
		exactness: 'context_required',
		basis: 'hhv',
		missing: ['heating_value'],
		raw: null
	});
	expect(rows(query, { basis: 'lhv' }).find((row) => row.is_target)?.raw).toBeTruthy();
});

it('retains long operands while pricing and converting power over time', () => {
	const amount = '1.000000000000000000000000000000000000000001';
	for (const text of [`${amount} kW for 1 h to kWh`, `${amount} kWh over 1 h to kW`]) {
		expect(rows(text).find((r) => r.is_target)?.raw).toBe(amount);
	}
	const cost = rows('7 s at 17.999999999999999999999999999999999999999999999 EUR/h').find(
		(r) => r.category === 'cost'
	);
	expect(cost?.value).toBe('~0.03');
});

it('applies a per-mass tariff before dividing by the chosen heating value', () => {
	const cost = rows('0.15 MJ lignite at 1.19 EUR/kg').find((r) => r.category === 'cost');
	expect(cost).toMatchObject({ value: '~0.02', raw: '0.015', basis: 'lhv' });
});

it('identifies missing context for a price per emission mass', () => {
	const charge = (text: string, opts?: EngineOptions) =>
		rows(text, opts).find((r) => r.category === 'cost');
	expect(charge('1 kWh crude oil at 100 EUR/t CO2', { basis: 'hhv' })).toMatchObject({
		missing: ['heating_value'],
		basis: 'hhv',
		raw: null
	});
	expect(charge('1 kWh electricity at 100 EUR/t CO2e')).toMatchObject({
		missing: ['region', 'year'],
		raw: null
	});
});

it.each([
	['6 GJ crude oil at 125 EUR/t CO2', '54.975', '~54.98'],
	['15 GJ lignite at 5 EUR/t CO2', '7.575', '~7.58'],
	['3 GJ anthracite at 150 EUR/t CO2', '44.235', '~44.24']
])('uses fixed energy directly for a matching emission factor in %s', (text, raw, value) => {
	const cost = rows(text).find((r) => r.category === 'cost');
	expect(cost).toMatchObject({ raw, value, basis: 'lhv' });
	expect(cost?.range).toBeUndefined();
});

it.each([
	['55.18 kW biodiesel for 1000 s at 1.515 EUR/L', '~2.53'],
	['11041052 W 100% mineral petrol for 1 s at 1.515 EUR/L', '~0.51'],
	['11041052 J 100% mineral petrol at 1.515 EUR/L', '~0.51'],
	['400 kW lignite for 1 s at 0.14875 EUR/kg', '~0.01'],
	['8000 kW lignite for 1 s at 625 EUR/t CO2', '~0.51'],
	['4 MJ electricity at 1500 EUR/t CO2e', '~0.30'],
	['14.9999999999999999999999999999999999999999999999 GJ lignite at 5 EUR/t CO2', '~7.57'],
	['1e30 s at 1000000000000 EUR/h', '~277777777777777777777777777777777777777.78']
])('preserves the price boundary across intermediate unit changes in %s', (text, value) => {
	const cost = rows(text, { region: 'UK', year: 2025 }).find((r) => r.category === 'cost');
	expect(cost?.value).toBe(value);
});

it('asks for duration before pricing emissions from power', () => {
	const cost = rows('5 kW electricity at 100 EUR/t CO2e').find((r) => r.category === 'cost');
	expect(cost).toMatchObject({ raw: null, missing: ['time'] });
});

it('shows the unrounded subtotal when the finite volume would give the wrong cent', () => {
	const cost = rows('55.18 kW biodiesel for 1000 s at 1.515 EUR/L').find(
		(r) => r.category === 'cost'
	);
	expect(cost?.formula).toContain('2.525 EUR → 2.53 EUR');
});

it('checks every printed digit of a recurring quantity before showing a price equality', () => {
	const cost = rows('1000000000000000000000003 s at 18 EUR/h').find((r) => r.category === 'cost');
	expect(cost?.formula).toContain('5000000000000000000000.015 EUR → 5000000000000000000000.02 EUR');
});
