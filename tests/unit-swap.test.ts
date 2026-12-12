import { expect, it } from 'vitest';
import { getConverter, loadDataBundle } from '#lib/index.js';
import {
	canChooseTarget,
	composeQuery,
	defaultState,
	swapUnits,
	unitDimensions
} from '#lib/ui/guided.js';

const { units, fuels } = loadDataBundle();
const converter = getConverter();

it('swaps every compatible pair without changing the typed number or losing unit identity', () => {
	const offered = units.filter((u) => unitDimensions('units').includes(u.dimension));
	for (const from of offered) {
		for (const to of offered.filter((u) => canChooseTarget('units', from, u))) {
			const form = { ...defaultState('units'), amount: '1,25', unitId: from.id, targetId: to.id };
			const reversed = swapUnits(form);
			expect(reversed).toMatchObject({ unitId: to.id, targetId: from.id, amount: '1,25' });
			expect(swapUnits(reversed)).toEqual(form);
			const text = composeQuery(reversed, units, fuels);
			expect(converter.parse(text ?? '')).toMatchObject({
				ok: true,
				query: { value: '1.25', unit_id: to.id, target_unit_id: from.id }
			});
		}
	}
});

it('leaves all-units and fuel selections alone', () => {
	const all = defaultState('units');
	const fuel = { ...defaultState('fuel'), targetId: 'kilogram' };
	expect(swapUnits(all)).toEqual(all);
	expect(swapUnits(fuel)).toEqual(fuel);
});
