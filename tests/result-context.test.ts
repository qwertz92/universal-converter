import { expect, it } from 'vitest';
import { getConverter, loadDataBundle } from '#lib/index.js';
import type { EngineOptions } from '#lib/conversion/types.js';
import { resultSetToCsv } from '#lib/ui/export.js';
import { keyFigures } from '#lib/ui/key-figures.js';
import { resultCitation, resultContextLabel, resultCopyValue } from '#lib/ui/result-row.js';

function convert(query: string, options?: EngineOptions) {
	const result = getConverter().convertText(query, options);
	if ('error' in result) throw new Error(result.error.message);
	return result;
}

it('qualifies a requested biogenic result without promoting it to a generic CO₂ tile', () => {
	const result = convert('1 kg wood pellets to t CO2');
	const answer = result.groups.flatMap((group) => group.results).find((row) => row.is_target);
	if (!answer) throw new Error('Expected a biogenic target row');
	expect(answer.raw).toBe('0.00167718');
	expect(resultContextLabel(answer)).toBe('Biogenic CO₂ (outside the scopes) · UK 2025');
	expect(keyFigures(result, 'mass').map((figure) => figure.label)).not.toContain('CO₂');
	const sources = loadDataBundle().sources.filter((source) =>
		answer.source_refs.includes(source.id)
	);
	expect(resultCitation(answer, sources)).toContain('Biogenic CO₂ (outside the scopes) · UK 2025');
	expect(resultCitation(answer, sources)).toContain('2025 Government GHG Conversion Factors');
	const csvRow = resultSetToCsv(result)
		.split('\r\n')
		.find((line) => line.startsWith('Emissions,t CO2,'));
	expect(csvRow).toContain('Biogenic CO₂ (outside the scopes) · UK 2025');
});

it('preserves the hydrogen combustion scope in the result and CSV', () => {
	const result = convert('1 kg hydrogen to kg CO2');
	const figure = keyFigures(result, 'mass').find((item) => item.label === 'CO₂');
	if (!figure) throw new Error('Expected a CO₂ figure for hydrogen');
	expect(resultContextLabel(figure.row)).toBe('Direct combustion only');
	expect(resultCitation(figure.row, [])).toContain('Direct combustion only');
	expect(resultSetToCsv(result)).toContain('Direct combustion only');
});

it('includes the heating-value basis and factor region and year in citations', () => {
	const result = convert('100 kWh diesel to kg CO2e', { basis: 'hhv' });
	const answer = result.groups.flatMap((group) => group.results).find((row) => row.is_target);
	if (!answer) throw new Error('Expected an emissions target row');
	expect(resultCitation(answer, [])).toContain('HHV · UK 2025');
	const csv = resultSetToCsv(convert('1 kWh electricity', { region: 'EU-27', year: 2025 }));
	expect(csv).toContain('EU-27 2025');
	expect(csv).toContain('EEA early estimate for 2025');
});

it('copies the displayed precision and trailing zeros without number formatting', () => {
	const result = convert('100 m³ natural gas at 0.3 EUR/kWh', { basis: 'hhv' });
	const cost = result.groups.find((group) => group.key === 'cost')?.results[0];
	if (!cost) throw new Error('Expected a cost row');
	expect(resultCopyValue(cost)).toBe('338.70');
	expect(resultCopyValue({ ...cost, value: '~1,234.50', raw: '1234.4986' })).toBe('1234.50');
	expect(resultCopyValue({ ...cost, value: null })).toBe('');
});

it('preserves the factor scope and uncertainty when copying a grid citation', () => {
	const result = convert('1 kWh electricity to t CO2e', { region: 'EU-27', year: 2025 });
	const answer = result.groups.flatMap((group) => group.results).find((row) => row.is_target);
	if (!answer) throw new Error('Missing grid answer');
	expect(resultCitation(answer, [])).toContain('EEA early estimate for 2025');
	expect(resultCitation(answer, [])).toContain('Scope 2');
});

it('qualifies charges computed from separately reported CO₂, including in CSV', () => {
	const result = convert('1 t wood pellets to t CO2 at 200 EUR/t CO2');
	const cost = result.groups.find((group) => group.key === 'cost')?.results[0];
	expect(cost).toMatchObject({ raw: '335.436', region: 'UK', year: 2025, biogenic: true });
	const csv = resultSetToCsv(result)
		.split('\r\n')
		.find((line) => line.startsWith('Cost,EUR,'));
	expect(csv).toContain('Biogenic CO₂ (outside the scopes) · UK 2025');
});

it('keeps the metric and system boundary when sharing a grid emission charge', () => {
	const result = convert('1 kWh electricity at 100 EUR/t CO2e', { region: 'EU-27', year: 2025 });
	const cost = result.groups.find((group) => group.key === 'cost')?.results[0];
	if (!cost) throw new Error('Missing charge');
	expect(resultContextLabel(cost)).toContain('Scope 2');
	expect(resultContextLabel(cost)).toContain('Early estimate');
	expect(resultCitation(cost, [])).toContain('EUR/t CO2e');
	const line = resultSetToCsv(result)
		.split('\r\n')
		.find((row) => row.startsWith('Cost,EUR,'));
	expect(line).toContain('Scope 2');
	expect(line).toContain('EUR/t CO2e');
});
