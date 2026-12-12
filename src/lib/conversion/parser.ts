/**
 * Free-text parser (spec §8.2). Grammar:
 *
 *   [filler] <number> <unit> [fuel] [(to|in|→) <target unit>] [(for|×) <duration>]
 *            [(at|@) <amount> <currency>/<unit>] [(at|@) <n>% efficiency | <n> COP]
 *
 * Handles:
 *  - `1 kWh`, `1.5 MJ`, `1,5 MJ` (comma decimal), `1000 kcal`, `1 kilowatt hour`;
 *  - `1 liter diesel`, `1 L gasoline`, `1 barrel crude oil`, `1 m3 natural gas`,
 *    `1 kg hydrogen`, `2 kg wood pellets` (trailing fuel phrase);
 *  - number glued to unit: `1.5MJ`, `1000kcal`;
 *  - an explicit conversion TARGET: `5 kWh to MJ`, `1 kWh in kcal`,
 *    `1 L diesel -> kg`, `1 kWh = kJ` (§C.8: the target is highlighted, it never
 *    replaces the other result groups);
 *  - a DURATION for the power→energy bridge: `5 kW for 3 h`, `2 kW × 30 min`
 *    (rulebook §B.3 — the tool still never assumes a duration on its own);
 *  - a user-supplied PRICE: `1000 kWh at 0.32 EUR/kWh`, `1 L diesel @ 1.75 €/L`.
 *    The catalog holds no tariffs and never will; a price only ever comes from
 *    the person asking, and the currency is a label, never converted;
 *  - a user-supplied EFFICIENCY: `100 kWh at 85% efficiency`, `100 kWh at 3.5
 *    COP`. Same rule — no efficiency table is shipped, because real appliances
 *    vary far too widely for a default to be true of anyone;
 *  - conversational phrasing: `convert 5 kwh to mj`,
 *    `how many kWh in 1 liter diesel?`.
 *
 * Returns a `ParsedQuery` (matched unit + optional fuel/target/duration +
 * confidence) or a structured `ParseError`:
 *  - unknown unit → suggestions (closest matches) and, for common out-of-scope
 *    quantities (temperature, length, pressure, …), an honest "not supported"
 *    hint instead of a nonsense edit-distance guess;
 *  - unknown material → the closest fuels in the catalog;
 *  - missing value / missing unit → an example of the expected shape;
 *  - ambiguous token (e.g. "ton", "gallon") → the competing interpretations.
 *
 * Fuel matching uses the provided registries; it works with an EMPTY fuel
 * catalog (a trailing unknown fuel phrase yields `unknown_fuel`).
 */

import Decimal from 'decimal.js';
import type { Efficiency, ParseError, ParseResult, ParsedQuery, Price, Quantity } from './types';
import type { UnitMatch, UnitRegistry } from '#lib/units/registry.js';
import { normalizeLoose } from '#lib/units/aliases.js';
import type { FuelRegistry } from '#lib/fuels/registry.js';

// Capture a full candidate, including malformed grouping, so validation
// rejects it rather than handing its unparsed digits to the unit/fuel matcher.
const NUMERIC_MANTISSA = String.raw`[+-]?(?:\d+(?:[.,\s]+\d+)*|[.,]\d+)`;
const NUMBER_RE = new RegExp(String.raw`^(${NUMERIC_MANTISSA}(?:[eE][+-]?\d+)?)`);

/** Hard input-length guard (a query is a value + a unit + maybe a fuel). */
export const MAX_INPUT_LENGTH = 200;
/** Magnitude guard: |value| must stay within 10^±30 (decimal exponent bound).
 *  Anything beyond is physically meaningless here and only inflates the
 *  decimal strings every downstream conversion has to carry (DoS guard). */
const MAX_ABS_EXPONENT = 30;

/** Keywords introducing a target unit. "Strong" ones are unmistakable, so a
 *  tail that fails to resolve is reported as an error rather than silently
 *  re-interpreted as a material. */
const STRONG_TARGET_WORDS = new Set(['to', 'into', '->', '→', '⇒', '=', '=>']);
/** "Weak" ones also occur in ordinary phrasing, so an unresolvable tail is
 *  simply left in place for the fuel/unit matcher. */
const WEAK_TARGET_WORDS = new Set(['in', 'as']);
/** Keywords introducing a duration for the power→energy bridge. */
const MULTIPLICATION_WORDS = new Set(['×', 'x', '*', '·']);
const DURATION_WORDS = new Set(['for', 'over', 'during', ...MULTIPLICATION_WORDS]);
/** Introduces a user-supplied unit price: `1000 kWh at 0.32 EUR/kWh`. */
const PRICE_WORDS = new Set(['at', '@', 'costing']);
/** Articles accepted in a duration ("for an hour" → 1 hour). */
const DURATION_ARTICLES = new Set(['a', 'an', 'one']);
/** Words that carry no meaning between a unit and a material ("10 litres OF diesel"). */
const FILLER_WORDS = new Set(['of', 'the', 'a', 'an']);

