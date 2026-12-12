import { describe, expect, it } from 'vitest';
import { loadDataBundle } from '#lib/data/load-data.js';
import { canConvertWithinDimension, convertWithinDimension } from '#lib/units/exact-conversions.js';
import { UnitRegistry } from '#lib/units/registry.js';

const registry = new UnitRegistry(loadDataBundle().units);

function getUnit(id: string) {
	const unit = registry.get(id);
	if (!unit) throw new Error(`unit ${id} missing from catalog`);
	return unit;
}

describe('compound unit conversions', () => {
	it.each([
		['3.6', 'mj_per_kg', 'kwh_per_kg', '1'],
		['1', 'kwh_per_m3', 'mj_per_l', '0.0036'],
		['1', 'kwh_per_l', 'mj_per_m3', '3600'],
		['3.6', 'g_co2_per_kwh', 'kg_co2_per_gj', '1'],
		['1', 'kg_co2_per_gj', 'g_co2_per_kwh', '3.6'],
		['1', 'kg_co2_per_l', 'kg_co2_per_m3', '1000'],
		['1', 'kg_co2e_per_m3', 'kg_co2e_per_l', '0.001']
	])('converts %s %s to %s', (value, from, to, expected) => {
		const source = getUnit(from);
		const target = getUnit(to);
		expect(canConvertWithinDimension(source, target)).toBe(true);
		expect(convertWithinDimension(value, source, target)).toBe(expected);
	});

	it.each([
		['mj_per_kg', 'mj_per_l'],
		['g_co2_per_kwh', 'g_co2e_per_kwh'],
		['kg_co2_per_l', 'kg_co2e_per_m3'],
		['kg_co2_per_l', 'kg_co2_per_kg'],
		['kg_co2_per_gj', 'kg_co2_per_m3']
	])('rejects %s to %s', (from, to) => {
		const source = getUnit(from);
		const target = getUnit(to);
		expect(canConvertWithinDimension(source, target)).toBe(false);
		expect(() => convertWithinDimension('1', source, target)).toThrow('incompatible units');
	});

	it('rejects units with an undefined emission intensity relationship', () => {
		const unknown = { ...getUnit('kg_co2_per_gj'), id: 'unknown_intensity' };
		expect(canConvertWithinDimension(unknown, unknown)).toBe(false);
		expect(() => convertWithinDimension('1', unknown, unknown)).toThrow('incompatible units');
	});

	it('keeps exact quotients when the conversion factor alone would repeat', () => {
		expect(convertWithinDimension('3600', getUnit('joule'), getUnit('watt_hour'))).toBe('1');
		expect(convertWithinDimension('4186.8', getUnit('joule'), getUnit('kilocalorie'))).toBe('1');
	});

	it('preserves all digits in an identity conversion', () => {
		const value = '12345678901234567890123456789012345678901234567890.25';
		const unit = getUnit('kg_co2_per_gj');
		expect(convertWithinDimension(value, unit, unit)).toBe(value);
	});
});

it('preserves digits beyond the usual working precision in a terminating conversion', () => {
	expect(
		convertWithinDimension(
			'1.0000000000000000000000000000000000000005',
			getUnit('kilowatt_hour'),
			getUnit('watt_hour')
		)
	).toBe('1000.0000000000000000000000000000000000005');
});
