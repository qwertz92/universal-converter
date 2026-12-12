/**
 * /api/convert endpoint handler (roadmap 0.2: public API draft). Tests the
 * framework-independent handler directly — the SvelteKit +server.ts wrapper
 * only stringifies the returned body into a Response.
 */

import { describe, expect, it } from 'vitest';
import { handleConvertRequest, API_VERSION } from '#lib/api/convert-endpoint.js';
import type {
	ConvertErrorBody,
	ConvertSuccessBody,
	EndpointResult
} from '#lib/api/convert-endpoint.js';
import { APP_VERSION } from '#lib/version.js';

function req(query: string) {
	return handleConvertRequest(new URL(`https://example.org/api/convert${query}`));
}

/**
 * The 200 body. Narrows rather than asserts, so a test that provokes an error
 * response by accident says so, instead of failing later on a missing property.
 */
function successBody(res: EndpointResult): ConvertSuccessBody {
	if (!('result' in res.body)) {
		throw new Error(`expected a success body, got ${JSON.stringify(res.body)}`);
	}
	return res.body;
}

/** The 400 body, for the same reason in the other direction. */
function errorBody(res: EndpointResult): ConvertErrorBody {
	if (!('error' in res.body)) {
		throw new Error(`expected an error body, got ${JSON.stringify(res.body)}`);
	}
	return res.body;
}

describe('GET /api/convert — success shape', () => {
	it('?q=1 kWh → 200 with a JSON-round-trippable ConversionResultSet', () => {
		const res = req('?q=1+kWh');
		expect(res.status).toBe(200);
		const body = successBody(res);
		expect(body.api_version).toBe(API_VERSION);
		const energy = body.result.groups.find((g) => g.key === 'energy');
		const mj = energy?.results.find((r) => r.unit_id === 'megajoule');
		expect(mj?.raw).toBe('3.6');
		expect(mj?.exactness).toBe('exact');
		// The whole payload must survive JSON serialization unchanged (no
		// Decimals, functions, or class instances anywhere in the tree).
		expect(JSON.parse(JSON.stringify(body))).toEqual(body);
	});

	it('identifies the response format on both successful and rejected requests', () => {
		for (const query of ['?q=6+kWh+to+kW+for+3+h', '?q=1+kWh&q=2+kWh']) {
			const res = req(query);
			expect(res.headers['x-api-version']).toBe('0.6-draft');
			expect(res.body.api_version).toBe('0.6-draft');
		}
	});

	it('?q=1 L diesel → sourced fuel pipeline results with source_refs', () => {
		const res = req('?q=1+L+diesel');
		expect(res.status).toBe(200);
		const body = successBody(res);
		const mass = body.result.groups.find((g) => g.key === 'mass');
		expect(mass?.results.some((r) => r.exactness === 'source_based')).toBe(true);
		expect(body.result.source_refs.length).toBeGreaterThan(0);
	});

	it('electricity + region/year flows through to a region_year_specific mass', () => {
		const res = req('?q=1+kWh+electricity&region=UK&year=2025');
		expect(res.status).toBe(200);
		const body = successBody(res);
		const emissions = body.result.groups
			.flatMap((g) => g.results)
			.find((r) => r.category === 'emissions');
		expect(emissions?.exactness).toBe('region_year_specific');
		expect(emissions?.raw).toBe('0.177');
	});

	it('?basis=hhv is honoured (diesel energy differs from LHV default)', () => {
		const lhv = successBody(req('?q=1+L+diesel'));
		const hhv = successBody(req('?q=1+L+diesel&basis=hhv'));
		const firstEnergy = (body: ConvertSuccessBody) =>
			body.result.groups.find((g) => g.key === 'energy')?.results[0]?.raw;
		expect(firstEnergy(lhv)).not.toBe(firstEnergy(hhv));
	});

	it('200 responses carry CORS, cache and version headers', () => {
		const res = req('?q=1+kWh');
		expect(res.headers['access-control-allow-origin']).toBe('*');
		expect(res.headers['cache-control']).toContain('public');
		expect(res.headers['x-api-version']).toBe(API_VERSION);
		expect(res.headers['access-control-expose-headers']).toBe('x-api-version, x-catalog-version');
		expect(res.headers['x-content-type-options']).toBe('nosniff');
	});
});

