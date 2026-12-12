/**
 * The conversion engine (spec §3, rulebook §B/§C). `createConverter(dataBundle)`
 * returns `{ parse, convert, convertText }`.
 *
 * Responsibilities:
 *  - dimension-internal result groups for pure units (exact / standard_definition);
 *  - fuel-equivalent + industrial-unit groups for energy inputs (rulebook §C.8);
 *  - power → context_required for the missing time (NEVER auto kW→kWh — §D.1);
 *  - power×time → energy when a time is supplied (§B.3);
 *  - CO2 ↔ CO2e → unsupported, no path (§B.2, §C.5, §D.6);
 *  - fuel pipeline: volume↔mass (density), volume/mass→energy (HV, basis-labeled),
 *    energy densities, fuel equivalents (§B.3, §C.1);
 *  - emissions pipeline: fuel → CO2 (+ CO2e only when a CO2e factor exists),
 *    biogenic CO2 separate, hydrogen combustion = 0, electricity context_required
 *    (§C.5, §C.6).
 *
 * All arithmetic is decimal.js on decimal strings; display rounding is applied
 * by the formatting layer, keyed off each result's exactness (§C.7).
 */

import Decimal from 'decimal.js';
import type {
	Assumption,
	ConversionResult,
	ConversionResultSet,
	Converter,
	DataBundle,
	Efficiency,
	EmissionFactor,
	EngineOptions,
	Exactness,
	Fuel,
	HeatingBasis,
	IllustrativeExample,
	ParsedQuery,
	ParseError,
	Price,
	Quantity,
	ResultGroupKey,
	Unit,
	Warning
} from './types';
import { UnitRegistry } from '#lib/units/registry.js';
import { FuelRegistry } from '#lib/fuels/registry.js';
import {
	canConvertWithinDimension,
	convertWithinDimension,
	ExtendedDecimal,
	scaleAmount,
	toBaseValue
} from '#lib/units/exact-conversions.js';
import { parseQuery } from './parser';
import { combineExactness } from './precision';
import { ResultSetBuilder } from './result-groups';
import { formatValue, roundToSigFigs, sigFigsFor } from '#lib/formatting/numbers.js';
import { unitLabel } from '#lib/formatting/units.js';
import { step } from './formulas';
import { resolveDensity, volumeToMassKg, massToVolumeM3 } from '#lib/fuels/density.js';
import {
	allHeatingValues,
	amountToEnergyJ,
	basisLabel,
	energyToAmountBase,
	pickHeatingValue,
	type HeatingValueResolved
} from '#lib/fuels/heating-values.js';
import { isElectricity, isHydrogen } from '#lib/fuels/fuel-types.js';
import { CO2_CO2E_EXPLANATION, isCo2Co2eCrossing } from '#lib/emissions/co2-vs-co2e.js';
import { applyFactor, factorInputKind, factorUnitLabel } from '#lib/emissions/factors.js';
import { POLLUTANT_LABEL, SCOPE_LABEL } from '#lib/emissions/scopes.js';
import {
	biogenicCo2Warning,
	boeConventionWarning,
	hydrogenCombustionWarning,
	negativeAmountWarning,
	representativeValueWarning
} from './warnings';

Decimal.set({ precision: 40 });

// Keep every digit of a printed engine quantity (up to 256 significant
// digits) times a tariff from the 200-character query when comparing cents.
const FormulaDecimal = Decimal.clone({ precision: 512 });

/** A fuel amount's energy on one basis, with the resolved HV and (when the
 *  source records genuine spread) the low–high energy range in joules. */
interface EnergyForBasis {
	joules: string;
	joulesRange?: { low: string; high: string };
	hv: HeatingValueResolved;
	/** Which heating value was actually used — the caller needs this to write an
	 *  honest calculation path when a VOLUME input had to go through a per-MASS
	 *  heating value (the density step must be visible, not implied). */
	via: 'per_mass' | 'per_volume';
}

/**
 * `unit_id` for a cost row. Money is not a catalog unit — there are no exchange
 * rates in this tool and the currency is whatever label the user typed — but
 * `ConversionResult.unit_id` is required, so cost rows carry this sentinel. It
 * deliberately does not resolve in the unit registry, which is what keeps a
 * cost out of every dimension-based lookup.
 */
const CURRENCY_UNIT_ID = 'currency';

/** Dimensions the fuel pipeline can bridge between (via density / heating value). */
const BRIDGEABLE_VIA_FUEL = new Set<Unit['dimension']>(['mass', 'volume', 'energy']);

/** True for a value that is strictly below zero, tolerating a non-numeric string. */
function isNegativeValue(value: string): boolean {
	try {
		return new Decimal(value).isNegative() && !new Decimal(value).isZero();
	} catch {
		return false;
	}
}

/** Whether a dimension is a GHG mass (the thing an emissions answer is in). */
function isEmissionMass(dim: Unit['dimension']): boolean {
	return dim === 'emission_mass_co2' || dim === 'emission_mass_co2e';
}

/** Energy units to show in the "Fuel Equivalents" group for a pure energy input. */
const FUEL_EQUIVALENT_UNITS = ['toe', 'boe', 'tce'];
/** Energy units to show in the "Industrial Units" group. */
const INDUSTRIAL_UNITS = ['therm', 'mmbtu', 'quad'];
/** Primary energy display targets for a pure energy input. */
const ENERGY_DISPLAY_UNITS = [
	'joule',
	'kilojoule',
	'megajoule',
	'gigajoule',
	'kilowatt_hour',
	'megawatt_hour',
	'btu'
];

