/**
 * Exact, dimension-internal conversion via decimal.js (spec §3.1). All
 * arithmetic uses decimal strings — never a float chain (AGENTS.md, spec §4.2).
 *
 * Conversion within a dimension: value_in_target =
 *   (value × from.to_base_factor) / to.to_base_factor
 * carried out at high precision, returned as a full-precision decimal string.
 */

import Decimal from 'decimal.js';
import type { Unit } from '#lib/conversion/types.js';

// Generous working precision; display rounding happens later (rulebook §C.7).
Decimal.set({ precision: 40 });

// Queries can contain up to 200 characters. Leave room for unit factors
// when a long decimal would otherwise lose significant digits during scaling.
// Keep this local so the normal precision of the contextual pipelines is stable.
export const ExtendedDecimal = Decimal.clone({ precision: 256 });

export function scaleAmount(value: string, ...operands: string[]): Decimal {
	const amount = new Decimal(value);
	const digits = operands.reduce((n, next) => n + new Decimal(next).sd(), amount.sd());
	return digits > 24 ? new ExtendedDecimal(value) : amount;
}

type EmissionIntensityGroup = `${'co2' | 'co2e'}_per_${'energy' | 'mass' | 'volume'}`;

const EMISSION_INTENSITY_GROUPS = new Map<string, EmissionIntensityGroup>([
	['g_co2_per_kwh', 'co2_per_energy'],
	['kg_co2_per_gj', 'co2_per_energy'],
	['kg_co2_per_kg', 'co2_per_mass'],
	['kg_co2_per_l', 'co2_per_volume'],
	['kg_co2_per_m3', 'co2_per_volume'],
	['g_co2e_per_kwh', 'co2e_per_energy'],
	['kg_co2e_per_kg', 'co2e_per_mass'],
	['kg_co2e_per_l', 'co2e_per_volume'],
	['kg_co2e_per_m3', 'co2e_per_volume']
]);

export function toDecimal(value: string | number): Decimal {
	return new Decimal(value);
}

/** Whether both units use the same base, including the metric and denominator for intensities. */
export function canConvertWithinDimension(from: Unit, to: Unit): boolean {
	if (from.dimension !== to.dimension) return false;
	if (from.dimension !== 'emission_intensity') return true;
	const fromGroup = EMISSION_INTENSITY_GROUPS.get(from.id);
	return fromGroup !== undefined && fromGroup === EMISSION_INTENSITY_GROUPS.get(to.id);
}

/**
 * Convert between units that share a base. Throws for incompatible units.
 */
export function convertWithinDimension(value: string, from: Unit, to: Unit): string {
	if (!canConvertWithinDimension(from, to)) {
		throw new Error(`convertWithinDimension: incompatible units ${from.id} -> ${to.id}`);
	}
	const amount = scaleAmount(value);
	if (from.to_base_factor === to.to_base_factor) return amount.toFixed();
	// Dividing the factors first can round a repeating ratio before it cancels.
	return amount.times(from.to_base_factor).div(to.to_base_factor).toFixed();
}

/** Convert a value to the unit's base (multiply by to_base_factor). */
export function toBaseValue(value: string, unit: Unit): string {
	return scaleAmount(value).times(unit.to_base_factor).toFixed();
}

/** Convert a base-unit value into `unit` (divide by to_base_factor). */
export function fromBaseValue(baseValue: string, unit: Unit): string {
	return scaleAmount(baseValue).div(unit.to_base_factor).toFixed();
}
