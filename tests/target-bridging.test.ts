/**
 * A requested target must be ANSWERED, or told precisely why it cannot be
 * (rulebook §C.9). These cases all used to claim the catalog was missing data
 * that the very same response was computed from, or drop the request entirely.
 */

import { describe, expect, it } from 'vitest';
import { getConverter } from '#lib/index.js';
import type { ConversionResult, EngineOptions } from '#lib/conversion/types.js';

const converter = getConverter();

function target(input: string, options?: EngineOptions): ConversionResult | undefined {
	const out = converter.convertText(input, options);
	if ('error' in out) throw new Error(`"${input}" failed: ${JSON.stringify(out.error)}`);
	return out.groups.flatMap((g) => g.results).find((r) => r.is_target);
}

describe('cross-dimension targets outside the display units', () => {
	it('"1 L diesel to t" answers in tonnes instead of claiming there is no density', () => {
		const r = target('1 L diesel to t');
		expect(r?.unit_id).toBe('tonne');
		// 1 L × 832.361 kg/m³ = 0.832361 kg = 0.000832361 t
		expect(Number(r?.raw)).toBeCloseTo(0.000832361, 9);
		expect(r?.exactness).toBe('source_based');
		expect(r?.explanation ?? '').not.toMatch(/not available/i);
	});

	it('the derived row keeps the provenance of the row it came from', () => {
		const r = target('1 L diesel to t');
		expect(r?.source_refs).toContain('uk-desnz-ghg-2025');
		expect(r?.assumptions.length).toBeGreaterThan(0);
	});

	it('"1 L diesel to therm" answers in therms instead of claiming there is no heating value', () => {
		const r = target('1 L diesel to therm');
		expect(r?.unit_id).toBe('therm');
		// 9.905 kWh = 35.658 MJ; 1 therm = 105.505585262 MJ
		expect(Number(r?.raw)).toBeCloseTo(0.33797, 4);
	});

	it('"1 kg diesel to gal" answers a volume', () => {
		const r = target('1 kg diesel to gal');
		expect(r?.unit_id).toBe('us_gallon');
		expect(Number(r?.raw)).toBeGreaterThan(0);
	});

	it('a genuinely missing property is still reported as missing', () => {
		// crude oil deliberately ships no density.
		const r = target('1 L crude oil to t');
		expect(r?.value).toBeNull();
		expect(r?.exactness).toBe('context_required');
	});
});

describe('power targets are answered, not dropped', () => {
	it('"5 kW to MJ" prompts for a duration in the requested unit', () => {
		const r = target('5 kW to MJ');
		expect(r).toBeDefined();
		expect(r?.unit_id).toBe('megajoule');
		expect(r?.exactness).toBe('context_required');
		expect(r?.missing).toContain('time');
	});

	it('"5 kW for 2 h to MJ" answers 36 MJ', () => {
		const r = target('5 kW for 2 h to MJ');
		expect(Number(r?.raw)).toBeCloseTo(36, 6);
		expect(r?.exactness).toBe('exact');
	});
});

describe('converting power from a fuel to a material or emission amount', () => {
	it.each([
		['kg', 'kilogram'],
		['L', 'liter'],
		['kg CO2e', 'kilogram_co2e']
	])('1 kW diesel to %s asks for a duration', (unit, id) => {
		const answer = target(`1 kW diesel to ${unit}`);
		expect(answer?.unit_id).toBe(id);
		expect(answer?.raw).toBeNull();
		expect(answer?.exactness).toBe('context_required');
		expect(answer?.missing).toEqual(['time']);
		expect(answer?.explanation).toContain('1 kW diesel to');
	});

	it('computes and explains the chain from power, duration, heating value, density and emissions factor', () => {
		const out = converter.convertText('1 kW diesel for 3 h to kg CO2e');
		if ('error' in out) throw new Error(out.error.message);
		const answer = out.groups.flatMap((group) => group.results).find((row) => row.is_target);
		const formulas = out.groups
			.find((group) => group.key === 'formula')
			?.results.map((r) => r.explanation);
		// 3 kWh = 10.8 MJ; divide by the cited 42.839 MJ/kg, then by 832.361 kg/m³.
		// The DESNZ factor of 2.57082 kg CO2e/L corresponds to 2570.82 kg CO2e/m³.
		expect(Number(answer?.raw)).toBeCloseTo((10.8 / 42.839 / 832.361) * 2570.82, 10);
		expect(formulas).toEqual(
			expect.arrayContaining([
				expect.stringContaining('1 kW × 3 h'),
				expect.stringContaining('10.8 MJ ÷ 42.839 MJ/kg'),
				expect.stringContaining('÷ 832.361 kg/m³'),
				expect.stringContaining('× 2.57082 kgCO2e/L')
			])
		);
		expect(answer?.source_refs).toEqual(['uk-desnz-ghg-2025']);
	});

	it('includes the Julian-year convention in a derived fuel emissions result', () => {
		const answer = target('1 kW diesel for 1 year to g CO2e');
		expect(Number(answer?.raw)).toBeCloseTo((8766 * 3.6 * 2570820) / 42.839 / 832.361, 7);
		expect(answer?.source_refs).toEqual(
			expect.arrayContaining(['uk-desnz-ghg-2025', 'spec-conversion-rules'])
		);
	});

	it('leaves electricity mass unsupported without asking for a duration', () => {
		const answer = target('1 kW electricity to kg');
		expect(answer?.exactness).toBe('unsupported');
		expect(answer?.missing).toBeUndefined();
	});
});

describe('fuel context for power with a duration', () => {
	it('requests a fuel to convert 1 kW for 1 h to volume', () => {
		const answer = target('1 kW for 1 h to L');
		expect(answer?.raw).toBeNull();
		expect(answer?.exactness).toBe('context_required');
		expect(answer?.missing).toEqual(['fuel']);
	});

	it.each(['1 kW lignite for 1 h to L', '1 kWh lignite to L'])(
		'reports unavailable density for %s',
		(query) => {
			const answer = target(query);
			expect(answer?.raw).toBeNull();
			expect(answer?.exactness).toBe('context_required');
			expect(answer?.missing).toEqual(['density']);
			expect(answer?.explanation).toContain('lignite needs a density');
		}
	);
});