describe('GET /api/convert — error handling', () => {
	it('missing q → 400 missing_query with usage help, no-store', () => {
		const res = req('');
		expect(res.status).toBe(400);
		const body = errorBody(res);
		expect(body.error.kind).toBe('missing_query');
		expect(body.error.message).toContain('/api/convert?q=');
		expect(res.headers['cache-control']).toBe('no-store');
		expect(res.headers['access-control-expose-headers']).toBe('x-api-version, x-catalog-version');
		expect(res.headers['x-content-type-options']).toBe('nosniff');
	});

	it('unknown unit → 400 with the parser error passed through', () => {
		const res = req('?q=1+flurbs');
		expect(res.status).toBe(400);
		const body = errorBody(res);
		expect(body.error.kind).toBe('unknown_unit');
	});

	it('invalid basis → 400', () => {
		expect(req('?q=1+kWh&basis=net').status).toBe(400);
	});

	it('region without year (and vice versa) → 400', () => {
		expect(req('?q=1+kWh+electricity&region=UK').status).toBe(400);
		expect(req('?q=1+kWh+electricity&year=2025').status).toBe(400);
	});

	it('non-integer year or out-of-range sigfigs → 400', () => {
		expect(req('?q=1+kWh+electricity&region=UK&year=soon').status).toBe(400);
		expect(req('?q=1+kWh&sigfigs=0').status).toBe(400);
		expect(req('?q=1+kWh&sigfigs=13').status).toBe(400);
	});

	it.each(['1.5', '2e1', '6digits'])('non-integer sigfigs %s → 400', (sigfigs) => {
		const res = req(`?q=1+kWh&sigfigs=${sigfigs}`);
		expect(res.status).toBe(400);
		expect(errorBody(res).error.kind).toBe('invalid_parameter');
	});

	it('an unmatched region/year is NOT an HTTP error — it is a context_required result', () => {
		const res = req('?q=1+kWh+electricity&region=Atlantis&year=2020');
		expect(res.status).toBe(200);
		const body = successBody(res);
		const emissions = body.result.groups
			.flatMap((g) => g.results)
			.find((r) => r.category === 'emissions');
		expect(emissions?.exactness).toBe('context_required');
	});
});

describe('a corrected number reaches people who already asked', () => {
	// A flat 24-hour cache meant a correction reached nobody who had already run
	// the query. v0.3.3-v0.3.6 fixed CNG (218x low), heizöl (15% high) and coal
	// (21% low) — each of those wrong answers would have been served for another
	// day to exactly the people who had seen it.
	it('caches briefly and revalidates, rather than for a day', () => {
		const res = handleConvertRequest(new URL('http://x/api/convert?q=1+kWh'));
		const cc = res.headers?.['cache-control'] ?? '';
		expect(cc).toMatch(/max-age=(\d+)/);
		const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1]);
		expect(maxAge).toBeLessThanOrEqual(600);
		expect(cc).toContain('must-revalidate');
		expect(cc).not.toContain('stale-while-revalidate');
	});

	it('says which catalog version produced the answer', () => {
		const res = handleConvertRequest(new URL('http://x/api/convert?q=1+kWh'));
		expect(res.headers?.['x-catalog-version']).toBe(APP_VERSION);
	});
});

describe('single-valued query parameters', () => {
	it.each(['q=2+kWh', 'basis=lhv&basis=hhv', 'region=US', 'year=2024', 'sigfigs=3&sigfigs=4'])(
		'rejects repeated %s',
		(extra) => {
			const out = req('?q=1+kWh+electricity&region=UK&year=2025&' + extra);
			expect(out.status).toBe(400);
			expect(errorBody(out).error.kind).toBe('invalid_parameter');
			expect(out.headers['cache-control']).toBe('no-store');
		}
	);
	it.each(['region=&year=2025', 'region=++&year=2025', 'region=UK&year=9007199254740992'])(
		'refuses invalid context %s',
		(context) => {
			expect(req('?q=1+kWh+electricity&' + context).status).toBe(400);
		}
	);
});
