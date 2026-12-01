import { describe, expect, it } from 'vitest';
import { allFuels, allUnits, engine } from '#lib/ui/engine.js';
import { composeFuelPick } from '#lib/ui/guided.js';
import { applyPin } from '#lib/ui/pin.js';

const converter = engine();
const units = allUnits();
const diesel = allFuels().find((fuel) => fuel.id === 'diesel')!;

function parse(text: string) {
	const parsed = converter.parse(text);
	if (!parsed.ok) throw new Error(parsed.error.message);
	return parsed.query;
}

describe('adding a fuel to an existing query', () => {
	it.each([
		['1 kWh to L', '1 kWh diesel to L'],
		['1 kW for 1 h to L', '1 kW diesel to L for 1 h'],
		['wie viel L entspricht 1 kWh?', '1 kWh diesel to L']
	])('retains the request in %s', (input, expected) => {
		const text = composeFuelPick(parse(input), diesel, units);
		expect(text).toBe(expected);
		const result = converter.convertText(text!);
		expect('target' in result && result.target?.resolved).toBe(true);
	});

	it('writes both pinned units into the resulting query', () => {
		const effective = applyPin('1', { from: 'kilowatt_hour', to: 'liter' }, converter.parse, units);
		expect(composeFuelPick(parse(effective.text), diesel, units)).toBe('1 kWh diesel to L');
	});

	it('retains user-supplied price and efficiency clauses', () => {
		const before = parse('1 kWh to L at 1,50 EUR/L at 85% efficiency');
		const text = composeFuelPick(before, diesel, units);
		const after = parse(text!);
		expect(after.price).toEqual(before.price);
		expect(after.efficiency).toEqual(before.efficiency);
		expect(after.target_unit_id).toBe(before.target_unit_id);
		expect(after.fuel_id).toBe('diesel');
	});
});