export function createConverter(data: DataBundle): Converter {
	const units = new UnitRegistry(data.units);
	const fuels = new FuelRegistry(data.fuels);
	const factorsById = new Map(data.emissionFactors.map((f) => [f.id, f]));

	function parse(text: string) {
		return parseQuery(text, units, fuels);
	}

	function convert(query: ParsedQuery, options: EngineOptions = {}): ConversionResultSet {
		// Runtime-normalise the basis: a raw JSON caller can bypass TS and any
		// unknown string would otherwise silently produce "not available" rows.
		const basis: HeatingBasis = options.basis === 'hhv' ? 'hhv' : 'lhv';
		const unit = units.get(query.unit_id);
		if (!unit) {
			// Should not happen (parser validated), but fail safe.
			return unsupportedSet(query, `Unknown unit '${query.unit_id}'.`);
		}
		const fuel = query.fuel_id ? fuels.get(query.fuel_id) : undefined;
		const target = query.target_unit_id ? units.get(query.target_unit_id) : undefined;
		// A duration written into the query ("5 kW for 3 h") is as explicit as one
		// supplied via options, and it is the one the user can actually see, so it
		// wins. Neither is ever assumed (rulebook §D.1).
		const opts: EngineOptions = { ...options, basis, time: query.time ?? options.time };

		const input: ConversionResultSet['input'] = {
			value: query.value,
			unit_id: unit.id,
			unit_label: unitLabel(unit),
			fuel_id: fuel?.id,
			fuel_label: fuel?.names[0],
			original_input: query.original_input
		};
		// A secondary energy or average-power row can also use this duration.
		const usesTime = unit.dimension === 'power' || unit.dimension === 'energy';
		if (usesTime && opts.time) {
			const timeUnit = units.get(opts.time.unit_id);
			if (timeUnit?.dimension === 'time') {
				input.duration = `${opts.time.value} ${unitLabel(timeUnit)}`;
			}
		}
		const builder = new ResultSetBuilder(input);
		for (const note of query.notes ?? []) {
			builder.addAssumption({ kind: 'parser_note', text: note });
		}
		// A negative amount is deliberately allowed (see tests/engine-robustness),
		// but an unlabeled "-2.54 kg CO2" reads as a removal rather than a saving.
		if (isNegativeValue(query.value)) builder.addWarning(negativeAmountWarning());

		// Route by the input unit's dimension. convert() is public API: a
		// hand-built ParsedQuery/EngineOptions can carry non-numeric strings that
		// would throw deep inside decimal.js — fail as a structured result, not
		// an exception (the parser-validated path never hits this).
		try {
			switch (unit.dimension) {
				case 'energy':
					buildEnergyGroups(builder, query.value, unit, opts);
					if (opts.time || target?.dimension === 'power') {
						const output = target?.dimension === 'power' ? target : units.get('kilowatt');
						if (output) builder.add(averagePower(query.value, unit, output, opts));
					}
					if (fuel) buildFuelFromEnergy(builder, query.value, unit, fuel, basis, opts);
					break;
				case 'power': {
					const energy = buildPowerGroups(builder, query.value, unit, opts);
					if (fuel && energy && energy.raw !== null) {
						buildFuelFromEnergy(
							builder,
							energy.raw,
							units.get(energy.unit_id)!,
							fuel,
							basis,
							opts,
							energyFromPowerJ(query.value, unit, opts.time)
						);
					}
					break;
				}
				case 'mass':
					buildMassGroups(builder, query.value, unit, opts);
					if (fuel) buildFuelFromMass(builder, query.value, unit, fuel, basis, opts);
					else builder.add(contextPickMaterial('energy', unit));
					break;
				case 'volume':
					buildVolumeGroups(builder, query.value, unit, opts);
					if (fuel) buildFuelFromVolume(builder, query.value, unit, fuel, basis, opts);
					else builder.add(contextPickMaterial('energy', unit));
					break;
				case 'time':
					buildTimeGroups(builder, query.value, unit, opts);
					break;
				default:
					// Pseudo-dimensions: show the value in its own group; no bridging.
					builder.add(
						convertResult(query.value, unit, unit, groupForDimension(unit.dimension), opts)
					);
			}
			// An explicitly requested target must always be answered — or told,
			// precisely, why it cannot be (§C.8). It never replaces the other groups.
			if (target) ensureTarget(builder, query.value, unit, target, fuel, opts);
			// A price is the user's own number, so it is applied last, on top of
			// whatever the pipeline managed to produce.
			// Efficiency before price, so a cost can be asked of either the energy
			// bought or the heat delivered without the two being confused.
			if (query.efficiency) addDelivered(builder, query.efficiency, unit, opts);
			if (query.price) addCost(builder, query.price, query.value, unit, opts, fuel);
		} catch (e) {
			return unsupportedSet(
				query,
				`Could not compute this conversion: ${e instanceof Error ? e.message : String(e)}`
			);
		}

		const set = builder.build();
		if (target) highlightTarget(set, target, basis);
		return set;
	}

	/**
	 * Apply an appliance efficiency the USER supplied: how much of the energy
	 * bought actually reaches the room.
	 *
	 * Same licence as `addCost` — the catalog ships no efficiency table because
	 * real boilers and heat pumps vary far too widely for a default to be true of
	 * anyone, but the number on someone's own data plate is theirs. It is applied
	 * to the energy figure the pipeline produced, so `100 m³ natural gas at 85%
	 * efficiency` works through the calorific value already in hand.
	 *
	 * The input energy is deliberately NOT replaced: buying 100 kWh of gas and
	 * getting 85 kWh of heat are two different facts and both stay on screen.
	 */
	function addDelivered(
		builder: ResultSetBuilder,
		efficiency: Efficiency,
		from: Unit,
		options: EngineOptions
	): void {
		const kwh = units.get('kilowatt_hour');
		const gap = builder.missingEnergyBasis;
		if (gap && kwh) {
			builder.add({ ...gap, category: 'delivered', unit_id: kwh.id, unit_label: unitLabel(kwh) });
			return;
		}
		// Which unit the delivered figure appears in must not depend on bucket
		// order. Answer in the unit the reader typed when they typed an energy
		// one; otherwise in kWh, which is how heat and electricity are billed.
		const source =
			(from.dimension === 'energy' ? builder.resultFor(from.id) : undefined) ??
			builder.resultFor('kilowatt_hour') ??
			builder.findValueInDimension('energy', (id) => units.get(id));

		if (!source || source.raw === null || !kwh) {
			builder.add({
				value: null,
				raw: null,
				unit_id: kwh?.id ?? from.id,
				unit_label: kwh ? unitLabel(kwh) : unitLabel(from),
				category: 'delivered',
				exactness: 'context_required',
				explanation: `An efficiency of ${efficiency.label} applies to an amount of energy, and this query does not produce one. For a fuel, name it (e.g. "100 m³ natural gas at ${efficiency.label}") so the energy can be derived first.`,
				assumptions: [],
				warnings: [],
				source_refs: []
			});
			return;
		}

		const sourceUnit = units.get(source.unit_id) ?? kwh;
		const delivered = new Decimal(source.raw).times(efficiency.ratio);
		// The BADGE is what a reader scans, and it must not claim a provenance
		// this number does not have. EXACTNESS_ORDER deliberately ranks a user
		// assumption ABOVE source_based (the reader's own figure is exact FOR
		// THEM), so combineExactness returns source_based here — technically the
		// documented floor, but it puts a provenance claim on a figure that rests
		// on a tariff nobody sourced. A number containing the reader's own input is
		// at best a user assumption, whatever the rest of the chain was; the
		// underlying quality is named in the explanation instead.
		const underlying = source.exactness;
		const exactness: Exactness = 'user_assumption';
		// The BADGE and the PRECISION are different questions. Badging the row as
		// a user assumption is right; letting that badge also set the display
		// precision is not — user_assumption allows 6 significant figures and no
		// approximation marker, so a delivered figure resting on lignite's
		// 5.5-21.6 MJ/kg estimate started printing 2.80972 kWh where the energy
		// row above it said ~3.31. The floor still governs how much may be shown.
		const precisionFloor = combineExactness(underlying, exactness);
		const rounded = roundToSigFigs(
			delivered.toFixed(),
			sigFigsFor(precisionFloor, options.maxSigFigs)
		);

		builder.add({
			value: formatValue(rounded, precisionFloor),
			raw: delivered.toFixed(),
			unit_id: sourceUnit.id,
			unit_label: unitLabel(sourceUnit),
			category: 'delivered',
			basis: source.basis,
			range: scaledRange(source, efficiency.ratio),
			exactness,
			formula: `${source.raw} ${unitLabel(sourceUnit)} × ${efficiency.ratio} (${efficiency.label}) = ${rounded} ${unitLabel(sourceUnit)}`,
			assumptions: [
				...source.assumptions,
				{
					kind: 'user_input',
					text: `efficiency: your figure of ${efficiency.label} — this tool ships no efficiency table`
				}
			],
			warnings:
				efficiency.kind === 'percent' && new Decimal(efficiency.ratio).greaterThan(1)
					? [
							{
								kind: 'representative_value',
								severity: 'caution',
								text: `${efficiency.label} is above 100%. That is real for a heat pump, which moves heat rather than making it — but then the figure is a COP, and a condensing boiler can also exceed 100% on a net calorific value (LHV/NCV) basis. Check which one you meant.`
							}
						]
					: [],
			source_refs: source.source_refs,
			explanation: `Of the ${source.value} ${unitLabel(sourceUnit)} going in, ${rounded} ${unitLabel(sourceUnit)} is delivered at ${efficiency.label}. The efficiency is yours, not a published one; the energy it acts on is ${underlying.replace(/_/g, ' ')}.`
		});
	}

	/**
	 * Multiply a result by a price the USER supplied.
	 *
	 * This is the one number in the whole tool that does not come from a source,
	 * and it is allowed precisely because it does not come from us either: the
	 * catalog holds no tariffs, so the rate is the reader's own figure and the
	 * cost is labeled `user_assumption`. Three things follow from that and are
	 * enforced here:
	 *
	 *  - the cost is never more exact than the quantity it rests on, so the
	 *    exactness is combined rather than taken from the price alone;
	 *  - the currency is echoed as a label and never converted — there are no
	 *    exchange rates in this tool and there will not be any;
	 *  - if the priced unit is not among the results, the answer says which unit
	 *    is missing instead of silently pricing something else. Pricing gas per
	 *    kWh when the query was in m³ works only because the fuel pipeline has
	 *    already produced an energy row; a unit the default answer does not
	 *    list (MWh) is reached from a row of its own dimension by an exact
	 *    conversion, as a requested target is. Where no such row exists, that is
	 *    reported.
	 */
	function addCost(
		builder: ResultSetBuilder,
		price: Price,
		value: string,
		from: Unit,
		options: EngineOptions,
		fuel?: Fuel
	): void {
		const perUnit = units.get(price.per_unit_id);
		if (!perUnit) return;
		const label = `${price.currency}/${unitLabel(perUnit)}`;
		const gap = builder.missingEnergyBasis;
		if (perUnit.dimension === 'energy' && gap) {
			builder.add({
				...gap,
				category: 'cost',
				unit_id: CURRENCY_UNIT_ID,
				unit_label: price.currency
			});
			return;
		}
		const row =
			builder.resultFor(price.per_unit_id) ?? bridgeFromExistingRow(builder, perUnit, options);

		if (!row || row.raw === null) {
			if (
				from.dimension === 'power' &&
				!options.time &&
				(perUnit.dimension === 'energy' || isEmissionMass(perUnit.dimension))
			) {
				builder.add({
					value: null,
					raw: null,
					unit_id: CURRENCY_UNIT_ID,
					unit_label: price.currency,
					category: 'cost',
					exactness: 'context_required',
					missing: ['time'],
					explanation: `Supply a duration to calculate energy before applying the price per ${unitLabel(perUnit)}.`,
					assumptions: [],
					warnings: [],
					source_refs: []
				});
				return;
			}
			const emissionGap =
				(from.dimension === 'energy' || (from.dimension === 'power' && options.time)) &&
				missingEmissionContext(fuel, perUnit, options);
			if (emissionGap) {
				builder.add({
					...emissionGap,
					category: 'cost',
					unit_id: CURRENCY_UNIT_ID,
					unit_label: price.currency
				});
				return;
			}
			builder.add({
				value: null,
				raw: null,
				unit_id: CURRENCY_UNIT_ID,
				unit_label: price.currency,
				category: 'cost',
				exactness: 'context_required',
				explanation: `A price of ${price.amount} ${label} needs a figure in ${unitLabel(perUnit)}, and this query does not produce one${
					from.dimension === perUnit.dimension
						? '.'
						: ` — ${unitLabel(from)} is ${from.dimension}, ${unitLabel(perUnit)} is ${perUnit.dimension}. For a fuel, name it (e.g. "1 L diesel at ${price.amount} ${label}") so the energy can be derived.`
				}`,
				assumptions: [],
				warnings: [],
				source_refs: []
			});
			return;
		}

		// Multiply the rate into the numerator before dividing. E.g. a result
		// of 7/3600 h is recurring, but 7 × 18/3600 EUR is exactly 3.5 cents.
		const pricedBase = new ExtendedDecimal(value).times(from.to_base_factor).times(price.amount);
		const massHeatingValue =
			fuel && (perUnit.dimension === 'mass' || perUnit.dimension === 'volume')
				? pickHeatingValue(fuel, options.basis ?? 'lhv', 'per_mass')
				: undefined;
		const timeUnit = options.time && units.get(options.time.unit_id);
		const seconds =
			options.time && timeUnit?.dimension === 'time'
				? new ExtendedDecimal(toBaseValue(options.time.value, timeUnit))
				: undefined;
		const pricedJoules =
			from.dimension === 'energy'
				? pricedBase
				: from.dimension === 'power' && seconds
					? pricedBase.times(seconds)
					: undefined;
		let total: Decimal;
		if (canConvertWithinDimension(from, perUnit)) {
			total = pricedBase.div(perUnit.to_base_factor);
		} else if (pricedJoules && perUnit.dimension === 'energy') {
			total = pricedJoules.div(perUnit.to_base_factor);
		} else if (seconds && from.dimension === 'energy' && perUnit.dimension === 'power') {
			total = pricedBase.div(seconds.times(perUnit.to_base_factor));
		} else if (fuel && massHeatingValue && pricedJoules) {
			// Match buildFuelFromEnergy: when a density connects mass to volume,
			// carry both denominators into the same division for the tariff.
			const density = perUnit.dimension === 'volume' ? resolveDensity(fuel) : undefined;
			if (perUnit.dimension === 'mass' || density) {
				const joulesPerUnit = new ExtendedDecimal(massHeatingValue.jPerBase)
					.times(density?.kgPerM3 ?? 1)
					.times(perUnit.to_base_factor);
				total = pricedJoules.div(joulesPerUnit);
			} else {
				total = new ExtendedDecimal(row.raw).times(price.amount);
			}
		} else if (pricedJoules && fuel && isElectricity(fuel) && isEmissionMass(perUnit.dimension)) {
			// Apply the same grid factor to the rate-weighted numerator. A kWh
			// denominator otherwise rounds the amount before the tariff cancels it.
			const weighted = electricityEmissions(fuel, options, pricedJoules.toFixed()).find(
				(r) => units.get(r.unit_id)?.dimension === perUnit.dimension
			);
			if (!weighted?.raw) return;
			total = new ExtendedDecimal(weighted.raw).div(perUnit.to_base_factor);
		} else {
			total = new ExtendedDecimal(row.raw).times(price.amount);
		}
		// The BADGE is what a reader scans, and it must not claim a provenance
		// this number does not have. EXACTNESS_ORDER deliberately ranks a user
		// assumption ABOVE source_based (the reader's own figure is exact FOR
		// THEM), so combineExactness returns source_based here — technically the
		// documented floor, but it puts a provenance claim on a figure that rests
		// on a tariff nobody sourced. A number containing the reader's own input is
		// at best a user assumption, whatever the rest of the chain was; the
		// underlying quality is named in the explanation instead.
		// A recurring quantity printed as a finite decimal may fall on the
		// opposite side of a half-cent. Show the actual subtotal in that case.
		const roundedTotal = formatMoney(total);
		const printedProduct = new FormulaDecimal(row.raw).times(price.amount);
		const formula =
			formatMoney(printedProduct) === roundedTotal
				? `${row.raw} ${unitLabel(perUnit)} × ${price.amount} ${label} = ${roundedTotal} ${price.currency}`
				: `At ${price.amount} ${label} for ~${row.value?.replace(/^~/, '')} ${unitLabel(perUnit)}, the subtotal before rounding is ${total.toFixed()} ${price.currency} → ${roundedTotal} ${price.currency}`;
		const underlying = row.exactness;
		const exactness: Exactness = 'user_assumption';
		builder.add({
			// Money is read to the cent, so this is rounded for display rather than
			// shown to the engine's full internal precision.
			value: `~${roundedTotal}`,
			raw: total.toFixed(),
			unit_id: CURRENCY_UNIT_ID,
			unit_label: price.currency,
			category: 'cost',
			basis: row.basis,
			scope: row.scope,
			region: row.region,
			year: row.year,
			biogenic: row.biogenic,
			range: scaledRange(row, price.amount),
			exactness,
			formula,
			assumptions: [
				...row.assumptions,
				{
					kind: 'user_input',
					text: `price: your figure of ${price.amount} ${label} — this tool carries no tariffs`
				}
			],
			warnings: row.warnings,
			source_refs: row.source_refs,
			explanation: `${roundedTotal} ${price.currency} at your rate of ${price.amount} ${label}. The rate is yours, not a published figure, so this cost is only as good as it is; the quantity it multiplies is ${underlying.replace(/_/g, ' ')}.${row.category === 'emissions' && row.explanation ? ' ' + row.explanation : ''}`
		});
	}

	/** Efficiencies and prices are non-negative. Preserve the source interval and its precision. */
	function scaledRange(row: ConversionResult, multiplier: string) {
		if (!row.range) return undefined;
		const digits = sigFigsFor(row.exactness);
		return {
			low: roundToSigFigs(
				new Decimal(row.range.low).times(multiplier).toFixed(),
				digits,
				Decimal.ROUND_FLOOR
			),
			high: roundToSigFigs(
				new Decimal(row.range.high).times(multiplier).toFixed(),
				digits,
				Decimal.ROUND_CEIL
			)
		};
	}

	/** Two decimals, the way money is read. */
	function formatMoney(d: Decimal): string {
		return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
	}

	/** A grid factor needs a region and year. Combustion may need an energy basis. */
	function missingEmissionContext(
		fuel: Fuel | undefined,
		target: Unit,
		options: EngineOptions
	): ConversionResult | undefined {
		if (!fuel || !isEmissionMass(target.dimension)) return;
		if (isElectricity(fuel)) {
			let explanation = `Grid electricity has no single ${unitLabel(target)} figure — it depends on the country/region and the year. Pick one and this becomes answerable.`;
			const region = options.region?.trim();
			if (region && options.year !== undefined) {
				explanation = `No cited ${unitLabel(target)} factor for grid electricity in ${region} ${options.year}. Choose a region and year that publish this metric.`;
			}
			return {
				value: null,
				raw: null,
				unit_id: target.id,
				unit_label: unitLabel(target),
				category: 'emissions',
				exactness: 'context_required',
				explanation,
				missing: ['region', 'year'],
				assumptions: [],
				warnings: [],
				source_refs: []
			};
		}
		const basis = options.basis ?? 'lhv';
		const hasMetric = fuel.emission_factor_ids?.some((id) => {
			const factor = factorsById.get(id);
			return (
				factor && (factor.pollutant === 'CO2e') === (target.dimension === 'emission_mass_co2e')
			);
		});
		if (
			!hasMetric ||
			pickHeatingValue(fuel, basis, 'per_mass') ||
			pickHeatingValue(fuel, basis, 'per_volume')
		)
			return;
		return {
			...notAvailable('emissions', 'heating_value', fuel),
			basis,
			unit_id: target.id,
			unit_label: unitLabel(target),
			explanation: `The catalog needs a ${basisLabel(basis)} heating value for ${fuel.names[0]} to calculate emissions from this energy.`
		};
	}

	/**
	 * Make sure the requested target unit is present. Same-dimension targets are
	 * simply computed (they may sit outside the default display lists — nobody
	 * would find `1 kWh to cal` otherwise). Cross-dimension targets are produced
	 * by the fuel pipeline when it can; when it cannot, we say which piece of
	 * context is missing instead of quietly omitting the answer.
	 */
	function ensureTarget(
		builder: ResultSetBuilder,
		value: string,
		from: Unit,
		target: Unit,
		fuel: Fuel | undefined,
		options: EngineOptions
	): void {
		const gap = builder.missingEnergyBasis;
		if (target.dimension === 'energy' && gap) {
			// Keep the available alternate basis visible, but target the missing one.
			gap.unit_id = target.id;
			gap.unit_label = unitLabel(target);
			return;
		}
		if (builder.hasValueFor(target.id)) return;
		// The average-power row also handles a missing or zero duration.
		if (from.dimension === 'energy' && target.dimension === 'power') return;

		if (canConvertWithinDimension(from, target)) {
			builder.add(convertResult(value, from, target, primaryGroupFor(target.dimension), options));
			return;
		}

		const hasPowerEnergy = from.dimension === 'power' && builder.hasValueFor('kilowatt_hour');
		if (from.dimension === 'power') {
			const targetsEnergy = target.dimension === 'energy';
			const targetsFuelAmount =
				(!fuel || !isElectricity(fuel)) &&
				(target.dimension === 'mass' || target.dimension === 'volume');
			const targetsFuelEmissions = isEmissionMass(target.dimension);
			if (!hasPowerEnergy && (targetsEnergy || targetsFuelAmount || targetsFuelEmissions)) {
				const input = `${value} ${unitLabel(from)}${fuel ? ` ${fuel.names[0]}` : ''}`;
				builder.add({
					value: null,
					raw: null,
					unit_id: target.id,
					unit_label: unitLabel(target),
					category: primaryGroupFor(target.dimension),
					exactness: 'context_required',
					explanation: `Supply a duration to calculate energy first: energy = power × time. Try "${input} to ${unitLabel(target)} for 3 h".`,
					missing: ['time'],
					assumptions: [],
					warnings: [],
					source_refs: []
				});
				return;
			}
			if (targetsEnergy && options.time) {
				const row = powerTimesTime(value, from, options.time, options, target);
				if (row) {
					builder.add(row);
					return;
				}
			}
		}

		// The fuel pipeline emits a fixed handful of display units (kg, L, MJ,
		// kWh, GJ, BTU). A target of the same dimension as one of those rows is
		// therefore already answerable — convert the row we have rather than
		// claiming the catalog lacks data it demonstrably used.
		const bridged = bridgeFromExistingRow(builder, target, options);
		if (bridged) {
			builder.add(bridged);
			return;
		}

		const inputUnit = hasPowerEnergy ? (units.get('kilowatt_hour') ?? from) : from;
		const inputDimension = inputUnit.dimension;
		const materialInput = BRIDGEABLE_VIA_FUEL.has(inputDimension);
		const materialTarget = BRIDGEABLE_VIA_FUEL.has(target.dimension);
		if (!fuel && materialInput && (materialTarget || isEmissionMass(target.dimension))) {
			builder.add({
				value: null,
				raw: null,
				unit_id: target.id,
				unit_label: unitLabel(target),
				category: primaryGroupFor(target.dimension),
				exactness: 'context_required',
				explanation: `${unitLabel(inputUnit)} → ${unitLabel(target)} depends on the material. Choose the fuel or energy source to see its available factors.`,
				missing: ['fuel'],
				assumptions: [],
				warnings: [],
				source_refs: []
			});
			return;
		}
		const emissionGap =
			inputDimension === 'energy' && missingEmissionContext(fuel, target, options);
		if (emissionGap) {
			builder.add(emissionGap);
			return;
		}
		if (fuel && !isElectricity(fuel) && materialInput && materialTarget) {
			const materialKind =
				inputDimension === 'mass' || target.dimension === 'mass' ? 'per_mass' : 'per_volume';
			const otherKind = materialKind === 'per_mass' ? 'per_volume' : 'per_mass';
			const basis = options.basis ?? 'lhv';
			const needsDensity =
				(inputDimension !== 'energy' && target.dimension !== 'energy') ||
				(!resolveDensity(fuel) && Boolean(pickHeatingValue(fuel, basis, otherKind)));
			const missing = needsDensity ? 'density' : 'heating_value';
			builder.add({
				value: null,
				raw: null,
				unit_id: target.id,
				unit_label: unitLabel(target),
				category: primaryGroupFor(target.dimension),
				exactness: 'context_required',
				explanation: `Not available: ${fuel.names[0]} needs a ${needsDensity ? 'density' : `${basisLabel(basis)} heating value`} to reach ${unitLabel(target)}.`,
				missing: [missing],
				assumptions: [],
				warnings: [],
				source_refs: []
			});
			return;
		}

		builder.add({
			value: null,
			raw: null,
			unit_id: target.id,
			unit_label: unitLabel(target),
			category: primaryGroupFor(target.dimension),
			exactness: 'unsupported',
			// The CO2 ↔ CO2e crossing has a specific, carefully written reason
			// (GWP sets; there is no uplift factor) that used to live in a module
			// nothing imported.
			explanation: isCo2Co2eCrossing(from.dimension, target.dimension)
				? CO2_CO2E_EXPLANATION
				: `There is no conversion path from ${unitLabel(from)} to ${unitLabel(target)}. They measure different things, and this tool will not invent a bridge between them.`,
			assumptions: [],
			warnings: [],
			source_refs: []
		});
	}

	/**
	 * Convert an already-computed row of the target's own dimension into the
	 * requested unit, carrying its exactness, assumptions and sources. This is
	 * how a cross-dimension target reaches units the fuel pipeline does not
	 * display directly (`1 L diesel to t`, `1 kg diesel to gal`).
	 */
	function bridgeFromExistingRow(
		builder: ResultSetBuilder,
		target: Unit,
		options: EngineOptions
	): ConversionResult | undefined {
		const source = builder.findValueInDimension(target.dimension, (id) => units.get(id));
		if (!source) return undefined;
		const sourceUnit = units.get(source.unit_id);
		if (!sourceUnit || !canConvertWithinDimension(sourceUnit, target)) return undefined;
		const converted = convertWithinDimension(source.raw!, sourceUnit, target);
		const exactness = combineExactness(source.exactness, target.exactness);
		return {
			...source,
			value: formatValue(converted, exactness, { maxExactSigFigs: options.maxSigFigs }),
			exactness,
			source_refs: [...new Set([...source.source_refs, ...dedupeSourceRefs(target)])],
			warnings:
				target.id === 'boe' ? [...source.warnings, boeConventionWarning()] : source.warnings,
			raw: converted,
			unit_id: target.id,
			unit_label: unitLabel(target),
			category: primaryGroupFor(target.dimension),
			// The formula belongs to the row we derived from; repeating it here
			// would attribute the wrong calculation path to this value.
			formula: undefined,
			range:
				source.range && convertRange(source.range, sourceUnit, target, source.exactness, options)
		};
	}

	/** Flag the requested row, float it to the top of its group, and echo the
	 *  target on the set so the UI can lead with the answer that was asked for. */
	function highlightTarget(set: ConversionResultSet, target: Unit, basis: HeatingBasis): void {
		let resolved = false;
		for (const group of set.groups) {
			const idx = group.results.findIndex(
				(r) =>
					r.unit_id === target.id &&
					(target.dimension !== 'energy' || !r.basis || r.basis === basis)
			);
			if (idx === -1) continue;
			const row = group.results[idx];
			row.is_target = true;
			if (row.value !== null) resolved = true;
			group.results.splice(idx, 1);
			group.results.unshift(row);
			break;
		}
		set.target = {
			unit_id: target.id,
			unit_label: unitLabel(target),
			dimension: target.dimension,
			resolved
		};
	}

	function convertText(
		text: string,
		options: EngineOptions = {}
	): ConversionResultSet | { error: ParseError } {
		const parsed = parse(text);
		if (!parsed.ok) return { error: parsed.error };
		return convert(parsed.query, options);
	}

	/* -------------------------------------------------------------- *
	 * Dimension-internal builders
	 * -------------------------------------------------------------- */

	function buildEnergyGroups(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		options: EngineOptions
	): void {
		// The source unit itself IS the first energy row (input echo), then the
		// display targets.
		builder.add(convertResult(value, unit, unit, 'energy', options));
		for (const targetId of ENERGY_DISPLAY_UNITS) {
			const target = units.get(targetId);
			if (target && target.id !== unit.id) {
				builder.add(convertResult(value, unit, target, 'energy', options));
			}
		}

		for (const targetId of FUEL_EQUIVALENT_UNITS) {
			const target = units.get(targetId);
			if (target) {
				const r = convertResult(value, unit, target, 'fuel_equivalents', options);
				if (target.id === 'boe') r.warnings.push(boeConventionWarning());
				builder.add(r);
			}
		}
		for (const targetId of INDUSTRIAL_UNITS) {
			const target = units.get(targetId);
			if (target) builder.add(convertResult(value, unit, target, 'industrial_units', options));
		}
	}

	function buildPowerGroups(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		options: EngineOptions
	): ConversionResult | undefined {
		// Power → power display.
		for (const targetId of ['watt', 'kilowatt', 'megawatt', 'gigawatt']) {
			const target = units.get(targetId);
			if (target) builder.add(convertResult(value, unit, target, 'power', options));
		}

		// Power → Energy requires a time. NEVER auto kW→kWh (rulebook §D.1).
		// A supplied-but-unusable time (unknown unit, wrong dimension) falls back
		// to the same context prompt instead of silently dropping the group.
		const energyResult = options.time
			? powerTimesTime(value, unit, options.time, options)
			: undefined;
		if (energyResult) {
			builder.add(energyResult);
			return energyResult;
		}
		builder.add({
			value: null,
			raw: null,
			unit_id: 'kilowatt_hour',
			unit_label: 'kWh',
			category: 'energy',
			exactness: 'context_required',
			explanation:
				'Power is not energy. To get energy (kWh, MJ, …) supply a duration: energy = power × time. ' +
				'This tool never silently assumes an hour.' +
				(options.time ? ' (The supplied time could not be used — check its unit.)' : ''),
			missing: ['time'],
			assumptions: [],
			warnings: [],
			source_refs: []
		});
		return undefined;
	}

	/** Mean power is energy divided by the explicit elapsed time (§B.3). */
	function averagePower(
		value: string,
		energy: Unit,
		output: Unit,
		options: EngineOptions
	): ConversionResult {
		const time = options.time;
		const timeUnit = time && units.get(time.unit_id);
		const row: ConversionResult = {
			value: null,
			raw: null,
			unit_id: output.id,
			unit_label: unitLabel(output),
			category: 'power',
			exactness: 'context_required',
			assumptions: [],
			warnings: [],
			source_refs: []
		};
		if (!time || !timeUnit || timeUnit.dimension !== 'time') {
			return {
				...row,
				missing: ['time'],
				explanation:
					'Supply a duration to calculate average power. Average power equals energy divided by elapsed time.'
			};
		}
		const seconds = scaleAmount(toBaseValue(time.value, timeUnit));
		if (!seconds.isFinite() || !seconds.gt(0)) {
			return {
				...row,
				exactness: 'unsupported',
				explanation:
					'Average power needs a duration greater than zero. Edit the duration in the query.'
			};
		}
		const raw = scaleAmount(toBaseValue(value, energy), seconds.toFixed())
			.div(seconds.times(output.to_base_factor))
			.toFixed();
		const exactness = combineExactness(energy.exactness, timeUnit.exactness, output.exactness);
		const shown = formatValue(raw, exactness, { maxExactSigFigs: options.maxSigFigs });
		return {
			...row,
			raw,
			value: shown,
			exactness,
			formula: step(
				`${value} ${unitLabel(energy)}`,
				'÷',
				`${time.value} ${unitLabel(timeUnit)}`,
				`${shown} ${unitLabel(output)}`,
				'average power'
			),
			source_refs: dedupeSourceRefs(energy, timeUnit, output)
		};
	}

	/** Reuse the original joules for downstream factors, before expressing them in kWh. */
	function energyFromPowerJ(value: string, power: Unit, time?: Quantity): string | undefined {
		const timeUnit = time && units.get(time.unit_id);
		if (!time || timeUnit?.dimension !== 'time') return;
		return scaleAmount(toBaseValue(value, power), time.value)
			.times(toBaseValue(time.value, timeUnit))
			.toFixed();
	}

	function powerTimesTime(
		value: string,
		powerUnit: Unit,
		time: Quantity,
		options: EngineOptions,
		/** Energy unit to express the result in; defaults to kWh. */
		energyUnit?: Unit
	): ConversionResult | undefined {
		const timeUnit = units.get(time.unit_id);
		if (!timeUnit || timeUnit.dimension !== 'time') return undefined;
		const outUnit = energyUnit ?? units.get('kilowatt_hour')!;
		if (outUnit.dimension !== 'energy') return undefined;
		const joules = energyFromPowerJ(value, powerUnit, time);
		if (joules === undefined) return undefined;
		const energy = convertWithinDimension(joules, units.get('joule')!, outUnit);
		// Arithmetic is exact but bounded by the least-exact input (§A.3, §C.7).
		const exactness = combineExactness(powerUnit.exactness, timeUnit.exactness, outUnit.exactness);
		return {
			value: formatValue(energy, exactness, { maxExactSigFigs: options.maxSigFigs }),
			raw: energy,
			unit_id: outUnit.id,
			unit_label: unitLabel(outUnit),
			category: 'energy',
			exactness,
			formula: step(
				`${value} ${unitLabel(powerUnit)}`,
				'×',
				`${time.value} ${unitLabel(timeUnit)}`,
				`${formatValue(energy, exactness)} ${unitLabel(outUnit)}`,
				'E = P·t'
			),
			assumptions: [],
			warnings: [],
			source_refs: dedupeSourceRefs(powerUnit, timeUnit, outUnit)
		};
	}

	function buildMassGroups(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		options: EngineOptions
	): void {
		for (const targetId of ['milligram', 'gram', 'kilogram', 'tonne', 'pound']) {
			const target = units.get(targetId);
			if (target) builder.add(convertResult(value, unit, target, 'mass', options));
		}
	}

	function buildVolumeGroups(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		options: EngineOptions
	): void {
		for (const targetId of [
			'milliliter',
			'liter',
			'cubic_meter',
			'us_gallon',
			'imperial_gallon',
			'barrel'
		]) {
			const target = units.get(targetId);
			if (target) builder.add(convertResult(value, unit, target, 'volume', options));
		}
	}

	function buildTimeGroups(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		options: EngineOptions
	): void {
		for (const targetId of ['second', 'minute', 'hour', 'day', 'year']) {
			const target = units.get(targetId);
			if (target) builder.add(convertResult(value, unit, target, 'time', options));
		}
	}

	/* -------------------------------------------------------------- *
	 * Fuel pipeline
	 * -------------------------------------------------------------- */

	function buildFuelFromVolume(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		fuel: Fuel,
		basis: HeatingBasis,
		options: EngineOptions
	): void {
		applyFuelWarnings(builder, fuel);
		const volumeM3 = toBaseValue(value, unit);

		// Volume → Mass via density.
		const dens = resolveDensity(fuel);
		let massKg: string | undefined;
		if (dens) {
			massKg = volumeToMassKg(volumeM3, dens.kgPerM3);
			builder.add(
				massResult(massKg, fuel, dens.assumption, dens.source_refs, [
					step(
						`${formatValue(volumeM3, 'exact')} m³ ${fuel.names[0]}`,
						'×',
						`${dens.kgPerM3} kg/m³`,
						`${formatValue(kgToKgDisplay(massKg), 'source_based')} kg`,
						'density'
					)
				])
			);
		} else {
			builder.add(notAvailable('mass', 'density', fuel));
		}

		// Volume → Energy: prefer a per-volume HV; else via mass + per-mass HV.
		addEnergyFromFuel(builder, fuel, basis, options, {
			volumeM3,
			massKg,
			label: `${value} ${unitLabel(unit)} ${fuel.names[0]}`
		});

		addEmissions(builder, fuel, options, { volumeM3, massKg });
	}

	function buildFuelFromMass(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		fuel: Fuel,
		basis: HeatingBasis,
		options: EngineOptions
	): void {
		applyFuelWarnings(builder, fuel);
		const massKg = toBaseValue(value, unit);

		// Mass → Volume via density (where meaningful).
		const dens = resolveDensity(fuel);
		let volumeM3: string | undefined;
		if (dens) {
			volumeM3 = massToVolumeM3(massKg, dens.kgPerM3);
			const liters = new Decimal(volumeM3).times(1000).toFixed();
			builder.add(
				volumeResult(volumeM3, fuel, dens.assumption, dens.source_refs, [
					step(
						`${formatValue(massKg, 'exact')} kg ${fuel.names[0]}`,
						'÷',
						`${dens.kgPerM3} kg/m³`,
						`${formatValue(volumeM3, 'source_based')} m³ = ${formatValue(liters, 'source_based')} L`,
						'density'
					)
				])
			);
		}

		// A mass input is priced with the per-mass heating value (§C.9).
		addEnergyFromFuel(
			builder,
			fuel,
			basis,
			options,
			{
				volumeM3,
				massKg,
				label: `${value} ${unitLabel(unit)} ${fuel.names[0]}`
			},
			'per_mass'
		);

		addEmissions(builder, fuel, options, { volumeM3, massKg }, 'per_mass');
	}

	function buildFuelFromEnergy(
		builder: ResultSetBuilder,
		value: string,
		unit: Unit,
		fuel: Fuel,
		basis: HeatingBasis,
		options: EngineOptions,
		suppliedJoules?: string
	): void {
		applyFuelWarnings(builder, fuel);
		const energyJ = suppliedJoules ?? toBaseValue(value, unit);
		const inputEnergy = builder.resultFor(unit.id);
		const energySourceRefs = inputEnergy?.source_refs ?? unit.source_refs ?? [];
		const energyExactness = inputEnergy?.exactness ?? unit.exactness;

		if (isElectricity(fuel)) {
			addEmissions(builder, fuel, options, { energyJ, energySourceRefs });
			return;
		}

		// Use the mass heating value where available, as in the fuel comparison
		// chart. A density lets the same fuel amount reach factors per litre or m³.
		const hvMass = pickHeatingValue(fuel, basis, 'per_mass');
		const hvVolume = pickHeatingValue(fuel, basis, 'per_volume');
		const dens = resolveDensity(fuel);
		let massKg: string | undefined;
		let volumeM3: string | undefined;
		if (hvMass) {
			massKg = energyToAmountBase(energyJ, hvMass.jPerBase);
			const massExactness = combineExactness(energyExactness, heatingValueExactness(hvMass));
			const mass = massResult(
				massKg,
				fuel,
				hvBasisAssumption(fuel, hvMass),
				[...new Set([...energySourceRefs, ...hvMass.source_refs])],
				[
					inverseHeatingValueFormula(
						value,
						unit,
						hvMass,
						`${formatValue(massKg, massExactness)} kg`
					)
				],
				massExactness
			);
			let massBounds: ConversionResult['range'];
			if (hvMass.jPerBaseRange) {
				// Reciprocals reverse the interval for positive amounts.
				const { low, high } = hvMass.jPerBaseRange;
				const negative = isNegativeValue(energyJ);
				const digits = sigFigsFor(massExactness);
				massBounds = {
					low: energyToAmountBase(energyJ, negative ? low : high),
					high: energyToAmountBase(energyJ, negative ? high : low)
				};
				mass.range = {
					low: roundToSigFigs(massBounds.low, digits, Decimal.ROUND_FLOOR),
					high: roundToSigFigs(massBounds.high, digits, Decimal.ROUND_CEIL)
				};
			}
			builder.add({ ...mass, basis });
			if (dens) {
				volumeM3 = massToVolumeM3(massKg, dens.kgPerM3);
				const liters = new Decimal(volumeM3).times(1000).toFixed();
				const volume = volumeResult(
					volumeM3,
					fuel,
					dens.assumption,
					dens.source_refs,
					[
						step(
							`${formatValue(massKg, massExactness)} kg`,
							'÷',
							`${dens.kgPerM3} kg/m³`,
							`${formatValue(volumeM3, massExactness)} m³ = ${formatValue(liters, massExactness)} L`,
							'density'
						)
					],
					massExactness
				);
				if (massBounds) {
					const digits = sigFigsFor(massExactness);
					const toLiters = (kg: string) => new Decimal(kg).times(1000).div(dens.kgPerM3).toFixed();
					volume.range = {
						low: roundToSigFigs(toLiters(massBounds.low), digits, Decimal.ROUND_FLOOR),
						high: roundToSigFigs(toLiters(massBounds.high), digits, Decimal.ROUND_CEIL)
					};
				}
				builder.add({
					...volume,
					basis,
					assumptions: [...mass.assumptions, ...volume.assumptions],
					source_refs: [...new Set([...mass.source_refs, ...volume.source_refs])]
				});
			}
		}
		if (volumeM3 === undefined && hvVolume) {
			volumeM3 = energyToAmountBase(energyJ, hvVolume.jPerBase);
			const exactness = combineExactness(energyExactness, heatingValueExactness(hvVolume));
			const denominator = hvVolume.displayUnit.split('/')[1];
			const liters = new Decimal(volumeM3).times(1000).toFixed();
			const output =
				denominator === 'L'
					? `${formatValue(liters, exactness)} L`
					: `${formatValue(volumeM3, exactness)} m³ = ${formatValue(liters, exactness)} L`;
			const volume = volumeResult(
				volumeM3,
				fuel,
				hvBasisAssumption(fuel, hvVolume),
				[...new Set([...energySourceRefs, ...hvVolume.source_refs])],
				[inverseHeatingValueFormula(value, unit, hvVolume, output)],
				exactness
			);
			builder.add({ ...volume, basis });
			if (massKg === undefined && dens) {
				massKg = volumeToMassKg(volumeM3, dens.kgPerM3);
				const mass = massResult(
					massKg,
					fuel,
					dens.assumption,
					dens.source_refs,
					[
						step(
							`${formatValue(volumeM3, exactness)} m³`,
							'×',
							`${dens.kgPerM3} kg/m³`,
							`${formatValue(massKg, exactness)} kg`,
							'density'
						)
					],
					exactness
				);
				builder.add({
					...mass,
					basis,
					assumptions: [...volume.assumptions, ...mass.assumptions],
					source_refs: [...new Set([...volume.source_refs, ...mass.source_refs])]
				});
			}
		}
		if (massKg !== undefined || volumeM3 !== undefined) {
			addEmissions(
				builder,
				fuel,
				options,
				{ massKg, volumeM3, energyJ, energyBasis: basis, inputEnergy },
				hvMass ? 'per_mass' : 'per_volume'
			);
		} else {
			builder.add(notAvailable('mass', 'heating_value', fuel));
		}
	}

	/** Divide energy in the numerator unit of the published heating value. */
	function inverseHeatingValueFormula(
		value: string,
		unit: Unit,
		hv: HeatingValueResolved,
		output: string
	): string {
		const numerator = units.resolve(hv.displayUnit.split('/')[0]);
		if (numerator.kind !== 'match') return '';
		const converted = convertWithinDimension(value, unit, numerator.unit);
		return step(
			`${formatValue(converted, unit.exactness)} ${unitLabel(numerator.unit)}`,
			'÷',
			`${hv.displayValue} ${hv.displayUnit}`,
			output,
			`${basisLabel(hv.basis)} heating value`
		);
	}

	/**
	 * Add the Energy group + energy-density group for a fuel amount, using the
	 * requested basis and showing the other basis alongside where data exists
	 * (rulebook §C.1). `volumeM3` and/or `massKg` are the SI-base amounts.
	 */
	function addEnergyFromFuel(
		builder: ResultSetBuilder,
		fuel: Fuel,
		basis: HeatingBasis,
		options: EngineOptions,
		amount: { volumeM3?: string; massKg?: string; label: string },
		prefer: 'per_mass' | 'per_volume' = 'per_volume'
	): void {
		const all = allHeatingValues(fuel);
		if (all.length === 0) {
			// Grid electricity has no heating value because it is not a combustible
			// material — a category difference, not a gap in the catalog. Saying
			// "not available" would contradict the fuel page, which tells the
			// reader mass/volume simply do not apply here.
			if (isElectricity(fuel)) {
				builder.add({
					value: null,
					raw: null,
					unit_id: '',
					unit_label: '',
					category: 'energy',
					exactness: 'unsupported',
					explanation: `${fuel.names[0]} is not a combustible material: it has no heating value or density, so mass and volume conversions do not apply. A kWh of electricity is already energy.`,
					assumptions: [],
					warnings: [],
					source_refs: []
				});
				return;
			}
			builder.add(notAvailable('energy', 'heating_value', fuel));
			return;
		}

		// Compute energy on the requested basis first, then any other basis present.
		const orderedBases: HeatingBasis[] = basis === 'lhv' ? ['lhv', 'hhv'] : ['hhv', 'lhv'];
		let anyEnergy = false;
		const basesProduced = new Set<HeatingBasis>();
		// "Secondary" only means something when a PRIMARY exists. If the requested
		// basis has no value for this fuel, the other basis is not an alternative
		// shown alongside a default — it is the only figure there is, and calling
		// it secondary implied a primary the reader could never find.
		const requestedBasisExists = Boolean(energyForBasis(fuel, basis, amount, prefer));
		for (const b of orderedBases) {
			const energyJ = energyForBasis(fuel, b, amount, prefer);
			if (!energyJ) continue;
			anyEnergy = true;
			const stepLabel = amountInHvDenominator(energyJ, amount, prefer);
			addEnergyResults(
				builder,
				energyJ,
				b,
				stepLabel,
				options,
				requestedBasisExists ? b === basis : true,
				energyJ.via !== prefer ? resolveDensity(fuel)?.assumption : undefined
			);
			basesProduced.add(b);
		}
		if (!anyEnergy) {
			// Name the piece that is ACTUALLY missing. `1 barrel crude oil` said
			// "crude oil has no heating value" — it has one, stated per kilogram;
			// what it has no density for is getting from barrels to kilograms.
			// Pointing at the wrong gap sends the reader looking for the wrong fix.
			const hasAnyHeatingValue = allHeatingValues(fuel).length > 0;
			const blockedByDensity =
				hasAnyHeatingValue && amount.massKg === undefined && amount.volumeM3 !== undefined;
			builder.add(notAvailable('energy', blockedByDensity ? 'density' : 'heating_value', fuel));
		}

		// Rulebook §C.1 rule 4: when only ONE basis exists in data, show it AND
		// state that the other is not available. Without this, asking for HHV on
		// an LHV-only fuel (crude oil, lignite, anthracite) returned the LHV
		// figure carrying a "shown alongside the default" warning — which implies
		// a primary HHV figure that does not exist, and made the basis toggle look
		// broken rather than honest.
		if (anyEnergy && !basesProduced.has(basis)) {
			builder.add(missingBasis(fuel, basis));
		}

		// Energy density group (per kg and/or per L) from the requested basis HV.
		addEnergyDensity(builder, fuel, basis);
	}

	/**
	 * The right-hand side of the calculation path: the product in the heating
	 * value's OWN unit, then the row's unit if they differ.
	 *
	 * Fixing the left operand alone was not enough. The formula is emitted on the
	 * megajoule row, but 12 of 29 fuels publish their calorific value in kWh —
	 * so `159 L (1 bbl diesel) × 9.905 kWh/L = 5,669 MJ` still did not compute:
	 * 159 × 9.905 is 1,575, and the missing step is the kWh→MJ conversion, a
	 * factor of exactly 3.6. Showing the intermediate keeps the source's own
	 * published figure on screen — converting the factor to MJ/L instead would
	 * have printed a number that appears in no source.
	 */
	function productThenTarget(
		hv: HeatingValueResolved,
		joules: string,
		converted: string,
		target: Unit,
		exactness: Exactness,
		options: EngineOptions
	): string {
		const final = `${formatValue(converted, exactness, { maxExactSigFigs: options.maxSigFigs })} ${unitLabel(target)}`;
		const numerator = hv.displayUnit.split('/')[0]?.trim();
		const hvUnit = numerator ? units.resolve(numerator) : undefined;
		if (!hvUnit || hvUnit.kind !== 'match' || hvUnit.unit.id === target.id) return final;

		const intermediate = convertWithinDimension(joules, units.get('joule')!, hvUnit.unit);
		return `${formatValue(intermediate, exactness, { maxExactSigFigs: options.maxSigFigs })} ${unitLabel(hvUnit.unit)} = ${final}`;
	}

	/**
	 * The amount, expressed in the unit the heating value is stated PER, so the
	 * calculation path multiplies out.
	 *
	 * The formula line used to print the amount exactly as the reader typed it,
	 * against a factor in whatever unit the source published. That produced
	 * products that do not compute — `1 t coking coal × 30.24 MJ/kg = 30,240 MJ`
	 * (1 × 30.24 is 30.24), `1 bbl diesel × 9.905 kWh/L = 5,669 MJ`, `1 L gas oil
	 * × 42.569 MJ/kg`. The values were right; every one of those lines was an
	 * arithmetic claim that a reader checking our work would find false, on the
	 * one surface whose entire job is to be checkable.
	 *
	 * When the conversion is not the identity, the converted amount is shown with
	 * the step that produced it named — a unit conversion, a density, or both.
	 */
	function amountInHvDenominator(
		energy: EnergyForBasis,
		amount: { volumeM3?: string; massKg?: string; label: string },
		prefer: 'per_mass' | 'per_volume'
	): string {
		const denominator = energy.hv.displayUnit.split('/')[1]?.trim();
		if (!denominator) return amount.label;

		// The density step is separate from the unit step and is named when it ran:
		// a volume input priced by a per-mass heating value went through it.
		const viaDensity = energy.via === 'per_mass' && prefer === 'per_volume';
		let converted: string | undefined;
		if (denominator === 'kg' && amount.massKg !== undefined) {
			converted = formatValue(kgToKgDisplay(amount.massKg), 'source_based');
		} else if (denominator === 'L' && amount.volumeM3 !== undefined) {
			converted = formatValue(new Decimal(amount.volumeM3).times(1000).toFixed(), 'source_based');
		} else if ((denominator === 'm³' || denominator === 'm3') && amount.volumeM3 !== undefined) {
			converted = formatValue(amount.volumeM3, 'source_based');
		}
		if (converted === undefined) return amount.label;

		const shown = `${converted} ${denominator}`;
		// Identity: the reader typed exactly this, so naming a step would be noise.
		if (!viaDensity && amount.label.startsWith(`${converted} ${denominator}`)) return amount.label;
		if (amount.label === shown) return amount.label;
		return `${shown} (${amount.label}${viaDensity ? ' × density' : ''})`;
	}

	/**
	 * Energy of a fuel amount on one basis.
	 *
	 * `prefer` follows what the user actually typed: a mass input is priced with
	 * the per-MASS heating value, a volume input with the per-VOLUME one. Taking
	 * whichever happened to exist produced a calculation path reading
	 * "1 kg diesel × 9.905 kWh/L", which is dimensionally meaningless and hides
	 * the density step it silently went through. The other kind is still used as
	 * a fallback when the preferred one is not in the catalog.
	 */
	function energyForBasis(
		fuel: Fuel,
		basis: HeatingBasis,
		amount: { volumeM3?: string; massKg?: string },
		prefer: 'per_mass' | 'per_volume' = 'per_volume'
	): EnergyForBasis | undefined {
		const byVolume = () => {
			if (amount.volumeM3 === undefined) return undefined;
			const hv = pickHeatingValue(fuel, basis, 'per_volume');
			if (!hv) return undefined;
			return {
				joules: amountToEnergyJ(amount.volumeM3, hv.jPerBase),
				joulesRange: energyRangeJ(amount.volumeM3, hv),
				hv,
				via: 'per_volume' as const
			};
		};
		const byMass = () => {
			if (amount.massKg === undefined) return undefined;
			const hv = pickHeatingValue(fuel, basis, 'per_mass');
			if (!hv) return undefined;
			return {
				joules: amountToEnergyJ(amount.massKg, hv.jPerBase),
				joulesRange: energyRangeJ(amount.massKg, hv),
				hv,
				via: 'per_mass' as const
			};
		};
		return prefer === 'per_mass' ? (byMass() ?? byVolume()) : (byVolume() ?? byMass());
	}

	/** Energy range (J) for an amount whose heating value has a genuine spread. */
	function energyRangeJ(
		amountBase: string,
		hv: HeatingValueResolved
	): { low: string; high: string } | undefined {
		if (!hv.jPerBaseRange) return undefined;
		const { low, high } = hv.jPerBaseRange;
		const [lower, upper] = isNegativeValue(amountBase) ? [high, low] : [low, high];
		return { low: amountToEnergyJ(amountBase, lower), high: amountToEnergyJ(amountBase, upper) };
	}

	function convertRange(
		range: { low: string; high: string },
		from: Unit,
		to: Unit,
		exactness: Exactness,
		options: EngineOptions
	) {
		const sigFigs = sigFigsFor(exactness, options.maxSigFigs);
		return {
			low: roundToSigFigs(
				convertWithinDimension(range.low, from, to),
				sigFigs,
				Decimal.ROUND_FLOOR
			),
			high: roundToSigFigs(
				convertWithinDimension(range.high, from, to),
				sigFigs,
				Decimal.ROUND_CEIL
			)
		};
	}

	function addEnergyResults(
		builder: ResultSetBuilder,
		energy: EnergyForBasis,
		basis: HeatingBasis,
		label: string,
		options: EngineOptions,
		isPrimary: boolean,
		density?: Assumption
	): void {
		const { joules, joulesRange, hv } = energy;
		// Exactness floor: a tabulated single-source value is source_based; a value
		// whose OWN source records a wide genuine spread (>25% high/low, e.g.
		// rank-variable coal) is a representative pick within that spread —
		// `estimated` per rulebook §A / types.ts (three sig figs + `~`).
		const exactness = heatingValueExactness(hv);
		for (const targetId of ['megajoule', 'kilowatt_hour', 'gigajoule', 'btu']) {
			const target = units.get(targetId)!;
			const converted = convertWithinDimension(joules, units.get('joule')!, target);
			// The displayed range must be CONVERTED into this row's target unit —
			// never the raw per-kg/per-m³ source numbers reused across rows.
			// Rounded to the row's own cap: these bounds ship to API and CSV
			// consumers, where 40 significant digits on a bound whose value shows
			// three is a false claim about precision.
			const range =
				joulesRange && convertRange(joulesRange, units.get('joule')!, target, exactness, options);
			const a: Assumption = hvBasisAssumption(undefined, hv, basis);
			builder.add({
				value: formatValue(converted, exactness, { maxExactSigFigs: options.maxSigFigs }),
				raw: converted,
				unit_id: target.id,
				unit_label: unitLabel(target),
				category: 'energy',
				exactness,
				formula:
					targetId === 'megajoule'
						? step(
								label,
								'×',
								`${hv.displayValue} ${hv.displayUnit}`,
								productThenTarget(hv, energy.joules, converted, target, exactness, options),
								`${basisLabel(basis)}${isPrimary ? '' : ' — secondary'}`
							)
						: undefined,
				basis,
				assumptions: density ? [density, a] : [a],
				warnings: isPrimary
					? []
					: [
							{
								kind: 'basis_secondary',
								severity: 'info',
								text: `${basisLabel(basis)} figure shown alongside the default.`
							}
						],
				source_refs: [
					...new Set([
						...hv.source_refs,
						...(density?.source_refs ?? []),
						...dedupeSourceRefs(target)
					])
				],
				range
			});
		}
	}

	function addEnergyDensity(builder: ResultSetBuilder, fuel: Fuel, basis: HeatingBasis): void {
		for (const kind of ['per_mass', 'per_volume'] as const) {
			const hv = pickHeatingValue(fuel, basis, kind);
			if (!hv) continue;
			const exactness = heatingValueExactness(hv);
			const match = units.resolve(hv.displayUnit);
			builder.add({
				value: formatValue(hv.displayValue, exactness),
				raw: hv.displayValue,
				unit_id: match.kind === 'match' ? match.unit.id : '',
				unit_label: hv.displayUnit,
				category: 'energy_density',
				exactness,
				range: hv.range,
				basis,
				explanation: `${basisLabel(basis)} energy density of ${fuel.names[0]}.`,
				assumptions: [],
				warnings: [],
				source_refs: hv.source_refs
			});
		}
	}

	/* -------------------------------------------------------------- *
	 * Emissions pipeline
	 * -------------------------------------------------------------- */

	function addEmissions(
		builder: ResultSetBuilder,
		fuel: Fuel,
		options: EngineOptions,
		amount: {
			volumeM3?: string;
			massKg?: string;
			energyJ?: string;
			energyBasis?: HeatingBasis;
			inputEnergy?: ConversionResult;
			energySourceRefs?: string[];
		},
		prefer: 'per_mass' | 'per_volume' = 'per_volume'
	): void {
		// Electricity → CO2/CO2e is region_year_specific; default is context_required (§C.6).
		if (isElectricity(fuel)) {
			// Mass/volume inputs already explain why no electrical energy is available.
			if (amount.energyJ === undefined) return;
			for (const row of electricityEmissions(
				fuel,
				options,
				amount.energyJ,
				amount.energySourceRefs
			))
				builder.add(row);
			return;
		}

		// Hydrogen: direct combustion CO2 = 0 (physical fact), combustion-only label (§C.5).
		if (isHydrogen(fuel)) {
			builder.add({
				value: '0',
				raw: '0',
				unit_id: 'kilogram_co2',
				unit_label: 'kg CO2',
				category: 'emissions',
				exactness: 'exact',
				explanation: 'Direct combustion of H₂ produces no CO2 (no carbon in the molecule).',
				formula: 'H₂ + ½O₂ → H₂O  (no carbon → CO2 = 0)',
				assumptions: [],
				warnings: [hydrogenCombustionWarning()],
				source_refs: []
			});
			// Upstream is context_required (pathway + region/year); shown only if data exists.
			addFactorEmissions(builder, fuel, amount, prefer);
			return;
		}

		const any = addFactorEmissions(builder, fuel, amount, prefer);
		if (!any) {
			// Name the piece that is ACTUALLY missing, the same way the energy path
			// does. Crude oil HAS a cited factor (IPCC, per GJ); what it has no
			// density for is getting from a barrel to the mass that factor needs.
			// Saying "no emission factor" sent the reader looking for the wrong
			// gap — and, for a catalog whose credibility rests on provenance,
			// wrongly implied nobody had sourced one.
			const hasFactor = (fuel.emission_factor_ids ?? []).some((id) => factorsById.has(id));
			const blockedByDensity =
				hasFactor && amount.massKg === undefined && amount.volumeM3 !== undefined;
			builder.add(
				notAvailable('emissions', blockedByDensity ? 'density' : 'emission_factor', fuel)
			);
		}
	}

	/** Apply every cited emission factor of a fuel. Returns true if any produced a value. */
	/**
	 * The amount an emission factor is multiplied by, in the factor's own unit.
	 *
	 * `amountBase` is SI base — kg, m³ or joules — while factors are published
	 * per litre, per kilogram or per GJ. Printing the base figure against a
	 * per-litre factor would be the same dimensional nonsense the energy path
	 * used to have, so it is converted into the factor's denominator first.
	 */
	function factorAmountLabel(
		factor: EmissionFactor,
		amountBase: string,
		kind: 'volume' | 'mass' | 'energy'
	): string {
		const denominator = factorUnitLabel(factor.unit).split('/')[1]?.trim();
		const baseUnitId = kind === 'volume' ? 'cubic_meter' : kind === 'mass' ? 'kilogram' : 'joule';
		const base = units.get(baseUnitId);
		const target = denominator ? units.resolve(denominator) : undefined;
		if (!base || !target || target.kind !== 'match') {
			return `${formatValue(amountBase, 'source_based')} ${denominator ?? ''}`.trim();
		}
		const inFactorUnit = convertWithinDimension(amountBase, base, target.unit);
		return `${formatValue(inFactorUnit, 'source_based')} ${unitLabel(target.unit)}`;
	}

	function addFactorEmissions(
		builder: ResultSetBuilder,
		fuel: Fuel,
		amount: {
			volumeM3?: string;
			massKg?: string;
			energyJ?: string;
			energyBasis?: HeatingBasis;
			inputEnergy?: ConversionResult;
		},
		prefer: 'per_mass' | 'per_volume' = 'per_volume'
	): boolean {
		let produced = false;
		for (const fid of fuel.emission_factor_ids ?? []) {
			const factor = factorsById.get(fid);
			if (!factor) continue;
			const kind = factorInputKind(factor);
			if (!kind) continue;

			let amountBase: string | undefined;
			// A per-energy factor is applied to energy the fuel pipeline derived, so
			// this row can be no more exact than that energy was (§A: the floor is
			// set by the weakest link). Lignite's CO2 was printed as `source_based`
			// with 4 significant figures although it came from an `estimated`
			// energy spanning 5.5–21.6 MJ/kg.
			let pathExactness: Exactness = 'exact';
			let factorBasis: HeatingBasis | undefined;
			let amountRow: ConversionResult | undefined;
			let energyBounds: EnergyForBasis['joulesRange'];
			const assumptions: Assumption[] = [];
			if (kind === 'volume') {
				amountBase = amount.volumeM3;
				amountRow = builder.resultFor('liter');
			} else if (kind === 'mass') {
				amountBase = amount.massKg;
				amountRow = builder.resultFor('kilogram');
			} else if (amount.energyJ !== undefined && amount.energyBasis === (factor.basis ?? 'lhv')) {
				// A fixed energy input on the factor's own basis needs no round trip
				// through a heating value. Its uncertainty cancels, too.
				amountBase = amount.energyJ;
				amountRow = amount.inputEnergy;
				factorBasis = amount.energyBasis;
			} else {
				const energy = energyForFactor(fuel, factor, amount, prefer);
				if (energy) {
					amountBase = energy.joules;
					pathExactness = heatingValueExactness(energy.hv);
					factorBasis = energy.hv.basis;
					amountRow = builder.resultFor(energy.via === 'per_mass' ? 'kilogram' : 'liter');
					// Deriving mass and then energy on the same basis must not
					// introduce a spread into a fixed energy input.
					if (!amountRow?.basis) energyBounds = energy.joulesRange;
					assumptions.push(hvBasisAssumption(fuel, energy.hv));
				}
			}
			if (amountBase === undefined) continue;

			const applied = applyFactor(factor, amountBase);
			if (!applied) continue;
			produced = true;

			const isCo2e = factor.pollutant === 'CO2e';
			const biogenic = factor.biogenic === true || factor.pollutant === 'biogenic_CO2';
			// "global" is a coverage statement, not a geographic specificity —
			// a worldwide IPCC default is source_based, not region_year_specific.
			const factorExactness =
				factor.region && factor.region !== 'global' ? 'region_year_specific' : 'source_based';
			const exactness = combineExactness(
				factorExactness,
				pathExactness,
				amountRow?.exactness ?? 'exact'
			);
			for (const assumption of amountRow?.assumptions ?? []) {
				if (!assumptions.some((a) => a.kind === assumption.kind && a.text === assumption.text)) {
					assumptions.push(assumption);
				}
			}
			const unitId = isCo2e ? 'kilogram_co2e' : 'kilogram_co2';
			const massDisplay = kgToKgDisplay(applied.massKg);
			let range: ConversionResult['range'];
			if (energyBounds) {
				const low = applyFactor(factor, energyBounds.low);
				const high = applyFactor(factor, energyBounds.high);
				if (low && high) {
					const digits = sigFigsFor(exactness);
					range = {
						low: roundToSigFigs(low.massKg, digits, Decimal.ROUND_FLOOR),
						high: roundToSigFigs(high.massKg, digits, Decimal.ROUND_CEIL)
					};
				}
			}

			const warnings: Warning[] = [representativeValueWarning()];
			if (biogenic) warnings.push(biogenicCo2Warning());
			if (factor.uncertainty) {
				warnings.push({ kind: 'factor_uncertainty', severity: 'info', text: factor.uncertainty });
			}

			builder.add({
				value: formatValue(massDisplay, exactness),
				raw: applied.massKg,
				unit_id: unitId,
				unit_label: applied.displayUnit,
				category: 'emissions',
				exactness,
				range,
				basis: amountRow?.basis ?? factorBasis,
				biogenic: biogenic || undefined,
				scope: factor.scope,
				region: factor.region,
				year: factor.year,
				explanation:
					emissionExplanation(factor, amountRow?.basis, factorBasis) +
					(range ? ' · Range varies the heating value at a fixed emission factor.' : ''),
				formula: step(
					// The amount in the factor's OWN unit, so the line multiplies out.
					// It used to read "coking coal amount × 3.16465002 kg_co2e_per_kg"
					// — a placeholder times a raw unit id, which is not an audit trail
					// at all: there is nothing in it a reader could check.
					factorAmountLabel(factor, amountBase, kind),
					'×',
					`${factor.value} ${factorUnitLabel(factor.unit)} [${POLLUTANT_LABEL[factor.pollutant]}, ${SCOPE_LABEL[factor.scope]}${factorBasis ? `, ${basisLabel(factorBasis)}` : ''}${factor.region ? `, ${factor.region} ${factor.year ?? ''}` : ''}]`,
					`${formatValue(massDisplay, exactness)} ${applied.displayUnit}`
				),
				assumptions,
				warnings,
				source_refs: [
					...new Set([
						factor.source_id,
						...(amountRow?.source_refs ?? []),
						...assumptions.flatMap((assumption) => assumption.source_refs ?? [])
					])
				]
			});
		}
		return produced;
	}

	/** The exactness a heating value imposes on anything derived from it: a
	 *  recorded spread wider than 25% makes it a representative pick, not a
	 *  tabulated value (mirrors the rule applied to the energy rows themselves). */
	function heatingValueExactness(hv: HeatingValueResolved): Exactness {
		if (!hv.jPerBaseRange) return 'source_based';
		return new Decimal(hv.jPerBaseRange.high).div(new Decimal(hv.jPerBaseRange.low)).gt('1.25')
			? 'estimated'
			: 'source_based';
	}

	function energyForFactor(
		fuel: Fuel,
		factor: { basis?: HeatingBasis },
		amount: { volumeM3?: string; massKg?: string },
		prefer: 'per_mass' | 'per_volume'
	): EnergyForBasis | undefined {
		return energyForBasis(fuel, factor.basis ?? 'lhv', amount, prefer);
	}

	/**
	 * Grid-electricity emissions (§C.6). With a matching region+year factor the
	 * input energy is multiplied through `applyFactor` and the result is
	 * `region_year_specific`, labeled with the factor's own metric (CO2 vs CO2e
	 * stay separate — §D.6). Without region+year (or with a combination the
	 * catalog has no factor for) the result stays `context_required` with the
	 * illustrative examples; no default grid is ever assumed.
	 */
	function electricityEmissions(
		fuel: Fuel,
		options: EngineOptions,
		energyJ?: string,
		energySourceRefs: string[] = []
	): ConversionResult[] {
		const haveContext = Boolean(options.region && options.year !== undefined);
		// Region match is case/whitespace-forgiving ("uk" finds "UK") — a near-miss
		// silently falling through to context_required would read as missing data.
		const wantRegion = options.region?.trim().toLowerCase();
		if (haveContext && energyJ !== undefined) {
			// EVERY matching factor, not the first. A region may publish both CO2
			// and CO2e for the same year — eGRID does for the US — and showing one
			// of them silently drops a figure the source went to the trouble of
			// separating. CO2 and CO2e are never derived from each other, so where
			// both are published both belong on screen (§D.6).
			const matches = (fuel.emission_factor_ids ?? [])
				.map((id) => factorsById.get(id))
				.filter(
					(f) =>
						f &&
						f.region?.toLowerCase() === wantRegion &&
						f.year === options.year &&
						factorInputKind(f) === 'energy'
				);
			const rows: ConversionResult[] = [];
			for (const factor of matches) {
				if (!factor) continue;
				const applied = applyFactor(factor, energyJ);
				if (!applied) continue;
				const isCo2e = factor.pollutant === 'CO2e';
				const massDisplay = kgToKgDisplay(applied.massKg);
				const warnings: Warning[] = [];
				if (factor.uncertainty) {
					warnings.push({ kind: 'factor_uncertainty', severity: 'info', text: factor.uncertainty });
				}
				rows.push({
					value: formatValue(massDisplay, 'region_year_specific'),
					raw: applied.massKg,
					unit_id: isCo2e ? 'kilogram_co2e' : 'kilogram_co2',
					unit_label: applied.displayUnit,
					category: 'emissions',
					exactness: 'region_year_specific',
					scope: factor.scope,
					region: factor.region,
					year: factor.year,
					explanation: emissionExplanation(factor),
					formula: step(
						// The amount in the factor's own unit, so the line multiplies
						// out. It read "electricity amount ×" — the same uncheckable
						// placeholder the fuel paths carried until v0.3.8.
						factorAmountLabel(factor, energyJ, 'energy'),
						'×',
						`${factor.value} ${factorUnitLabel(factor.unit)} [${POLLUTANT_LABEL[factor.pollutant]}, ${SCOPE_LABEL[factor.scope]}, ${factor.region} ${factor.year}]`,
						`${formatValue(massDisplay, 'region_year_specific')} ${applied.displayUnit}`
					),
					assumptions: [
						{
							kind: 'grid_intensity',
							text: `grid intensity ${factor.region} ${factor.year}: ${factor.value} ${factor.unit.replace(/_per_/, '/').replace(/_/g, ' ')} (${POLLUTANT_LABEL[factor.pollutant]}, ${SCOPE_LABEL[factor.scope]})`,
							value: factor.value,
							unit: factor.unit,
							source_refs: [factor.source_id]
						}
					],
					warnings,
					source_refs: [...new Set([factor.source_id, ...energySourceRefs])]
				});
			}
			if (rows.length) return rows;
		}
		const unmatched = haveContext
			? ` No cited factor for "${options.region} ${options.year}" is in the catalog — pick one of the available region/year combinations below; nothing is estimated.`
			: '';
		return [
			{
				value: null,
				raw: null,
				unit_id: 'g_co2e_per_kwh',
				unit_label: 'gCO2e/kWh',
				category: 'emissions',
				exactness: 'context_required',
				explanation:
					'Grid electricity CO2/CO2e intensity depends on the country/region, the year, and even ' +
					'the time of day — there is no single correct global factor. Pick a region and year.' +
					unmatched,
				missing: ['region', 'year'],
				assumptions: [],
				warnings: [],
				source_refs: [],
				illustrative_examples: illustrativeElectricityExamples(fuel)
			}
		];
	}

	/**
	 * Region+year-tagged illustrative (never default) electricity factors for the
	 * "Illustrative examples" sub-block (rulebook §C.6: "(region, year, gCO2e/kWh,
	 * source) rows"). Shown as the factor's own per-kWh RATE, not a mass computed
	 * for the caller's input amount — these are reference examples of what a real
	 * region+year factor looks like, not a computed answer for this query.
	 */
	function illustrativeElectricityExamples(fuel: Fuel): IllustrativeExample[] | undefined {
		const examples: IllustrativeExample[] = [];
		for (const fid of fuel.emission_factor_ids ?? []) {
			const factor = factorsById.get(fid);
			if (!factor || !factor.region || factor.year === undefined) continue;
			if (factorInputKind(factor) !== 'energy') continue;
			examples.push({
				label: `${factor.region} ${factor.year}`,
				uncertainty: factor.uncertainty,
				value: factor.value,
				unit_label: factorUnitLabel(factor.unit),
				pollutant: POLLUTANT_LABEL[factor.pollutant],
				region: factor.region,
				year: factor.year,
				source_refs: [factor.source_id]
			});
		}
		return examples.length ? examples : undefined;
	}

	/* -------------------------------------------------------------- *
	 * Small result constructors
	 * -------------------------------------------------------------- */

	function convertResult(
		value: string,
		from: Unit,
		to: Unit,
		category: ResultGroupKey,
		options: EngineOptions
	): ConversionResult {
		const converted = convertWithinDimension(value, from, to);
		const exactness = combineExactness(from.exactness, to.exactness);
		return {
			value: formatValue(converted, exactness, { maxExactSigFigs: options.maxSigFigs }),
			raw: converted,
			unit_id: to.id,
			unit_label: unitLabel(to),
			category,
			exactness,
			assumptions: [],
			warnings: [],
			source_refs: dedupeSourceRefs(from, to)
		};
	}

	function massResult(
		massKg: string,
		fuel: Fuel,
		assumption: Assumption,
		refs: string[],
		formulas: string[],
		/**
		 * Floor of the chain that produced this mass (rulebook §A: exactness is a
		 * floor, propagated by the weakest link; §B.3 gives energy→mass "same
		 * floor"). Density is source_based, but an energy→mass step runs back
		 * through a heating value that may only be an estimate — lignite's IPCC
		 * 95% CI is 5.50–21.6 MJ/kg, so "1 GJ lignite" is anywhere from 46 to
		 * 182 kg. Printing 84.03 kg as source_based claimed four significant
		 * figures it had not earned.
		 */
		exactness: Exactness = 'source_based'
	): ConversionResult {
		return {
			value: formatValue(kgToKgDisplay(massKg), exactness),
			raw: massKg,
			unit_id: 'kilogram',
			unit_label: 'kg',
			category: 'mass',
			exactness,
			formula: formulas[0],
			assumptions: [assumption],
			warnings: [],
			source_refs: refs
		};
	}

	function volumeResult(
		volumeM3: string,
		fuel: Fuel,
		assumption: Assumption,
		refs: string[],
		formulas: string[],
		/** See `massResult` — same rulebook §B.3 "same floor" requirement. */
		exactness: Exactness = 'source_based'
	): ConversionResult {
		const liters = new Decimal(volumeM3).times(1000).toFixed();
		return {
			value: formatValue(liters, exactness),
			raw: liters,
			unit_id: 'liter',
			unit_label: 'L',
			category: 'volume',
			exactness,
			formula: formulas[0],
			assumptions: [assumption],
			warnings: [],
			source_refs: refs
		};
	}

	function notAvailable(
		category: ResultGroupKey,
		missing: 'density' | 'heating_value' | 'emission_factor',
		fuel: Fuel
	): ConversionResult {
		return {
			value: null,
			raw: null,
			unit_id: '',
			unit_label: '',
			category,
			exactness: 'context_required',
			explanation: `Not available: ${fuel.names[0]} has no ${missing.replace('_', ' ')} in the data set. No value is invented.`,
			missing: [missing],
			assumptions: [],
			warnings: [],
			source_refs: []
		};
	}

	/**
	 * "You asked for HHV; this fuel only has LHV in the data set."
	 *
	 * Rulebook §C.1 rule 4 requires saying this out loud, and §D.2 forbids
	 * deriving one basis from the other — the LHV→HHV gap depends on the fuel's
	 * hydrogen and moisture content, so there is no generic factor to apply.
	 * Silence here was worse than a missing number: the reader saw an LHV figure
	 * after asking for HHV and had no way to tell the toggle had done nothing.
	 */
	function missingBasis(fuel: Fuel, basis: HeatingBasis): ConversionResult {
		const other: HeatingBasis = basis === 'hhv' ? 'lhv' : 'hhv';
		return {
			value: null,
			raw: null,
			unit_id: '',
			unit_label: '',
			category: 'energy',
			exactness: 'context_required',
			explanation: `Not available: ${fuel.names[0]} has no ${basisLabel(basis)} value in the data set, so only the ${basisLabel(other)} figure is available. The two are never derived from each other — the gap depends on the fuel's hydrogen and moisture content.`,
			missing: ['heating_value'],
			basis,
			assumptions: [],
			warnings: [],
			source_refs: []
		};
	}

	function contextPickMaterial(category: ResultGroupKey, unit: Unit): ConversionResult {
		return {
			value: null,
			raw: null,
			unit_id: '',
			unit_label: '',
			category,
			exactness: 'context_required',
			explanation: `${unitLabel(unit)} of what? Pick a fuel (e.g. diesel, natural gas, wood pellets) and this becomes energy, mass and emissions.`,
			missing: ['fuel'],
			assumptions: [],
			warnings: [],
			source_refs: []
		};
	}

	function applyFuelWarnings(builder: ResultSetBuilder, fuel: Fuel): void {
		for (const w of fuel.warnings ?? []) {
			builder.addWarning({ kind: 'fuel_warning', severity: 'caution', text: w });
		}
	}

	function unsupportedSet(query: ParsedQuery, explanation: string): ConversionResultSet {
		const builder = new ResultSetBuilder({
			value: query.value,
			unit_id: query.unit_id,
			unit_label: query.unit_id,
			original_input: query.original_input
		});
		builder.add({
			value: null,
			raw: null,
			unit_id: query.unit_id,
			unit_label: query.unit_id,
			category: 'energy',
			exactness: 'unsupported',
			explanation,
			assumptions: [],
			warnings: [],
			source_refs: []
		});
		return builder.build();
	}

	return { parse, convert, convertText };
}

