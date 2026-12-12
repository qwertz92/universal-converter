import { afterEach, expect, it, vi } from 'vitest';
import { beginCopy, cancelPendingCopy, copyText } from '#lib/ui/clipboard.js';

afterEach(() => vi.unstubAllGlobals());

it('invalidates a pending copy on a new result even if the number is unchanged', async () => {
	const querySelector = vi.fn();
	vi.stubGlobal('document', { querySelector, createElement: () => ({}) });
	vi.stubGlobal('navigator', {
		clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) }
	});
	const current = beginCopy();
	const pending = copyText('5000', current);
	cancelPendingCopy();
	expect(await pending).toBe(false);
	expect(current()).toBe(false);
	expect(querySelector).not.toHaveBeenCalled();
});

it('lets only the latest copy fall back', () => {
	const first = beginCopy();
	const next = beginCopy();
	expect(first()).toBe(false);
	expect(next()).toBe(true);
});

it.each(['success', 'denied', 'throws'])(
	'cleans up after a legacy copy that returns %s',
	async (outcome) => {
		const field = { value: '', style: {}, setAttribute: vi.fn(), select: vi.fn(), remove: vi.fn() };
		const trigger = { focus: vi.fn() };
		vi.stubGlobal('navigator', {
			clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) }
		});
		vi.stubGlobal('document', {
			querySelector: () => trigger,
			body: { appendChild: vi.fn() },
			createElement: () => field,
			execCommand: () => {
				if (outcome === 'throws') throw new Error('unavailable');
				return outcome === 'success';
			}
		});
		expect(await copyText('3.6 MJ')).toBe(outcome === 'success');
		expect(field.value).toBe('3.6 MJ');
		expect(field.remove).toHaveBeenCalledOnce();
		expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
	}
);

it('does not try the legacy clipboard after an edit supersedes the request', async () => {
	const querySelector = vi.fn();
	vi.stubGlobal('document', { querySelector, createElement: () => ({}) });
	vi.stubGlobal('navigator', {
		clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) }
	});
	const stillCurrent = vi.fn(() => false);
	expect(await copyText('previous value', stillCurrent)).toBe(false);
	expect(stillCurrent).toHaveBeenCalled();
	expect(querySelector).not.toHaveBeenCalled();
});
