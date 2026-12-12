/**
 * The guided converter: a handful of task-specific forms that each compose a
 * query in the engine's own text grammar ("10 L diesel", "5 kW for 3 h").
 *
 * The forms never compute anything themselves. They build the same text a
 * reader could have typed, so both modes share one parser, one engine, one
 * URL (`?q=`) and one set of guards — the guided mode cannot answer anything
 * the text mode would refuse. `stateFromQuery` goes the other way, so a shared
 * link opens with its fields filled in; a query the forms cannot express
 * (an efficiency, a target with a duration…) returns undefined and the UI
 * falls back to the text mode rather than dropping part of the question.
 */

import type {
	ConversionResultSet,
	Dimension,
	Fuel,
	ParsedQuery,
	ParseError,
	Unit
} from '#lib/conversion/types.js';
import {
	checkMagnitude,
	MAX_INPUT_LENGTH,
	normalizeNumberWithWarning
} from '#lib/conversion/parser.js';
import { canConvertWithinDimension } from '#lib/units/exact-conversions.js';

export type GuidedTask = 'units' | 'fuel' | 'electricity' | 'power' | 'cost';

export const GUIDED_TASKS: readonly { id: GuidedTask; label: string; blurb: string }[] = [
	{ id: 'units', label: 'Units', blurb: 'Energy, power, mass, volume — one unit into others.' },
	{ id: 'fuel', label: 'Fuel', blurb: 'An amount of fuel → its energy, mass and CO₂.' },
	{
		id: 'electricity',
		label: 'Electricity',
		blurb: 'Grid electricity → CO₂ for a region and year.'
	},
	{ id: 'power', label: 'Power × time', blurb: 'kW running for some hours → kWh.' },
	{ id: 'cost', label: 'Cost', blurb: 'An amount at the price you pay.' }
];

export interface GuidedState {
	task: GuidedTask;
	amount: string;
	unitId: string;
	/** '' = show every result; otherwise the unit to answer in. */
	targetId: string;
	/** '' = none. */
	fuelId: string;
	durationAmount: string;
	durationUnitId: string;
	price: string;
	currency: string;
	perUnitId: string;
}

/** Currencies offered in the cost form. A label only — nothing is converted. */
export const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF'] as const;

const DEFAULTS = {
	units: blank('units', '1', 'kilowatt_hour'),
	fuel: { ...blank('fuel', '10', 'liter'), fuelId: 'diesel' },
	electricity: { ...blank('electricity', '1000', 'kilowatt_hour'), fuelId: 'electricity' },
	power: {
		...blank('power', '5', 'kilowatt'),
		durationAmount: '3',
		durationUnitId: 'hour'
	},
	cost: { ...blank('cost', '1000', 'kilowatt_hour'), price: '0.30', perUnitId: 'kilowatt_hour' }
} satisfies Record<GuidedTask, GuidedState>;

function blank(task: GuidedTask, amount: string, unitId: string): GuidedState {
	return {
		task,
		amount,
		unitId,
		targetId: '',
		fuelId: '',
		durationAmount: '',
		durationUnitId: 'hour',
		price: '',
		currency: 'EUR',
		perUnitId: ''
	};
}

/** A fresh form for a task, with an example already filled in. */
export function defaultState(task: GuidedTask): GuidedState {
	return { ...DEFAULTS[task] };
}

/** Which unit dimensions each task's "unit" field offers. */
const TASK_DIMENSIONS = {
	units: [
		'energy',
		'power',
		'mass',
		'volume',
		'time',
		'emission_mass_co2',
		'emission_mass_co2e',
		'energy_density_mass',
		'energy_density_volume',
		'emission_intensity',
		'mass_density'
	],
	fuel: ['volume', 'mass', 'energy'],
	electricity: ['energy'],
	power: ['power'],
	cost: ['energy', 'volume', 'mass']
} satisfies Record<GuidedTask, Dimension[]>;

export function unitDimensions(task: GuidedTask): Dimension[] {
	return TASK_DIMENSIONS[task];
}

/** Whether a target can be represented in this task's form. */
export function canChooseTarget(task: GuidedTask, from: Unit, target: Unit): boolean {
	if (from.id === target.id) return false;
	if (task === 'units') return canConvertWithinDimension(from, target);
	if (task === 'fuel')
		return ['energy', 'mass', 'volume', 'emission_mass_co2', 'emission_mass_co2e'].includes(
			target.dimension
		);
	return false;
}

