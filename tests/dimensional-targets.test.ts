import { describe, expect, it } from 'vitest';
import { getConverter } from '#lib/index.js';
import type { EngineOptions } from '#lib/conversion/types.js';

function rows(input: string, options?: EngineOptions) {
	const result = getConverter().convertText(input, options);
	if ('error' in result) throw new Error(result.error.message);
	return result.groups.flatMap((group) => group.results);
}

function target(input: string, options?: EngineOptions) {
	const targets = rows(input, options).filter((row) => row.is_target);
	expect(targets).toHaveLength(1);
	return targets[0];
}

describe('compound quantities and their display', () => {
	it.each(['1 gCO2/kWh to gCO2e/kWh', '1 kgCO2/L to kgCO2/kg', '1 kgCO2e/m³ to kgCO2/m³'])(
		'refuses %s',
		(query) => {
			expect(target(query)).toMatchObject({ exactness: 'unsupported', raw: null });
		}
	);
	it('refuses to price across incompatible metrics', () => {
		expect(
			rows('1 gCO2/kWh at 2 EUR/gCO2e/kWh').find((row) => row.category === 'cost')?.raw
		).toBeNull();
	});
	it('prices a compatible intensity with the converted magnitude', () => {
		expect(rows('1 kWh/m³ at 100 EUR/MJ/L').find((row) => row.category === 'cost')?.raw).toBe(
			'0.36'
		);
	});
	it('does not strip an exponent zero from a CO2 mass or ignore a precision cap', () => {
		expect(target('1.25e10 kg CO2 to kg CO2')).toMatchObject({
			raw: '12500000000',
			value: '12,500,000,000'
		});
		expect(target('1.25e10 kg CO2 to kg CO2', { maxSigFigs: 2 }).value).toBe('12,000,000,000');
	});
	it('avoids pre-rounding at a half-cent threshold', () => {
		expect(rows('86400 s at 0.005 EUR/day').find((row) => row.category === 'cost')?.value).toBe(
			'~0.01'
		);
	});
	it('cites the target convention even when built from a fuel amount', () => {
		const row = target('1 L diesel to boe');
		expect(row.source_refs).toEqual(expect.arrayContaining(['uk-desnz-ghg-2025', 'nist-sp811']));
		expect(row.warnings.some((w) => w.kind === 'boe_convention')).toBe(true);
	});
});
