/**
 * Grid-electricity region/year emissions (rulebook §C.6, roadmap 0.2 item 1).
 *
 * With a region+year that matches a cited factor in the real catalog, the
 * engine multiplies the input energy through the factor and returns the GHG
 * MASS for the user's amount as `region_year_specific`, labeled with the
 * factor's own metric. Missing region/year combinations remain context_required.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getConverter } from '#lib/index.js';
import { gridIntensityOptions } from '#lib/ui/engine.js';
import type { ConversionResult, EngineOptions } from '#lib/conversion/types.js';

const converter = getConverter();

/**
 * How many region+year grid factors the catalog actually cites. Counted rather
 * than hardcoded: adding a region (the US landed in v0.3.10) should extend the
 * illustrative list, not fail the test that guards it.
 */
const citedGridFactors = gridIntensityOptions().length;

function emissionsFor(text: string, options?: EngineOptions): ConversionResult | undefined {
	const out = converter.convertText(text, options);
	if ('error' in out) throw new Error(`parse failed: ${JSON.stringify(out.error)}`);
	return out.groups.flatMap((g) => g.results).find((r) => r.category === 'emissions');
}

describe('electricity + matching region/year → region_year_specific mass', () => {
	it('5 kWh electricity, UK 2025 → 0.885 kg CO2e (5 × 177 g/kWh)', () => {
		const r = emissionsFor('5 kWh electricity', { region: 'UK', year: 2025 });
		expect(r?.exactness).toBe('region_year_specific');
		expect(r?.raw).toBe('0.885');
		expect(r?.value).toBe('~0.885');
		expect(r?.unit_id).toBe('kilogram_co2e');
		expect(r?.unit_label).toBe('kg CO2e');
		expect(r?.source_refs).toEqual(['uk-desnz-ghg-2025']);
	});

	it('1 MWh electricity, UK 2025 → 177 kg CO2e (1000 kWh × 177 g/kWh)', () => {
		const r = emissionsFor('1 MWh electricity', { region: 'UK', year: 2025 });
		expect(r?.raw).toBe('177');
		expect(r?.value).toBe('~177');
		expect(r?.unit_label).toBe('kg CO2e');
	});

	it('the grid-intensity assumption + factor uncertainty are attached to the result', () => {
		const r = emissionsFor('1 kWh electricity', { region: 'UK', year: 2025 });
		const assumption = r?.assumptions.find((a) => a.kind === 'grid_intensity');
		expect(assumption?.text).toContain('UK 2025');
		expect(assumption?.text).toContain('177');
		expect(assumption?.source_refs).toEqual(['uk-desnz-ghg-2025']);
		// DESNZ publishes the factor as generation-only — that caveat must surface.
		expect(r?.warnings.some((w) => w.kind === 'factor_uncertainty')).toBe(true);
	});

	it('the formula names metric, scope and region/year of the factor applied', () => {
		const r = emissionsFor('1 kWh electricity', { region: 'UK', year: 2025 });
		// The amount and the factor, in units a reader can multiply — it used to
		// read 'electricity amount x 177 g_co2e_per_kwh', a placeholder times a
		// raw unit id, which is not a calculation anyone can check.
		expect(r?.formula).toContain('1 kWh ×');
		expect(r?.formula).toContain('177 gCO2e/kWh');
		expect(r?.formula).not.toContain('g_co2e_per_kwh');
		expect(r?.formula).toContain('UK 2025');
	});
});

describe('electricity without a matching factor stays context_required', () => {
	it('no region/year → context_required with every illustrative example', () => {
		const r = emissionsFor('1 kWh electricity');
		expect(r?.exactness).toBe('context_required');
		expect(r?.missing).toEqual(expect.arrayContaining(['region', 'year']));
		// Counted from the catalog, not hardcoded: shipping a new region/year
		// factor should extend this list, not break the test that guards it.
		expect(r?.illustrative_examples?.length).toBe(citedGridFactors);
	});

	it('a region/year combination NOT in the catalog (DE 2024) → context_required, nothing invented', () => {
		const r = emissionsFor('1 kWh electricity', { region: 'DE', year: 2024 });
		expect(r?.exactness).toBe('context_required');
		expect(r?.value).toBeNull();
		expect(r?.explanation).toContain('DE 2024');
		// Counted from the catalog, not hardcoded: shipping a new region/year
		// factor should extend this list, not break the test that guards it.
		expect(r?.illustrative_examples?.length).toBe(citedGridFactors);
	});

	it('a matching region with the WRONG year (UK 2023) → context_required', () => {
		const r = emissionsFor('1 kWh electricity', { region: 'UK', year: 2023 });
		expect(r?.exactness).toBe('context_required');
		expect(r?.value).toBeNull();
	});

	it('region without year → context_required (both are required)', () => {
		const r = emissionsFor('1 kWh electricity', { region: 'UK' });
		expect(r?.exactness).toBe('context_required');
		expect(r?.value).toBeNull();
	});
});

