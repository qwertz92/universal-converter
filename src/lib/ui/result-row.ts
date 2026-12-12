/**
 * Whether a result row has anything to show behind its "Details" disclosure.
 * Shared by the row (to render the button) and its group card (to reserve the
 * button's slot on rows without one, so badges and copy buttons line up in a
 * column instead of shifting row by row).
 */

import type { ConversionResult, Source } from '#lib/conversion/types.js';
import { SCOPE_LABEL } from '#lib/emissions/scopes.js';
import { formatRange } from '#lib/formatting/numbers.js';

export function rowHasDetail(result: ConversionResult): boolean {
	// Value-less rows already show their explanation inline — the disclosure is
	// only worth rendering when it adds something beyond that.
	return Boolean(
		result.formula ||
		result.assumptions.length ||
		result.warnings.length ||
		result.source_refs.length ||
		(result.value !== null && result.explanation)
	);
}

/** The qualifiers that must stay visible next to a number or its citation. */
export function resultContextLabel(result: ConversionResult, includeBasis = true): string {
	const labels: string[] = [];
	if (result.biogenic) labels.push('Biogenic CO₂ (outside the scopes)');
	if (result.warnings.some((warning) => warning.kind === 'hydrogen_combustion_only')) {
		labels.push('Direct combustion only');
	}
	if (includeBasis && result.basis) labels.push(result.basis.toUpperCase());
	const placeAndTime = [result.region, result.year].filter((part) => part !== undefined).join(' ');
	if (placeAndTime) labels.push(placeAndTime);
	if (result.scope && !result.biogenic) labels.push(SCOPE_LABEL[result.scope]);
	if (
		result.warnings.some((w) => w.kind === 'factor_uncertainty' && /early estimate/i.test(w.text))
	) {
		labels.push('Early estimate');
	}
	return labels.join(' · ');
}

/** Copy the displayed number with its rounding and trailing zeros intact. */
export function resultCopyValue(result: ConversionResult): string {
	return (result.value ?? '').replace(/^~/, '').replaceAll(',', '');
}

/** Include the factor scope and any published limitations with a shared value. */
export function factorNote(result: ConversionResult): string {
	return [
		result.category === 'emissions' ||
		(result.category === 'cost' &&
			(result.scope || result.warnings.some((w) => w.kind === 'hydrogen_combustion_only')))
			? result.explanation
			: undefined,
		...result.warnings
			.filter((warning) => warning.kind === 'factor_uncertainty')
			.map((warning) => warning.text)
	]
		.filter(Boolean)
		.join(' · ');
}

export function resultCitation(result: ConversionResult, sources: readonly Source[]): string {
	if (result.value === null) return '';
	const context = [resultContextLabel(result), factorNote(result)].filter(Boolean).join(' · ');
	const range = result.range
		? `, range ${formatRange(result.range.low, result.range.high, result.exactness)} ${result.unit_label}`
		: '';
	const titles = sources.map((source) => source.title).join(', ');
	return `${result.value} ${result.unit_label} (${result.exactness}${range})${context ? ` · ${context}` : ''}${titles ? ` — source: ${titles}` : ''}`;
}
