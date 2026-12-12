import { expect, it } from 'vitest';
import { getConverter } from '#lib/index.js';
import type { EngineOptions } from '#lib/conversion/types.js';

function power(q: string, options?: EngineOptions) {
	const out = getConverter().convertText(q, options);
	if ('error' in out) throw new Error(out.error.message);
	return out.groups.find((g) => g.key === 'power')?.results[0];
}

it.each([
	['6 kWh to kW for 3 h', '2'],
	['6 kWh over 90 min to W', '4000'],
	['-3.6 MJ to MW for 1 s', '-3.6'],
	['0 kWh to mW for 1 h', '0'],
	['1 Wh for 1 h', '0.001']
])('calculates average power from %s', (q, raw) => {
	expect(power(q)).toMatchObject({ raw, exactness: 'exact' });
});

it('asks for the missing duration only when power is requested', () => {
	expect(power('6 kWh to kW')).toMatchObject({
		raw: null,
		exactness: 'context_required',
		missing: ['time'],
		is_target: true
	});
	expect(power('6 kWh')).toBeUndefined();
});

it('never divides by a zero duration', () => {
	expect(power('6 kWh to kW for 0 h')).toMatchObject({
		raw: null,
		exactness: 'unsupported',
		is_target: true
	});
});

it('retains conventions and uses an explicit duration ahead of options', () => {
	const result = power('8766 kWh to kW for 1 year', {
		time: { value: '2', unit_id: 'hour', dimension: 'time' }
	});
	expect(result).toMatchObject({ raw: '1', exactness: 'standard_definition', is_target: true });
	expect(result?.source_refs.length).toBeGreaterThan(0);
});

it.each([
	'6 kWh to kW for 3 h',
	'2 kW to kWh for 3 h',
	'6 kWh to MJ over 3 h',
	'5 kW to W for 3 h'
])('echoes the duration alongside a time-dependent answer for %s', (text) => {
	const out = getConverter().convertText(text);
	if ('error' in out) throw new Error(out.error.message);
	expect(out.input.duration).toBe('3 h');
});
