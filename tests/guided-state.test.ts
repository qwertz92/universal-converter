import { expect, it } from 'vitest';
import { getConverter, loadDataBundle } from '#lib/index.js';
import { composeQuery, stateFromQuery } from '#lib/ui/guided.js';

const { units, fuels } = loadDataBundle();
const converter = getConverter();

function state(text: string) {
	const parsed = converter.parse(text);
	if (!parsed.ok) throw new Error(parsed.error.message);
	return stateFromQuery(parsed.query, units);
}

it.each([
	'5 kW to MJ',
	'5 kW to MJ for 3 h',
	'1 kWh to kWh',
	'5 kWh at 0.32 CAD/kWh',
	'5 kWh electricity at 0.32 EUR/kWh',
	'1 kg diesel to gCO2e/kWh',
	'1 gCO2/kWh to gCO2e/kWh',
	'1 kgCO2/L to kgCO2/kg'
])('retains %s in text mode when its fields cannot be represented', (query) => {
	expect(state(query)).toBeUndefined();
});

it.each([
	['5 kW for 24 h', 'power'],
	['+1 kWh to MJ', 'units'],
	['1 gCO2/kWh to kgCO2/GJ', 'units'],
	['1 L diesel to kg CO2e', 'fuel'],
	['5 kWh at 0.32 EUR/kWh', 'cost']
])('round-trips every calculation field of %s through the %s form', (query, task) => {
	const form = state(query);
	expect(form?.task).toBe(task);
	if (!form) throw new Error('Expected guided fields');
	const text = composeQuery(form, units, fuels);
	if (!text) throw new Error('Expected a complete guided query');
	const before = converter.convertText(query);
	const after = converter.convertText(text);
	if ('error' in before || 'error' in after) throw new Error('Expected conversion results');
	expect(after.input.unit_id).toBe(before.input.unit_id);
	expect(after.input.fuel_id).toBe(before.input.fuel_id);
	expect(after.groups).toEqual(before.groups);
	expect(after.target).toEqual(before.target);
});