/** Reverse a selected unit pair, keeping the input exactly as typed. */
export function swapUnits(form: GuidedState): GuidedState {
	if (form.task !== 'units' || !form.targetId) return form;
	return { ...form, unitId: form.targetId, targetId: form.unitId };
}

/** The text a unit is written as in a composed query. */
export function unitToken(unit: Unit): string {
	return unit.symbols[0] ?? unit.names[0];
}

/** Write the picked fuel before the optional clauses of the parsed query. */
export function composeFuelPick(q: ParsedQuery, fuel: Fuel, units: Unit[]): string | undefined {
	if (q.fuel_id) return undefined;
	const source = units.find((unit) => unit.id === q.unit_id);
	const target = units.find((unit) => unit.id === q.target_unit_id);
	const time = units.find((unit) => unit.id === q.time?.unit_id);
	const priceUnit = units.find((unit) => unit.id === q.price?.per_unit_id);
	if (!source || (q.target_unit_id && !target) || (q.time && !time) || (q.price && !priceUnit)) {
		return undefined;
	}

	const parts = [`${q.value} ${unitToken(source)} ${fuel.names[0]}`];
	if (target) parts.push(`to ${unitToken(target)}`);
	if (q.time && time) parts.push(`for ${q.time.value} ${unitToken(time)}`);
	if (q.price && priceUnit) {
		parts.push(`at ${q.price.amount} ${q.price.currency}/${unitToken(priceUnit)}`);
	}
	if (q.efficiency) {
		const qualifier = q.efficiency.kind === 'percent' ? ' efficiency' : '';
		parts.push(`at ${q.efficiency.label}${qualifier}`);
	}
	return parts.join(' ');
}

/** Mirror the parser's whitespace and punctuation rules without rewriting the input. */
function normalizedAmount(text: string, leading = false): string | undefined {
	const raw = text.trim();
	if (!raw || raw.length > MAX_INPUT_LENGTH) return;
	const grouped = raw.replace(/\s+/g, ' ');
	// Only the first number in a query may end in a dangling separator.
	const token = leading ? grouped.replace(/(\d)[.,]$/, '$1') : grouped;
	const { value } = normalizeNumberWithWarning(token);
	if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return value;
}

export function isAmount(text: string): boolean {
	return normalizedAmount(text) !== undefined;
}

type GuidedNumber = 'amount' | 'durationAmount' | 'price';

/** Report the first incomplete number in tab order, considering only visible fields. */
export function guidedIssue(s: GuidedState): { field: GuidedNumber; message: string } | undefined {
	function check(field: GuidedNumber, name: string) {
		const raw = s[field].trim();
		const value = normalizedAmount(raw, field === 'amount');
		if (value !== undefined) {
			if (field === 'price' && /[eE]/.test(raw)) {
				return { field, message: 'Enter a plain decimal price, e.g. 0.01.' };
			}
			if (field !== 'amount' && raw.startsWith('-')) {
				return { field, message: 'Enter a ' + name + ' of zero or more.' };
			}
			if (!checkMagnitude(value, raw)) return;
		}
		const message = s[field].trim()
			? `Enter a valid ${name}, e.g. 1.5.`
			: `Enter ${name === 'amount' ? 'an' : 'a'} ${name}.`;
		return { field, message };
	}
	const amountIssue = check('amount', s.task === 'power' ? 'power value' : 'amount');
	if (amountIssue) return amountIssue;
	if (s.task === 'power') return check('durationAmount', 'duration');
	if (s.task === 'cost') return check('price', 'price');
}

/** The engine's text entry point, injected so these helpers stay testable. */
export type ConvertText = (text: string) => ConversionResultSet | { error: ParseError };

/**
 * The units the fuel form's "Answer in" list can offer for this unit and
 * fuel: each candidate is asked for explicitly ("10 L diesel to lb") and kept
 * only when that question gets a number. 10 kWh of diesel has no litre figure
 * (no heating value reaches back to a volume), and offering it only led to a
 * "no conversion path" row. Asking per candidate rather than reading the
 * default answer matters: the default answer lists a handful of units, while
 * pounds, therms or grams of CO₂ are answerable on request.
 */
export function answerableTargets(
	unitId: string,
	fuelId: string,
	candidates: Unit[],
	units: Unit[],
	fuels: Fuel[],
	convert: ConvertText
): Unit[] {
	return candidates.filter((target) => {
		const text = composeQuery(
			{ ...defaultState('fuel'), unitId, fuelId, targetId: target.id },
			units,
			fuels
		);
		if (!text) return false;
		const out = convert(text);
		return !('error' in out) && out.target?.resolved === true;
	});
}

