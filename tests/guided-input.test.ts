import { expect, it } from 'vitest';
import { defaultState, guidedIssue } from '#lib/ui/guided.js';

it.each([
	['units', 'amount', '', 'Enter an amount.'],
	['fuel', 'amount', '1.2.3', 'Enter a valid amount, e.g. 1.5.'],
	['electricity', 'amount', ' ', 'Enter an amount.'],
	['power', 'amount', '', 'Enter a power value.'],
	['power', 'durationAmount', '', 'Enter a duration.'],
	['power', 'durationAmount', '1 h at 2 EUR/kW', 'Enter a valid duration, e.g. 1.5.'],
	['cost', 'price', '', 'Enter a price.'],
	['cost', 'price', 'abc', 'Enter a valid price, e.g. 1.5.']
] as const)('identifies the first invalid %s field %s (%s)', (task, field, value, message) => {
	expect(guidedIssue({ ...defaultState(task), [field]: value })).toEqual({ field, message });
});

it('asks for missing fields in tab order and ignores unused fields', () => {
	const cost = { ...defaultState('cost'), amount: '', price: '' };
	expect(guidedIssue(cost)?.field).toBe('amount');
	expect(guidedIssue({ ...cost, amount: '0' })?.field).toBe('price');
	expect(guidedIssue({ ...cost, amount: '1,5', price: '0' })).toBeUndefined();
	expect(guidedIssue({ ...defaultState('power'), durationAmount: '1e2' })).toBeUndefined();
});
