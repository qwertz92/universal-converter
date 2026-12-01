import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	BEACON_URL,
	CONSENT_KEY,
	BEACON_OPTIONS,
	isAnalyticsOrigin,
	isOriginReferrer,
	readConsent,
	writeConsent
} from '#lib/ui/analytics-consent.js';

describe('analytics consent', () => {
	it.each(['https://universal-converter.org', 'https://www.universal-converter.org'])(
		'permits only the HTTPS production origin %s',
		(origin) => {
			expect(isAnalyticsOrigin(origin)).toBe(true);
		}
	);

	it('permits only the official manual beacon and collector paths in the deployed policy', () => {
		const headers = readFileSync('_headers', 'utf8');
		expect(BEACON_URL).toBe('https://static.cloudflareinsights.com/beacon.min.js');
		expect(BEACON_OPTIONS).toEqual({
			token: 'b6d8e5eb1d894ac496700a0af0696e1a',
			spa: false
		});
		expect(headers).toContain(`script-src 'self' 'unsafe-inline' ${BEACON_URL};`);
		expect(headers).toContain("connect-src 'self' https://cloudflareinsights.com/cdn-cgi/rum;");
	});

	it.each([
		'http://universal-converter.org',
		'https://universal-converter.org:8443',
		'https://preview.universal-converter.org',
		'https://universal-converter.pages.dev',
		'http://localhost:5173'
	])('excludes %s', (origin) => {
		expect(isAnalyticsOrigin(origin)).toBe(false);
	});

	it.each(['', 'https://example.net/', 'https://example.net'])(
		'allows an empty or origin-only referrer %s',
		(referrer) => {
			expect(isOriginReferrer(referrer)).toBe(true);
		}
	);

	it.each([
		'https://example.net/someone-private',
		'https://example.net/?q=private',
		'https://example.net/#private',
		'https://private:secret@example.net/',
		'invalid'
	])('excludes a referrer carrying more than its origin %s', (referrer) => {
		expect(isOriginReferrer(referrer)).toBe(false);
	});

	it('requires the current key and an explicit recognized preference', () => {
		const entries = new Map<string, string>();
		const store = {
			getItem: (key: string) => entries.get(key) ?? null,
			setItem: (key: string, value: string) => {
				entries.set(key, value);
			},
			removeItem: (key: string) => {
				entries.delete(key);
			}
		};
		expect(readConsent(store)).toBeUndefined();
		entries.set(CONSENT_KEY, 'true');
		expect(readConsent(store)).toBeUndefined();
		expect(writeConsent('allowed', store)).toBe(true);
		expect(readConsent(store)).toBe('allowed');
		expect(writeConsent('declined', store)).toBe(true);
		expect(readConsent(store)).toBe('declined');
	});

	it('fails closed when storage cannot be read or written', () => {
		const blocked = {
			getItem() {
				throw new Error('Blocked');
			},
			setItem() {
				throw new Error('Blocked');
			},
			removeItem() {
				throw new Error('Blocked');
			}
		};
		expect(readConsent(blocked)).toBeUndefined();
		expect(writeConsent('allowed', blocked)).toBe(false);
		expect(writeConsent('declined', blocked)).toBe(false);
	});

	it('removes a previous opt-in if the browser refuses to save a refusal', () => {
		let value: string | null = 'allowed';
		const store = {
			getItem: () => value,
			setItem() {
				throw new Error('Quota');
			},
			removeItem() {
				value = null;
			}
		};
		expect(writeConsent('declined', store)).toBe(true);
		expect(readConsent(store)).toBeUndefined();
	});
});
