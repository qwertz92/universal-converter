import { describe, expect, it } from 'vitest';
import { LEARN_BODIES } from '#lib/content/learn-bodies.js';
import { LEARN_BY_SLUG } from '#lib/content/learn.js';
import { getConverter, loadDataBundle } from '#lib/index.js';
import {
	buildExactCaseRedirects,
	buildExactSymbolMap,
	buildUnitSlugRedirects,
	resolveUnitSlug
} from '#lib/ui/unit-slugs.js';

const converter = getConverter();
const { units } = loadDataBundle();

function convert(query: string) {
	const result = converter.convertText(query);
	if ('error' in result) throw new Error(result.error.message);
	return result;
}

const variants = [
	{
		id: 'therm',
		joules: '105505585.262',
		aliases: ['therm', 'therms', 'IT therm', 'therm (IT)', 'therm-it', 'therm_it']
	},
	{
		id: 'us_therm',
		joules: '105480400',
		aliases: [
			'US therm',
			'US therms',
			'U.S. therm',
			'U.S. therms',
			'therm (US)',
			'therm (U.S.)',
			'therm US',
			'therm-us',
			'therm_us',
			'us-therm',
			'us_therm'
		]
	},
	{
		id: 'ec_therm',
		joules: '105506000',
		aliases: [
			'EC therm',
			'EC therms',
			'EU therm',
			'EU therms',
			'therm (EC)',
			'therm EC',
			'European Community therm',
			'therm-ec',
			'therm_ec',
			'ec-therm',
			'ec_therm'
		]
	}
];

for (const { id, joules, aliases } of variants) {
	describe(id, () => {
		it.each(aliases)('uses the right definition for "%s" in either position', (alias) => {
			const forward = convert(`1 ${alias} to J`);
			const target = forward.groups.flatMap((group) => group.results).find((row) => row.is_target);
			expect(forward.input.unit_id).toBe(id);
			expect(target?.raw).toBe(joules);
			expect(target?.exactness).toBe('standard_definition');
			expect(target?.source_refs).toContain('nist-sp811');

			const inverse = convert(`${joules} J to ${alias}`);
			const back = inverse.groups.flatMap((group) => group.results).find((row) => row.is_target);
			expect(inverse.target?.unit_id).toBe(id);
			expect(Number(back?.raw)).toBeCloseTo(1, 12);
		});
	});
}

describe('therm links', () => {
	const stable = buildUnitSlugRedirects(units);
	const exact = buildExactSymbolMap(units);
	const server = buildExactCaseRedirects(units);
	const ids = new Set(units.map((unit) => unit.id));

	it.each([
		['therm', 'therm'],
		['therm-it', 'therm'],
		['therm_it', 'therm'],
		['us_therm', 'us_therm'],
		['us-therm', 'us_therm'],
		['therm-us', 'us_therm'],
		['therm_us', 'us_therm'],
		['ec_therm', 'ec_therm'],
		['ec-therm', 'ec_therm'],
		['therm-ec', 'ec_therm'],
		['therm_ec', 'ec_therm']
	])('opens the right unit page for /units/%s', (slug, id) => {
		expect(resolveUnitSlug(slug, ids, stable, exact)).toBe(id);
		expect(ids.has(slug) ? slug : (stable.get(slug) ?? server.get(slug))).toBe(id);
	});

	it('opens each article link with a resolved kWh target and the intended factor', () => {
		const slug = 'what-is-a-therm';
		const article = LEARN_BODIES.get(slug) ?? '';
		const links = [...article.matchAll(/href="(\/convert\?q=[^"]+)"/g)];
		expect(links).toHaveLength(3);
		expect(LEARN_BY_SLUG.get(slug)?.example).toBe('1 therm to kWh');
		for (const [index, [, href]] of links.entries()) {
			const query = new URL(href, 'http://localhost').searchParams.get('q');
			const out = convert(query ?? '');
			const answer = out.groups.flatMap((group) => group.results).find((row) => row.is_target);
			expect(out.input.unit_id).toBe(variants[index].id);
			expect(out.target).toMatchObject({ unit_id: 'kilowatt_hour', resolved: true });
			const joules = Number(variants[index].joules);
			expect(Number(answer?.raw)).toBeCloseTo(joules / 3600000, 10);
			expect(article).toContain(`<code>${joules / 1000000} MJ</code>`);
			expect(article).toContain(`about ${(joules / 3600000).toFixed(4)} kWh`);
		}
	});
});