describe('grid electricity with an explicit duration', () => {
	it('computes both US emissions metrics from power × time', () => {
		const out = converter.convertText('1 kW electricity for 3 h to g CO2e', {
			region: 'US',
			year: 2023
		});
		if ('error' in out) throw new Error(out.error.message);
		const rows = out.groups.flatMap((group) => group.results);
		const target = rows.find((row) => row.is_target);
		expect(out.target?.resolved).toBe(true);
		expect(Number(target?.raw)).toBeCloseTo(3 * 349.674358033, 8);
		expect(target?.explanation).toMatch(/scope 2/i);
		expect(target?.source_refs).toEqual(['epa-egrid-2023']);
		expect(Number(rows.find((row) => row.unit_id === 'kilogram_co2')?.raw)).toBeCloseTo(
			(3 * 347.996066264) / 1000,
			10
		);
		expect(rows.find((row) => row.unit_id === 'kilowatt_hour')?.formula).toContain('1 kW × 3 h');
	});

	it('asks for time before claiming electricity emissions can be computed', () => {
		const out = converter.convertText('1 kW electricity to kg CO2e', { region: 'UK', year: 2025 });
		if ('error' in out) throw new Error(out.error.message);
		const target = out.groups.flatMap((group) => group.results).find((row) => row.is_target);
		expect(target?.missing).toEqual(['time']);
		expect(target?.raw).toBeNull();
	});

	it('names the requested metric and chosen grid where only the other metric is available', () => {
		const out = converter.convertText('1 kWh electricity to kg CO2', {
			region: 'UK',
			year: 2025
		});
		if ('error' in out) throw new Error(out.error.message);
		const target = out.groups.flatMap((group) => group.results).find((row) => row.is_target);
		expect(target?.raw).toBeNull();
		expect(target?.explanation).toContain('No cited kg CO2 factor for grid electricity in UK 2025');
	});
});

describe('EU-27 grid factors match the published EEA series', () => {
	const csv = readFileSync(
		new URL(
			'../data/provenance/eea-electricity-intensity-figure-1-2026-12-01.csv',
			import.meta.url
		),
		'utf8'
	);
	const [head, ...data] = csv.trimEnd().split(/\r?\n/);
	const yearIndex = head.split(',').indexOf('Year');
	const factorIndex = head
		.split(',')
		.indexOf('Greenhouse gas (GHG) emission intensity (gCO2e/kWh)');
	const byYear = new Map(
		data.map((line) => {
			const fields = line.split(',');
			return [Number(fields[yearIndex]), fields[factorIndex]];
		})
	);

	it.each([2022, 2023, 2024, 2025])('%s yields the published CO2e factor', (year) => {
		const factor = byYear.get(year);
		expect(factor).toBeTruthy();
		const row = emissionsFor('1 kWh electricity to g CO2e', { region: 'EU-27', year });
		expect(row?.raw).toBe(factor);
		expect(row?.unit_id).toBe('gram_co2e');
		expect(row?.is_target).toBe(true);
		expect(row?.exactness).toBe('region_year_specific');
		expect(row?.source_refs).toEqual(['eea-electricity-intensity']);
	});

	it('2025 points out that EEA published an early estimate', () => {
		const row = emissionsFor('1 kWh electricity', { region: 'EU-27', year: 2025 });
		expect(row?.warnings.some((warning) => /early estimate/i.test(warning.text))).toBe(true);
	});

	it('keeps old region/year links valid and identifies the unavailable CO2-only metric', () => {
		const out = converter.convertText('1 kWh electricity to kg CO2', {
			region: 'EU-27',
			year: 2023
		});
		if ('error' in out) throw new Error(out.error.message);
		const rows = out.groups.flatMap((group) => group.results);
		const target = rows.find((row) => row.is_target);
		expect(target?.raw).toBeNull();
		expect(target?.explanation).toContain(
			'No cited kg CO2 factor for grid electricity in EU-27 2023'
		);
		expect(rows.find((row) => row.unit_id === 'kilogram_co2e')?.raw).toBe('0.2056543');
	});
});