/* ------------------------------------------------------------------ *
 * Module-level helpers
 * ------------------------------------------------------------------ */

/** The group a unit of this dimension primarily belongs to. */
function primaryGroupFor(dim: Unit['dimension']): ResultGroupKey {
	switch (dim) {
		case 'energy':
			return 'energy';
		case 'power':
			return 'power';
		case 'mass':
			return 'mass';
		case 'volume':
			return 'volume';
		case 'time':
			return 'time';
		default:
			return groupForDimension(dim);
	}
}

function groupForDimension(dim: Unit['dimension']): ResultGroupKey {
	switch (dim) {
		case 'emission_mass_co2':
		case 'emission_mass_co2e':
		case 'emission_intensity':
			return 'emissions';
		case 'energy_density_mass':
		case 'energy_density_volume':
			return 'energy_density';
		// A density is a mass per volume, not an energy. "1 kg/L" used to be
		// filed under Energy by the default branch.
		case 'mass_density':
			return 'mass';
		case 'energy':
		case 'power':
		case 'time':
		case 'volume':
		case 'mass':
			return dim;
	}
}

/** kg value is already in kg for display (helper name documents intent). */
function kgToKgDisplay(massKg: string): string {
	return massKg;
}

function hvBasisAssumption(
	_fuel: Fuel | undefined,
	hv: HeatingValueResolved,
	basis?: HeatingBasis
): Assumption {
	const b = basis ?? hv.basis;
	return {
		kind: 'heating_value_basis',
		text: `energy on ${basisLabel(b)} basis, ${hv.displayValue} ${hv.displayUnit}`,
		value: hv.displayValue,
		unit: hv.displayUnit,
		source_refs: hv.source_refs
	};
}

function emissionExplanation(
	factor: EmissionFactor,
	inputBasis?: HeatingBasis,
	factorBasis?: HeatingBasis
): string {
	const parts = [
		`metric: ${POLLUTANT_LABEL[factor.pollutant]}`,
		`scope: ${SCOPE_LABEL[factor.scope]}`
	];
	if (inputBasis) parts.push(`input basis: ${basisLabel(inputBasis)}`);
	if (factorBasis) parts.push(`factor basis: ${basisLabel(factorBasis)}`);
	if (factor.region) parts.push(`region: ${factor.region}`);
	if (factor.year) parts.push(`year: ${factor.year}`);
	// Cell-level provenance (e.g. "'Fuels' sheet, 'Diesel (average biofuel blend)'")
	// — the traceability this product exists for, surfaced instead of shelved.
	if (factor.source_table_or_page) parts.push(`source table: ${factor.source_table_or_page}`);
	return parts.join(' · ');
}

function dedupeSourceRefs(...units: Unit[]): string[] {
	const set = new Set<string>();
	// Only surface refs for non-exact factors (exact SI identities need none).
	for (const unit of units) {
		if (unit.exactness !== 'exact') {
			for (const ref of unit.source_refs) set.add(ref);
		}
	}
	return [...set];
}