/**
 * The per-units the cost form's "Per" list can offer: those a price can be
 * applied to for this amount unit and fuel. A price per ft³ of an amount in
 * kWh has no path and came back as "context required".
 */
export function priceablePerUnits(
	unitId: string,
	fuelId: string,
	currency: string,
	candidates: Unit[],
	units: Unit[],
	fuels: Fuel[],
	convert: ConvertText
): Unit[] {
	return candidates.filter((per) => {
		const text = composeQuery(
			{ ...defaultState('cost'), unitId, fuelId, currency, price: '1', perUnitId: per.id },
			units,
			fuels
		);
		if (!text) return false;
		const out = convert(text);
		if ('error' in out) return false;
		return out.groups.some((g) => g.key === 'cost' && g.results.some((r) => r.value !== null));
	});
}

/**
 * The query a filled-in form stands for, or undefined while the form is still
 * incomplete. Never fills a gap with a default: an empty price is no price.
 */
export function composeQuery(s: GuidedState, units: Unit[], fuels: Fuel[]): string | undefined {
	const unit = units.find((u) => u.id === s.unitId);
	if (!unit || guidedIssue(s)) return undefined;
	const amount = s.amount.trim();
	const head = `${amount} ${unitToken(unit)}`;
	const target = units.find((u) => u.id === s.targetId);
	const fuel = fuels.find((f) => f.id === s.fuelId);

	switch (s.task) {
		case 'units':
			return target ? `${head} to ${unitToken(target)}` : head;
		case 'fuel': {
			if (!fuel) return undefined;
			const base = `${head} ${fuel.names[0]}`;
			return target ? `${base} to ${unitToken(target)}` : base;
		}
		case 'electricity':
			return `${head} electricity`;
		case 'power': {
			const time = units.find((u) => u.id === s.durationUnitId);
			if (!time) return undefined;
			return `${head} for ${s.durationAmount.trim()} ${unitToken(time)}`;
		}
		case 'cost': {
			const per = units.find((u) => u.id === s.perUnitId);
			if (!per || !s.currency.trim()) return undefined;
			const base = fuel ? `${head} ${fuel.names[0]}` : head;
			return `${base} at ${s.price.trim()} ${s.currency.trim()}/${unitToken(per)}`;
		}
	}
}

/**
 * The form that reproduces a parsed query, or undefined when no form can say
 * all of it. Losing part of a shared question would answer a different one.
 */
export function stateFromQuery(q: ParsedQuery, units: Unit[]): GuidedState | undefined {
	if (q.efficiency) return undefined;
	const from = units.find((unit) => unit.id === q.unit_id);
	const target = units.find((unit) => unit.id === q.target_unit_id);
	if (!from || (q.target_unit_id && !target)) return undefined;
	const base = blank('units', q.value, q.unit_id);

	const { price } = q;
	if (price) {
		const per = units.find((unit) => unit.id === price.per_unit_id);
		const dimensions = unitDimensions('cost');
		if (
			q.time ||
			target ||
			q.fuel_id === 'electricity' ||
			!dimensions.includes(from.dimension) ||
			!per ||
			!dimensions.includes(per.dimension) ||
			!CURRENCIES.some((currency) => currency === price.currency)
		) {
			return undefined;
		}
		return {
			...base,
			task: 'cost',
			fuelId: q.fuel_id ?? '',
			price: price.amount,
			currency: price.currency,
			perUnitId: price.per_unit_id
		};
	}
	if (q.time) {
		if (q.fuel_id || q.target_unit_id || q.dimension !== 'power') return undefined;
		return {
			...base,
			task: 'power',
			durationAmount: q.time.value,
			durationUnitId: q.time.unit_id
		};
	}
	if (q.fuel_id === 'electricity') {
		if (q.target_unit_id || q.dimension !== 'energy') return undefined;
		return { ...base, task: 'electricity', fuelId: 'electricity' };
	}
	const task = q.fuel_id ? 'fuel' : 'units';
	if (!unitDimensions(task).includes(from.dimension)) return undefined;
	if (target && !canChooseTarget(task, from, target)) return undefined;
	return { ...base, task, fuelId: q.fuel_id ?? '', targetId: q.target_unit_id ?? '' };
}
