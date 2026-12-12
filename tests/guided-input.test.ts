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

it.each([
	['power', 'durationAmount', '-1'],
	['power', 'durationAmount', '1e31'],
	['fuel', 'amount', '1e-31'],
	['cost', 'price', '-0.1'],
	['cost', 'price', '1e-2'],
	['cost', 'price', '1 2'],
	['units', 'amount', '1  2'],
	['power', 'durationAmount', '5.'],
	['cost', 'price', '5,'],
	['units', 'amount', '1,2.3'],
	['units', 'amount', '0x10']
] as const)('keeps an unsupported %s field %s (%s) editable', (task, field, value) => {
	expect(guidedIssue({ ...defaultState(task), [field]: value })?.field).toBe(field);
});

it.each(['1 000', '1 000,25', '1,000.25', '1.000,25', '+1e3', '0'])(
	'allows duration %s',
	(durationAmount) => {
		expect(guidedIssue({ ...defaultState('power'), durationAmount })).toBeUndefined();
	}
);

it.each(['1  000', '1   000,25', '1\u00a0 000'])('accepts grouped input %s', (value) => {
	expect(
		guidedIssue({ ...defaultState('power'), amount: value, durationAmount: value })
	).toBeUndefined();
	expect(guidedIssue({ ...defaultState('cost'), price: value })).toBeUndefined();
});

it.each(['5.', '5,'])('accepts a trailing separator on a leading amount %s', (amount) => {
	expect(guidedIssue({ ...defaultState('units'), amount })).toBeUndefined();
});