/** Filler that can precede the actual query. */
const LEADING_FILLER_RE =
	/^(?:please|convert|calculate|compute|show me|give me|tell me|what(?:'s| is)|whats|how many|how much|is|are|bitte|berechne|rechne|umrechnen|wandle|zeig(?:e)? mir|was (?:ist|sind)|wie viel(?:e)?|wieviel(?:e)?)\s+/i;
/**
 * "how many X in Y" / "how much X is in Y" — split into source and target
 * for the ordinary grammar. A qualitative request such as "how much CO2
 * is in 1 L diesel" uses the ordinary result groups without naming a unit.
 */
const ASK_RE =
	/^how\s+(?:many|much)\s+(.+?)\s+(?:is\s+in|are\s+in|in|is|are|for|of|from|does|do)\s+(.+?)(?:\s+(?:make|produce|emit|contain|have|has|give|release))?\??$/i;

/**
 * The same question in German — "wie viel kWh hat 1 Liter Diesel",
 * "wie viele MJ sind in 5 kWh", "wieviel CO2 macht 50 L Diesel".
 *
 * The catalog has been half-bilingual since v0.1 (erdgas, heizöl, wasserstoff,
 * steinkohle, benzin all resolve), but the GRAMMAR was English-only — so a
 * German sentence hit "Start with a number", the least useful message the tool
 * has, for a phrasing this audience is likely to use. Both languages split
 * into the same source and target.
 */
const ASK_DE_RE =
	/^wie\s*(?:viel|viele)\s+(.+?)\s+(?:sind\s+in|steckt\s+in|stecken\s+in|ist\s+in|hat|haben|macht|machen|entspricht|in)\s+(.+?)\??$/i;

const QUALITATIVE_TARGET_RE =
	/^(?:energy|energie|heat|wärme|emissions?|emissionen|co[2₂]e?|carbon dioxide|kohlendioxid)$/i;

/**
 * Quantities people plausibly try that this tool deliberately does not cover
 * yet. Consulted ONLY after a token failed to resolve against the catalog, so a
 * real unit/alias always wins and this table can never shadow one.
 */
const OUT_OF_SCOPE: { tokens: string[]; label: string; note: string }[] = [
	{
		tokens: [
			'°c',
			'°f',
			'celsius',
			'fahrenheit',
			'kelvin',
			'degree',
			'degrees',
			'deg',
			'°',
			'grad'
		],
		label: 'Temperature',
		note: 'Temperature is an affine scale (it has an offset, not just a factor), so it needs its own model — planned, not shipped.'
	},
	{
		tokens: [
			'mile',
			'miles',
			'km',
			'kilometer',
			'kilometre',
			'kilometers',
			'kilometres',
			'meter',
			'metre',
			'meters',
			'metres',
			'foot',
			'feet',
			'ft',
			'inch',
			'inches',
			'yard',
			'yards',
			'cm',
			'mm',
			'nautical mile'
		],
		label: 'Length and distance',
		note: 'This tool covers energy, power, mass, volume and time (plus fuels and emissions).'
	},
	{
		tokens: ['bar', 'mbar', 'psi', 'pascal', 'pa', 'hpa', 'atm', 'atmosphere', 'torr'],
		label: 'Pressure',
		note: 'Pressure, flow and steam calculations are planned for a later release.'
	},
	{
		tokens: ['mph', 'kmh', 'km/h', 'knot', 'knots', 'm/s'],
		label: 'Speed',
		note: 'This tool covers energy, power, mass, volume and time (plus fuels and emissions).'
	},
	{
		tokens: ['gb', 'mb', 'tb', 'kb', 'byte', 'bytes', 'bit', 'bits'],
		label: 'Digital storage',
		note: 'This tool is about physical energy quantities, not data sizes.'
	},
	{
		tokens: ['eur', 'usd', 'gbp', 'chf', '€', '$', '£', 'cent', 'euro', 'dollar', 'dollars'],
		label: 'Currency and prices',
		note: 'This tool carries no tariffs and converts no currencies. It will price a quantity at a rate YOU give it, though — try "1000 kWh at 0.32 EUR/kWh".'
	},
	{
		tokens: ['ppm', 'ppb', 'percent', '%'],
		label: 'Concentration',
		note: 'This tool covers energy, power, mass, volume and time (plus fuels and emissions).'
	}
];

/**
 * Everyday words that name a real product class this catalog deliberately
 * splits into several entries with materially different numbers.
 *
 * These must NOT be aliases of any one entry. "heizöl" resolved to DESNZ
 * "Fuel Oil" — the residual bunker grade at 983 kg/m³ — while German/Austrian
 * Heizöl EL is a gasoil-grade distillate, so every answer was about 15% high
 * and looked fully sourced. Offering the candidates costs the reader one click
 * and cannot be wrong; picking one for them can.
 *
 * Null-prototype for the same reason as `AMBIGUOUS_TOKENS`: indexed with raw
 * user input.
 */
const SPLIT_MATERIALS: Record<string, { reason: string; candidates: string[] }> = Object.assign(
	Object.create(null),
	{
		heizöl: {
			reason: 'covers several different oils.',
			candidates: ['gas-oil', 'burning-oil', 'heavy-fuel-oil']
		},
		heizoel: {
			reason: 'covers several different oils.',
			candidates: ['gas-oil', 'burning-oil', 'heavy-fuel-oil']
		},
		'heating oil': {
			reason: 'is not one product — the grades differ by up to 15% per litre.',
			candidates: ['gas-oil', 'burning-oil', 'heavy-fuel-oil']
		},
		'light fuel oil': {
			reason: 'is not a grade this catalog carries under that name.',
			candidates: ['gas-oil', 'burning-oil', 'heavy-fuel-oil']
		},
		paraffin: {
			reason: 'means heating kerosene in the UK and aviation kerosene elsewhere.',
			candidates: ['burning-oil', 'kerosene']
		},
		coal: {
			// DESNZ publishes four grades spanning 2225–3165 kg CO2e/tonne. Bare
			// "coal" used to be a NAME of the industrial grade, so someone burning
			// coal in a domestic stove was answered 21% low without being told a
			// choice had been made for them.
			reason: 'is not one grade — the published figures differ by up to 42% per tonne.',
			candidates: ['hard-coal', 'coal-domestic', 'coking-coal', 'coal-electricity-generation']
		}
	}
);

/**
 * The grades a word for several fuels covers ("heating oil", "coal"), with the
 * reason it is not one fuel; undefined for any other phrase.
 */
export function splitMaterial(
	phrase: string
): { phrase: string; reason: string; candidates: string[] } | undefined {
	const key = normalizeLoose(phrase);
	const split = SPLIT_MATERIALS[key];
	return split ? { phrase: key, ...split } : undefined;
}

/** Every word that names several fuels, as the parser normalises it. */
export function splitMaterialPhrases(): string[] {
	return Object.keys(SPLIT_MATERIALS);
}

/**
 * Grades to offer for a phrase that is BUILT on a split key — "coal dust",
 * "brown coal dust", "heizöl extra leicht". Empty when no key appears as a
 * whole word, so an unrelated phrase gets nothing rather than noise.
 */
function splitRelatives(phrase: string, fuels: FuelRegistry): string[] {
	const words = new Set(normalizeLoose(phrase).split(' '));
	for (const [key, split] of Object.entries(SPLIT_MATERIALS)) {
		if (!words.has(key)) continue;
		const names = split.candidates
			.map((id) => fuels.get(id)?.names[0])
			.filter((n): n is string => Boolean(n));
		if (names.length) return names;
	}
	return [];
}

/** Offer the grades a split-material phrase covers, naming none of them as the default. */
function splitMaterialError(
	phrase: string,
	split: { reason: string; candidates: string[] },
	fuels: FuelRegistry
): ParseError {
	return {
		kind: 'unknown_fuel',
		message: `"${phrase}" ${split.reason} Pick the one you mean:`,
		token: phrase,
		// A structural flag, not a phrase the UI has to string-match. The heading
		// above the choices differs for a split ("The options") from a typo guess
		// ("Did you mean"), and keying that off the message text meant rewording
		// this sentence would silently revert the heading.
		split_material: true,
		suggestions: split.candidates
			.map((id) => fuels.get(id)?.names[0])
			.filter((n): n is string => Boolean(n)),
		hint: 'These are different products with different numbers — none of them is a safe default.'
	};
}

export function parseQuery(text: string, units: UnitRegistry, fuels: FuelRegistry): ParseResult {
	const original = text;
	const trimmed = text.trim();
	if (trimmed === '') {
		return err({ kind: 'empty_input', message: 'Enter a value and a unit, e.g. "1 kWh".' });
	}
	if (trimmed.length > MAX_INPUT_LENGTH) {
		return err({
			kind: 'unsupported_value',
			message: `Input is too long (${trimmed.length} characters). Keep queries under ${MAX_INPUT_LENGTH} characters.`
		});
	}

	// 0. Normalise conversational shapes into the core grammar.
	const { text: working, wanted } = prepare(trimmed);

	// 1. Extract the leading numeric literal.
	const numMatch = working.match(NUMBER_RE);
	if (!numMatch) {
		// A bare material ("diesel") is a recognisable intent worth answering well.
		const asFuel = fuels.resolve(working);
		if (asFuel) {
			return err({
				kind: 'missing_value',
				message: `"${asFuel.names[0]}" is a material, not a measurement. Add a value and a unit, e.g. "1 L ${asFuel.names[0]}".`,
				token: working
			});
		}
		return err({
			kind: 'missing_value',
			message: 'Start with a number, e.g. "1 kWh" or "1000 kcal".',
			token: working.split(/\s+/)[0]
		});
	}
	const rawNumber = numMatch[1];
	const { value, warning: numberWarning } = normalizeNumberWithWarning(rawNumber);

	// Magnitude guard: reject values whose decimal exponent is beyond ±30.
	const magnitudeError = checkMagnitude(value, rawNumber);
	if (magnitudeError) return err(magnitudeError);

	let rest = working.slice(numMatch[0].length).trim();
	// A dangling separator right after the number ("5. kWh") has no other
	// reading — drop it rather than reporting a bogus unknown unit ". kWh".
	rest = rest.replace(/^[.,](?=\s|$)/, '').trim();

	if (rest === '') {
		return err({
			kind: 'no_unit',
			message: `Got the value ${value}, but no unit. Every conversion needs one — try "${value} kWh", "${value} L diesel" or "${value} kg".`,
			hint: 'The unit is never guessed: "5" alone could be 5 kWh, 5 litres or 5 kg.'
		});
	}

	const notes: string[] = numberWarning ? [numberWarning] : [];

	// 2. Peel the optional trailing clauses (target unit, duration). Each clause
	//    is only consumed when it actually resolves, so ordinary phrasing that
	//    happens to contain "in" or "for" is left untouched for the fuel matcher.
	let words = rest.split(/\s+/);
	let targetUnitId: string | undefined;
	let time: Quantity | undefined;
	let durationOperator: string | undefined;

	// Efficiency before price: both are introduced by "at", and an efficiency is
	// unambiguous (a percentage or an explicit COP), so recognising it first
	// keeps "at 85% efficiency at 0.32 EUR/kWh" readable in either order.
	const efficiencyClause = peelEfficiency(words);
	if (efficiencyClause && 'error' in efficiencyClause) return err(efficiencyClause.error);
	const efficiency = efficiencyClause?.efficiency;
	if (efficiencyClause) {
		words = efficiencyClause.rest;
		if (peelEfficiency(words)) return duplicateClause('efficiency');
		if (efficiencyClause.note) notes.push(`efficiency: ${efficiencyClause.note}`);
	}

	// A price clause is peeled next: it ends in a unit ("…/kWh") that the target
	// and fuel matchers would otherwise try to claim.
	// A duration chosen from the result prompt comes after an existing tariff.
	// Separate it before resolving the unit after the slash.
	if (words.some((word) => PRICE_WORDS.has(word.toLowerCase()))) {
		const trailing = peelDuration(words, units);
		if (trailing && 'error' in trailing) return err(trailing.error);
		if (trailing) {
			words = trailing.rest;
			time = trailing.time;
			durationOperator = trailing.operator;
			if (trailing.note) notes.push(`duration: ${trailing.note}`);
		}
	}
	const priceClause = peelPrice(words, units);
	if (priceClause && 'error' in priceClause) return err(priceClause.error);
	const price = priceClause?.price;
	if (priceClause) {
		words = priceClause.rest;
		if (peelPrice(words, units)) return duplicateClause('price');
		if (priceClause.note) notes.push(`price: ${priceClause.note}`);
	}

	for (;;) {
		const duration = peelDuration(words, units);
		if (duration && 'error' in duration) return err(duration.error);
		if (duration) {
			// A SECOND duration is a contradiction, not a correction. "5 kW for 3 h
			// for 2 h" silently kept the first and answered 15 kWh; the target
			// branch below already refuses the equivalent "5 kWh to MJ to GJ".
			if (time) {
				return err({
					kind: 'unsupported_value',
					message: `Two durations were given ("${duration.time.value}" and "${time.value}"). Keep one — energy = power × a single time.`
				});
			}
			words = duration.rest;
			time = duration.time;
			durationOperator = duration.operator;
			if (duration.note) notes.push(`duration: ${duration.note}`);
			continue;
		}
		const target = peelTarget(words, units);
		if (target && 'error' in target) return err(target.error);
		if (target) {
			if (targetUnitId !== undefined) return duplicateClause('target');
			words = target.rest;
			targetUnitId = target.unitId;
			continue;
		}
		break;
	}

	if (wanted !== undefined) {
		if (targetUnitId !== undefined) return duplicateClause('target');
		const target = resolveTarget(wanted, units, true);
		if (target && 'error' in target) return err(target.error);
		targetUnitId = target?.unitId;
	}

	if (words.length === 0) {
		return err({
			kind: 'no_unit',
			message: `Got the value ${value}, but no unit to convert FROM. Try "${value} kWh${targetUnitId ? ' to ' + (units.get(targetUnitId)?.symbols[0] ?? '') : ''}".`
		});
	}

	const restWithoutClauses = words.join(' ');

	// 3. Try to interpret the whole remainder as a unit ("kilowatt hour").
	const wholeMatch = units.resolve(restWithoutClauses);
	if (wholeMatch.kind === 'match') {
		return parsedUnit(wholeMatch);
	}
	if (wholeMatch.kind === 'ambiguous') {
		return err({
			kind: 'ambiguous_unit',
			message: `"${wholeMatch.token}" is ambiguous — pick the one you mean:`,
			token: wholeMatch.token,
			interpretations: wholeMatch.interpretations
		});
	}

	// 4. Peel a trailing fuel phrase, then match the leading words as the unit.
	//
	// A split-material phrase is checked FIRST, because the trailing matcher is
	// greedy from the left and would read "light fuel oil" as "fuel oil" with
	// "light" noted as ignored — answering with the residual grade for a phrase
	// that says, in the word it dropped, that it is not the residual grade.
	for (let start = 1; start < words.length; start++) {
		// "1 kg OF coal" names the same class as "1 kg coal". Filler is dropped
		// here the way the fuel matcher drops it, or the prompt was replaced by a
		// bare "'of coal' is not a material" with no suggestions at all — the
		// least useful of the three possible answers.
		const phrase = words
			.slice(start)
			.filter((w) => !FILLER_WORDS.has(w.toLowerCase()))
			.join(' ');
		const split = SPLIT_MATERIALS[normalizeLoose(phrase)];
		// The words BEFORE it must resolve as a unit on their own — that is what
		// makes this suffix the whole material phrase rather than the tail of a
		// longer one. Without the check, "1 kg coking coal" ends with "coal" and
		// was answered with the ambiguity prompt for bare coal, even though
		// "coking coal" names exactly one grade.
		if (split && units.resolve(words.slice(0, start).join(' ')).kind === 'match') {
			return err(splitMaterialError(phrase, split, fuels));
		}
	}

	const fuelMatch = fuels.matchTrailingFuel(words);
	let unitWords = words;
	let fuelId: string | undefined;
	if (fuelMatch) {
		unitWords = words.slice(0, words.length - fuelMatch.consumed);
		fuelId = fuelMatch.fuel.id;
	}

	if (unitWords.length === 0) {
		// e.g. "1 diesel" — a material but no unit token.
		const fuelName = fuelId ? (fuels.get(fuelId)?.names[0] ?? fuelId) : '';
		return err({
			kind: 'no_unit',
			message:
				`Add a unit before the material, e.g. "${value} L ${fuelName}" or "${value} kg ${fuelName}".`.trim(),
			hint: 'Materials answer "how much energy / CO₂ is in this amount" — so we need the amount first.'
		});
	}

	// Try progressively shorter leading runs so "kilowatt hour diesel" works even
	// when the fuel peel above missed (defensive; fuel peel is primary).
	for (let len = unitWords.length; len >= 1; len--) {
		const candidate = unitWords.slice(0, len).join(' ');
		const match = units.resolve(candidate);
		if (match.kind === 'match') {
			// Any leftover words after the unit that we couldn't assign?
			const leftover = unitWords.slice(len);
			if (leftover.length > 0 && fuelId) {
				// A material matched, but words in front of it did not. Those words
				// may well name a DIFFERENT product — "red diesel" (gas oil) has its
				// own density, calorific value and emission factor. Answering with
				// plain diesel and saying nothing is exactly the silent guess this
				// tool exists to avoid, so the omission is stated.
				const meaningful = leftover.filter((w) => !FILLER_WORDS.has(w.toLowerCase()));
				if (meaningful.length > 0) {
					const phrase = meaningful.join(' ');
					const fuelName = fuels.get(fuelId)?.names[0] ?? fuelId;
					if (meaningful.some((w) => NUMBER_RE.test(w))) {
						return err({
							kind: 'unsupported_value',
							message: `Could not place "${phrase}" before ${fuelName}. Give one amount and a material from the catalog, e.g. "${value} ${match.unit.symbols[0]} ${fuelName}".`,
							token: phrase
						});
					}
					notes.push(
						`ignored "${phrase}" — it is not a unit or a material in the catalog; the answer is for plain ${fuelName}`
					);
				}
			}
			if (leftover.length > 0 && !fuelId) {
				const phrase = leftover.join(' ');
				// A dangling "to" / "for" is an unfinished thought, not a material.
				const allKeywords = leftover.every((w) => {
					const k = w.toLowerCase();
					return STRONG_TARGET_WORDS.has(k) || WEAK_TARGET_WORDS.has(k) || DURATION_WORDS.has(k);
				});
				if (allKeywords) {
					const isDuration = DURATION_WORDS.has(leftover[0].toLowerCase());
					return err({
						kind: 'no_unit',
						message: isDuration
							? `"${phrase}" needs a duration after it, e.g. "${value} ${match.unit.symbols[0]} for 3 h".`
							: `"${phrase}" needs a unit after it, e.g. "${value} ${match.unit.symbols[0]} to MJ".`,
						token: phrase
					});
				}
				// A word that names a real product class the catalog splits into
				// several entries gets those entries offered, rather than a bare
				// "unknown material" — and rather than one of them being picked,
				// which is how "heizöl" used to return residual bunker oil.
				// Filler is dropped before BOTH the lookup and the message. Keeping
				// it made `1 kg of coal dust` report '"of coal dust" is not a
				// material' with no suggestions at all — the leading "of" defeated
				// the fuzzy matcher that would otherwise have offered the coals.
				const material = phrase
					.split(/\s+/)
					.filter((w) => !FILLER_WORDS.has(w.toLowerCase()))
					.join(' ');
				const split = SPLIT_MATERIALS[normalizeLoose(material)];
				if (split) return err(splitMaterialError(material, split, fuels));
				// Otherwise the leftover is most likely an unknown fuel phrase.
				// A phrase BUILT on a split key ("coal dust", "brown coal dust")
				// still gets that key's grades offered. Splitting "coal" out of the
				// names cost the fuzzy matcher its substring relatives, so these
				// queries went from a useful list to none at all.
				const relatives = splitRelatives(material, fuels);
				return err({
					kind: 'unknown_fuel',
					message: `The unit ${match.unit.symbols[0] ?? match.unit.names[0]} was understood, but "${material}" is not a material in the catalog.`,
					token: material,
					suggestions: fuels.suggest(material).length ? fuels.suggest(material) : relatives,
					hint: 'Pick a material from the list, or drop it to convert the plain unit.'
				});
			}
			return parsedUnit(match, fuelId);
		}
		if (match.kind === 'ambiguous') {
			return err({
				kind: 'ambiguous_unit',
				message: `"${match.token}" is ambiguous — pick the one you mean:`,
				token: match.token,
				interpretations: match.interpretations
			});
		}
	}

	// 5. Nothing matched the unit slot — unknown unit, with suggestions
	//    (computed exactly once, here, on the failing token — see registry).
	return err(unknownUnitError(unitWords.join(' '), unitWords[0], units));

	function parsedUnit(match: Extract<UnitMatch, { kind: 'match' }>, fuelId?: string): ParseResult {
		if (durationOperator !== undefined && match.unit.dimension !== 'power') {
			if (match.unit.dimension !== 'energy') {
				return err({
					kind: 'unsupported_value',
					message: 'Durations apply to power or energy inputs, e.g. "5 kW for 3 h".',
					token: durationOperator
				});
			}
			if (MULTIPLICATION_WORDS.has(durationOperator)) {
				return err({
					kind: 'unsupported_value',
					message:
						'Average power is energy divided by time. Use a duration such as "6 kWh over 3 h to kW".',
					token: durationOperator
				});
			}
		}
		return ok({
			value,
			unit_id: match.unit.id,
			dimension: match.unit.dimension,
			fuel_id: fuelId,
			target_unit_id: targetUnitId,
			time,
			price,
			efficiency,
			confidence: match.via === 'symbol' ? 1 : fuelId ? 0.9 : 0.95,
			notes: aliasNote(match, notes),
			original_input: original
		});
	}
}

/* ------------------------------------------------------------------ *
 * Clause peeling
 * ------------------------------------------------------------------ */

function duplicateClause(clause: string): ParseResult {
	return err({
		kind: 'unsupported_value',
		message: `More than one ${clause} was given. Keep one ${clause} per query.`
	});
}

/**
 * Split off a trailing `to <unit>` clause. Returns `undefined` when there is no
 * usable target, `{ error }` when a strong keyword was used with a tail that is
 * not a unit (so the user gets a precise message instead of a bogus
 * "unknown material").
 */
function peelTarget(
	words: string[],
	units: UnitRegistry
): { rest: string[]; unitId: string } | { error: ParseError } | undefined {
	for (let i = words.length - 2; i >= 0; i--) {
		const w = words[i].toLowerCase();
		const strong = STRONG_TARGET_WORDS.has(w);
		const weak = WEAK_TARGET_WORDS.has(w);
		if (!strong && !weak) continue;

		const target = resolveTarget(words.slice(i + 1).join(' '), units, strong);
		if (target) return 'error' in target ? target : { ...target, rest: words.slice(0, i) };
	}
	return undefined;
}

function resolveTarget(
	text: string,
	units: UnitRegistry,
	strong: boolean
): { unitId: string } | { error: ParseError } | undefined {
	const match = units.resolve(text);
	if (match.kind === 'match') return { unitId: match.unit.id };
	if (match.kind === 'ambiguous') {
		return {
			error: {
				kind: 'ambiguous_unit',
				message: `The target "${match.token}" is ambiguous — pick the one you mean:`,
				token: match.token,
				interpretations: match.interpretations
			}
		};
	}
	if (strong) return { error: unknownUnitError(text, text.split(' ')[0], units, true) };
	return undefined;
}

/**
 * Split off an appliance efficiency: `at 85% efficiency`, `85% efficient`,
 * `at 3.5 COP`, `with a COP of 3.5`.
 *
 * Recognised anywhere in the tail, because it reads naturally in several
 * positions, but only in these unmistakable shapes — a bare `85%` is NOT an
 * efficiency, since a stray percentage in a query would otherwise silently
 * change the answer.
 */
function peelEfficiency(
	words: string[]
): { rest: string[]; efficiency: Efficiency; note?: string } | { error: ParseError } | undefined {
	const text = words.join(' ');

	const pct = text.match(PERCENT_EFFICIENCY_RE);
	const cop = text.match(COP_BEFORE_RE) ?? text.match(COP_AFTER_RE);
	const hit = pct ?? cop;
	if (!hit) {
		if (
			/(?:^|\s)(?:at|@|with)\s+(?:an?\s+)?s?cop(?:\s+of)?(?:$|\s+(?:to|in|into|as|->|→|⇒|=|=>)\s+)/i.test(
				text
			)
		) {
			return {
				error: {
					kind: 'missing_value',
					message: 'Give a COP value, e.g. "100 kWh at 3 COP".',
					token: 'COP'
				}
			};
		}
		return undefined;
	}

	// The number must be a whole token, not the tail of one. `100 kWh at 1e5 COP`
	// matched the "5" of "1e5" and left "at 1e" behind, which was then reported
	// as an unknown material — a nonsense message for an input whose real problem
	// is that an efficiency is not written in exponent notation.
	//
	// Checked by hand rather than with a lookbehind: a lookbehind is a SYNTAX
	// error in Safari before 16.4, and this file has already been bitten by that
	// once (see the separator normalisation in `prepare`).
	const numberAt = (hit.index ?? 0) + hit[0].indexOf(hit[1]);
	const before = numberAt > 0 ? text[numberAt - 1] : '';
	// Reject matches starting inside a number, such as the "5" of "1e5 COP".
	const glued =
		/[\d.,+-]/.test(before) ||
		(/[eE]/.test(before) && numberAt > 1 && /\d/.test(text[numberAt - 2]));
	if (before !== '' && glued) return undefined;

	const { value: raw, warning: note } = normalizeNumberWithWarning(hit[1]);
	const magnitude = checkMagnitude(raw, hit[1]);
	if (magnitude) return { error: magnitude };
	const value = new Decimal(raw);
	if (value.lessThanOrEqualTo(0)) {
		return {
			error: {
				kind: 'unsupported_value',
				message: `An efficiency of ${hit[1]} is not usable — it has to be greater than zero.`,
				token: hit[1]
			}
		};
	}

	const isPercent = hit === pct;
	const ratio = isPercent ? value.dividedBy(100).toFixed() : value.toFixed();
	const label = isPercent ? `${raw}%` : `COP ${raw}`;

	const rest = (text.slice(0, hit.index) + text.slice(hit.index! + hit[0].length))
		.trim()
		.split(/\s+/)
		.filter((w) => w !== '');

	return { rest, efficiency: { ratio, label, kind: isPercent ? 'percent' : 'cop' }, note };
}

const PERCENT_EFFICIENCY_RE = new RegExp(
	String.raw`\s*(?:at|@|with)?\s*(?:an?\s+)?(${NUMERIC_MANTISSA})\s*%\s*(?:efficiency|efficient|eff\.?)\b\.?`,
	'i'
);
const COP_BEFORE_RE = new RegExp(
	String.raw`\s*(?:at|@|with)?\s*(?:an?\s+)?\bs?cop\s*(?:of\s*)?(${NUMERIC_MANTISSA})(?![\w.,+-])`,
	'i'
);
// COP followed by a slash names a price in Colombian pesos per unit.
const COP_AFTER_RE = new RegExp(
	String.raw`\s*(?:at|@|with)?\s*(${NUMERIC_MANTISSA})\s*s?cop\b(?!\s*/)`,
	'i'
);

/**
 * Split off a trailing `at <amount> <currency>/<unit>` clause —
 * `1000 kWh at 0.32 EUR/kWh`, `1 L diesel @ 1.75 €/L`.
 *
 * The catalog carries no tariffs, so the ONLY way a price enters this tool is
 * the user typing one. Accordingly this is strict: the clause is consumed only
 * when it has an amount, a currency label and a real catalog unit after the
 * slash. Anything looser is left alone for the other matchers, because a
 * half-understood price would be worse than none.
 */
function peelPrice(
	words: string[],
	units: UnitRegistry
): { rest: string[]; price: Price; note?: string } | { error: ParseError } | undefined {
	for (let i = words.length - 1; i >= 1; i--) {
		if (!PRICE_WORDS.has(words[i].toLowerCase())) continue;
		const tail = words
			.slice(i + 1)
			.join(' ')
			.trim();
		if (tail === '') continue;

		// "0.32 EUR/kWh" / "0,32 €/kWh" / "1.75€ / L" — the slash is required, so
		// "at 3 kWh" is not mistaken for a price.
		const m = tail.match(/^([+-]?[\d.,\s]+?)?\s*([^\s\d/]+)\s*\/\s*(.*)$/);
		if (!m) continue;
		const [, rawAmount, currency, perUnit] = m;

		// Currency labels can be names, codes or symbols, including "zł", "US$" and "€ct".
		// Other non-digit tokens, such as a percentage, are not money.
		if (!/^(?:\p{L}+[.]?\p{Sc}?|\p{Sc}\p{L}*)$/u.test(currency)) {
			return {
				error: {
					kind: 'unsupported_value',
					message: `"${currency}" is not a currency label. Try a price like "0.32 EUR/kWh".`,
					token: currency
				}
			};
		}

		// Accepting any token without checking the registry let a ratio of two
		// UNITS through: `1 L diesel at 0.84 kg/L` produced a Cost group reading
		// "~0.84 kg" — money in kilograms, for an input the rulebook itself gives
		// as the user-density example. A token that names a unit is not a currency.
		// `!== 'unknown'`, not `=== 'match'`: "ton", "gallon" and case-collisions
		// like "MG" resolve as AMBIGUOUS, and `1 kWh at 5 ton/kWh` slipped through
		// to a Cost group reading "~5.00 ton". A token the unit registry
		// recognises at all is not a currency.
		if (units.resolve(currency).kind !== 'unknown') {
			return {
				error: {
					kind: 'unsupported_value',
					message: `"${currency}/${perUnit.trim()}" is a ratio of units, not a price. This tool has no user-supplied densities or heating values — give a price like "0.32 EUR/${perUnit.trim()}", or pick a material whose properties are in the catalog.`,
					token: `${currency}/${perUnit.trim()}`
				}
			};
		}

		if (!perUnit.trim()) {
			return {
				error: {
					kind: 'no_unit',
					message: 'Give the unit the price is per, e.g. "0.32 EUR/kWh".',
					token: tail
				}
			};
		}
		const match = units.resolve(perUnit.trim());
		if (match.kind === 'ambiguous') {
			return {
				error: {
					kind: 'ambiguous_unit',
					message: `"${match.token}" is ambiguous. Pick the unit the price is per.`,
					token: match.token,
					interpretations: match.interpretations
				}
			};
		}
		if (match.kind !== 'match') {
			return {
				error: {
					kind: 'unknown_unit',
					message: `"${perUnit.trim()}" is not a unit I know, so I cannot price per it. Try a price like "0.32 ${currency}/kWh".`,
					token: perUnit.trim()
				}
			};
		}

		// The normalizer preserves malformed grouping verbatim, so validate the
		// normalized amount before passing it to Decimal.
		const rawTrimmed = rawAmount?.trim();
		if (!rawTrimmed) {
			return {
				error: {
					kind: 'missing_value',
					message: `Give a price amount, e.g. "0.32 ${currency}/${perUnit.trim()}".`,
					token: tail
				}
			};
		}

		// normalizeNumberWithWarning, not normalizeNumber: the thousands-separator
		// reading of "1,500" is a guess, and swallowing the warning here would bill
		// a German-locale user 1000x what they meant with nothing on screen.
		const { value: amount, warning: amountWarning } = normalizeNumberWithWarning(rawTrimmed);
		if (!/^[+-]?\d+(?:\.\d+)?$/.test(amount)) {
			return {
				error: {
					kind: 'unsupported_value',
					message: `"${rawTrimmed}" is not a price I can read. Use a plain number, e.g. "0.32 ${currency}/${perUnit.trim()}".`,
					token: rawTrimmed
				}
			};
		}
		if (new Decimal(amount).isNegative()) {
			return {
				error: {
					kind: 'unsupported_value',
					message: `A price cannot be negative (got ${rawTrimmed}).`,
					token: rawTrimmed
				}
			};
		}
		const magnitude = checkMagnitude(amount, rawTrimmed);
		if (magnitude) return { error: magnitude };

		return {
			rest: words.slice(0, i),
			price: { amount, currency, per_unit_id: match.unit.id },
			note: amountWarning
		};
	}
	return undefined;
}

/**
 * Split off a trailing `for <n> <time unit>` clause (rulebook §B.3). Only a
 * genuine time unit is accepted, so "for wood pellets" is never read as a
 * duration.
 */
function peelDuration(
	words: string[],
	units: UnitRegistry
):
	| { rest: string[]; time: Quantity; operator: string; note?: string }
	| { error: ParseError }
	| undefined {
	for (let i = words.length - 2; i >= 0; i--) {
		const operator = words[i].toLowerCase();
		if (!DURATION_WORDS.has(operator)) continue;
		const parsed = parseDuration(words.slice(i + 1), units);
		if (!parsed) continue;
		if ('error' in parsed) return parsed;
		return { rest: words.slice(0, i), ...parsed, operator };
	}
	return undefined;
}

/**
 * `["3","hours"]` / `["an","hour"]` / `["3h"]` → a time Quantity.
 * `undefined` means "this is not a duration at all" (leave the words alone);
 * an error means "this IS a duration and it is not usable", which must be said
 * out loud rather than silently ignored.
 */
function parseDuration(
	tail: string[],
	units: UnitRegistry
): { time: Quantity; note?: string } | { error: ParseError } | undefined {
	if (tail.length === 0) return undefined;
	let text = tail.join(' ').trim();
	let value: string | undefined;
	let rawValue: string | undefined;
	let note: string | undefined;

	if (DURATION_ARTICLES.has(tail[0].toLowerCase())) {
		text = tail.slice(1).join(' ').trim();
		value = '1';
		rawValue = tail[0];
	} else {
		const numMatch = text.match(NUMBER_RE);
		if (numMatch) {
			rawValue = numMatch[1];
			const normalized = normalizeNumberWithWarning(rawValue);
			value = normalized.value;
			note = normalized.warning;
			text = text.slice(numMatch[0].length).trim();
		}
	}
	if (text === '') {
		return {
			error: {
				kind: 'no_unit',
				message: 'Give a time unit for the duration, e.g. "3 h".',
				token: rawValue
			}
		};
	}

	const match = units.resolve(text);
	if (match.kind !== 'match') {
		// A longer tail may still contain a target that will be peeled next.
		if (rawValue && !DURATION_ARTICLES.has(rawValue.toLowerCase()) && !/\s/.test(text)) {
			return {
				error: {
					kind: 'unknown_unit',
					message: `Unknown time unit "${text}". Try "3 h".`,
					token: text
				}
			};
		}
		return undefined;
	}
	if (match.unit.dimension !== 'time') {
		if (rawValue === undefined) return undefined;
		return {
			error: {
				kind: 'unsupported_value',
				message: `"${text}" is not a time unit. Give a duration such as "3 h".`,
				token: text
			}
		};
	}
	if (value === undefined || rawValue === undefined) {
		return {
			error: {
				kind: 'missing_value',
				message: `Give an amount of time, e.g. "3 ${match.unit.symbols[0]}".`,
				token: text
			}
		};
	}

	// The leading value has a magnitude guard; the duration needs the same one,
	// or "5 kW for 1e5000 h" produces a 5000-digit answer from a 17-char query.
	const magnitude = checkMagnitude(value, rawValue);
	if (magnitude) return { error: magnitude };
	if (value.startsWith('-')) {
		return {
			error: {
				kind: 'unsupported_value',
				message: `A duration cannot be negative (got ${rawValue} ${match.unit.symbols[0]}).`,
				token: rawValue
			}
		};
	}

	return { time: { value, unit_id: match.unit.id, dimension: 'time' }, note };
}

/* ------------------------------------------------------------------ *
 * Normalisation & errors
 * ------------------------------------------------------------------ */

/**
 * Normalise conversational phrasing into the core grammar: drop leading filler
 * and trailing punctuation, space out operators, and extract any target from
 * a conversational question.
 */
function prepare(input: string) {
	let text = input.replace(/\s+/g, ' ').trim();
	// Allow trailing punctuation and a result placeholder ("1 kWh = ? MJ").
	// A question mark inside digits is part of an invalid number.
	text = text
		.replace(/\?+$/, '')
		.replace(/(=>|->|→|⇒|=|\b(?:to|into|in|as)\b)\s*\?+\s*/gi, '$1 ')
		.trim();

	let wanted: string | undefined;
	let closingWords = '';
	let previous: string;
	do {
		const ask = text.match(ASK_RE) ?? text.match(ASK_DE_RE);
		if (ask && NUMBER_RE.test(ask[2])) {
			// Keep a conversational target apart from the source clauses, so a
			// price in the source cannot consume it as part of its denominator.
			if (!QUALITATIVE_TARGET_RE.test(ask[1])) wanted = ask[1];
			// Keep the suffix separately: a result placeholder inside the
			// measurement may have been normalized away before matching.
			closingWords = text.slice(text.lastIndexOf(ask[2]) + ask[2].length);
			text = ask[2];
			break;
		}
		previous = text;
		text = text.replace(LEADING_FILLER_RE, '').trim();
	} while (text !== previous);

	// Space out operators so "5kWh->MJ", "1 kWh=kJ" and "5 kW*3h" tokenise. The
	// `-` of an arrow is only consumed together with `>`, so "1e-5" is untouched.
	//
	// Deliberately NOT a lookbehind: a lookbehind is a SYNTAX error in Safari
	// before 16.4, and because this is a regex literal the whole module would
	// fail to evaluate there — taking the entire site down, not just this input.
	text = text
		.replace(/(=>|->|→|⇒|×|·|\*|=)/g, ' $1 ')
		.replace(/\s+/g, ' ')
		.trim();

	return { text, wanted, closingWords };
}

/** Insert a picked duration into the measurement, before a closing verb or question mark. */
export function appendDurationClause(input: string, clause: string): string {
	const query = input.trim().replace(/\s+/g, ' ').replace(/\?+$/, '').trimEnd();
	const { closingWords } = prepare(query);
	const end = query.length - closingWords.length;
	return `${query.slice(0, end)} ${clause}${closingWords}`;
}

/** Reject values whose magnitude is outside the supported decimal range. */
export function checkMagnitude(value: string, rawNumber: string): ParseError | undefined {
	try {
		const d = new Decimal(value);
		const underflowed = d.isZero() && /[1-9]/.test(value.split(/[eE]/)[0]);
		if (!d.isFinite() || underflowed || (!d.isZero() && Math.abs(d.e) > MAX_ABS_EXPONENT)) {
			return {
				kind: 'unsupported_value',
				message: `The value ${rawNumber} is outside the supported range (10^±${MAX_ABS_EXPONENT}).`,
				token: rawNumber
			};
		}
	} catch {
		return {
			kind: 'missing_value',
			message: `Could not read "${rawNumber}" as a number.`,
			token: rawNumber
		};
	}
	return undefined;
}

/** Build the unknown-unit error, preferring an honest out-of-scope note over a
 *  meaningless edit-distance guess. */
function unknownUnitError(
	phrase: string,
	firstToken: string,
	units: UnitRegistry,
	isTarget = false
): ParseError {
	const scope = outOfScope(phrase) ?? outOfScope(firstToken);
	if (scope) {
		return {
			kind: 'unknown_unit',
			message: `${scope.label} is not supported (yet) — "${phrase}" is not in the catalog.`,
			token: phrase,
			hint: scope.note,
			suggestions: []
		};
	}
	const what = isTarget ? 'target unit' : 'unit';
	const prefixNote = units.prefixNote(phrase) ?? units.prefixNote(firstToken);
	if (prefixNote) {
		return {
			kind: 'unknown_unit',
			message: `Unknown ${what} "${phrase}".`,
			token: phrase,
			hint: prefixNote,
			suggestions: []
		};
	}
	const suggestions = units.suggest(firstToken);
	return {
		kind: 'unknown_unit',
		message: suggestions.length
			? `Unknown ${what} "${phrase}". Did you mean one of these?`
			: `Unknown ${what} "${phrase}".`,
		token: phrase,
		hint: suggestions.length ? undefined : 'Browse the unit index to see everything supported.',
		suggestions
	};
}

function outOfScope(token: string): { label: string; note: string } | undefined {
	const key = token.toLowerCase().trim();
	for (const entry of OUT_OF_SCOPE) {
		if (entry.tokens.includes(key)) return { label: entry.label, note: entry.note };
	}
	return undefined;
}

/**
 * Normalise English and German decimal/thousands separators and preserve an
 * optional exponent. When either interpretation is valid, comma means
 * thousands and dot means decimal, and the parser displays the alternative.
 */
export function normalizeNumber(raw: string): string {
	return normalizeNumberWithWarning(raw).value;
}

/** The parsed number and an interpretation note when a single separator
 *  could mark either the decimal point or a thousands group. */
export interface NormalizedNumber {
	/** The normalised number, or the original compact spelling when grouping is invalid. */
	value: string;
	/**
	 * Present only where the raw text was genuinely ambiguous between a decimal
	 * point and a thousands separator, saying which reading was taken. Absent
	 * means the reading was not a judgement call, not that no separator appeared.
	 */
	warning?: string;
}

export function normalizeNumberWithWarning(raw: string): NormalizedNumber {
	// Spaces can group thousands, but cannot be erased from arbitrary digits
	// ("1 2" is not 12). A grouped amount may have one decimal separator.
	if (/\s/.test(raw) && !/^[+-]?[1-9]\d{0,2}(?:\s\d{3})+(?:[.,]\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
		return { value: raw };
	}
	const compact = raw.replace(/\s+/g, '');
	const exponent = compact.match(/[eE][+-]?\d+$/)?.[0] ?? '';
	const mantissa = compact
		.slice(0, compact.length - exponent.length)
		.replace(/^([+-]?)([.,])/, '$10$2');
	const separators = mantissa.match(/[.,]/g) ?? [];

	// With several separators, use the conventional English or German grouping
	// only when every thousands group has exactly three digits.
	if (separators.length > 1) {
		if (/^[+-]?0+[.,]/.test(mantissa)) return { value: compact };
		if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(mantissa)) {
			return { value: mantissa.replace(/,/g, '') + exponent };
		}
		if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(mantissa)) {
			return { value: mantissa.replace(/\./g, '').replace(',', '.') + exponent };
		}
		return { value: compact };
	}

	const [separator] = separators;
	if (!separator) return { value: compact };
	const [integer, fraction] = mantissa.split(separator);
	const decimal = `${integer}.${fraction}${exponent}`;
	const canBeGrouped =
		/^[+-]?\d{1,3}$/.test(integer) && !/^[+-]?0+$/.test(integer) && fraction.length === 3;
	if (!canBeGrouped) return { value: decimal };

	const grouped = `${integer}${fraction}${exponent}`;
	// Keep the site's convention for the ambiguous single-separator spelling,
	// including when the same mantissa is written in scientific notation.
	if (separator === ',') {
		return {
			value: grouped,
			warning: `read "${raw}" as ${grouped} (thousands separator); write "${decimal}" if you meant the decimal ${decimal}`
		};
	}
	return {
		value: decimal,
		warning: `read "${raw}" as the decimal ${decimal}; write "${grouped}" if you meant ${grouped}`
	};
}

function aliasNote(
	match: { kind: 'match'; via: 'symbol' | 'name' | 'alias'; unit: { id: string; names: string[] } },
	notes: string[]
): string[] | undefined {
	// Gently confirm the food-Calorie interpretation (rulebook C.4, D.7).
	if (match.unit.id === 'food_calorie') {
		notes.push("interpreting 'Calorie' as kcal (dietary Calorie = kilocalorie)");
	}
	return notes.length ? notes : undefined;
}

function ok(query: ParsedQuery): ParseResult {
	return { ok: true, query };
}

function err(error: ParseError): ParseResult {
	return { ok: false, error };
}
