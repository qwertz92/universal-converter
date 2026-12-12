/**
 * Pure request handler behind `GET /api/convert` (roadmap 0.2: public API
 * draft). Framework-independent — it consumes a `URL` and returns a plain
 * `{ status, body, headers }` object, so it is unit-testable without SvelteKit
 * and runs unchanged in the Cloudflare Workers runtime (Web APIs only).
 *
 * Contract (DRAFT — may change until 1.0):
 *   GET /api/convert?q=1+L+diesel[&basis=lhv|hhv][&region=UK&year=2025][&sigfigs=6]
 *   → 200 { api_version, exactness_note, result: ConversionResultSet }
 *   → 400 { api_version, error: { kind, message, … } } for missing/invalid
 *     parameters and parse failures (the ParseError is passed through verbatim).
 *
 * Successful responses depend on the query and the deployed catalog. Browser
 * clients on any origin can read the public response and version headers.
 */

import { getConverter } from '#lib/index.js';
import type { ConversionResultSet, EngineOptions, ParseError } from '#lib/conversion/types.js';
import { APP_VERSION } from '#lib/version.js';

/** Bumped when the response shape changes; mirrors the app version line. */
export const API_VERSION = '0.6-draft';

const EXACTNESS_NOTE =
	'Every result carries an `exactness` level (exact | standard_definition | source_based | ' +
	'estimated | region_year_specific | user_assumption | context_required | unsupported) and ' +
	'non-exact results carry source_refs. Treat `value` as display text; `raw` is the ' +
	'decimal string before display rounding. Repeating decimals use finite working precision. This API is a draft and may change before 1.0.';

/** The body of a 200 response: the result, plus how to read it. */
export interface ConvertSuccessBody {
	api_version: string;
	exactness_note: string;
	result: ConversionResultSet;
}

/**
 * A request this handler rejected before the engine ever saw it. The other half
 * of the 400s are `ParseError`s, which come back from the converter and are
 * passed through verbatim — the two are told apart by `kind`.
 */
export interface RequestError {
	kind: 'missing_query' | 'invalid_parameter';
	message: string;
}

/** The body of a 400 response. */
export interface ConvertErrorBody {
	api_version: string;
	error: RequestError | ParseError;
}

/** Either response body. `result` on one, `error` on the other, tells them apart. */
export type ConvertResponseBody = ConvertSuccessBody | ConvertErrorBody;

export interface EndpointResult {
	status: number;
	body: ConvertResponseBody;
	headers: Record<string, string>;
}

const BASE_HEADERS = {
	'content-type': 'application/json; charset=utf-8',
	'access-control-allow-origin': '*',
	'access-control-expose-headers': 'x-api-version, x-catalog-version',
	'x-api-version': API_VERSION,
	'x-content-type-options': 'nosniff'
} satisfies Record<string, string>;

function ok(body: ConvertSuccessBody): EndpointResult {
	return {
		status: 200,
		body,
		headers: {
			...BASE_HEADERS,
			// Revalidate after five minutes so catalog corrections reach repeat callers.
			'cache-control': 'public, max-age=300, must-revalidate',
			'x-catalog-version': APP_VERSION
		}
	};
}

function badRequest(error: RequestError | ParseError): EndpointResult {
	return {
		status: 400,
		body: { api_version: API_VERSION, error },
		headers: { ...BASE_HEADERS, 'cache-control': 'no-store' }
	};
}

/** Handle a convert request. Pure; never throws on user input. */
export function handleConvertRequest(url: URL): EndpointResult {
	for (const name of ['q', 'basis', 'region', 'year', 'sigfigs']) {
		if (url.searchParams.getAll(name).length > 1) {
			return badRequest({ kind: 'invalid_parameter', message: `Supply "${name}" only once.` });
		}
	}
	const q = url.searchParams.get('q');
	if (q === null || q.trim() === '') {
		return badRequest({
			kind: 'missing_query',
			message:
				'Missing ?q= parameter. Example: /api/convert?q=1+L+diesel — optional: ' +
				'&basis=lhv|hhv, &region=UK&year=2025 (grid electricity), &sigfigs=1..12.'
		});
	}

	const options: EngineOptions = {};

	const basisRaw = url.searchParams.get('basis');
	if (basisRaw !== null) {
		if (basisRaw !== 'lhv' && basisRaw !== 'hhv') {
			return badRequest({
				kind: 'invalid_parameter',
				message: `Invalid basis "${basisRaw}" — use "lhv" (default) or "hhv".`
			});
		}
		options.basis = basisRaw;
	}

	const region = url.searchParams.get('region')?.trim() ?? null;
	const yearRaw = url.searchParams.get('year');
	if ((region === null) !== (yearRaw === null)) {
		return badRequest({
			kind: 'invalid_parameter',
			message: 'region and year must be supplied together (e.g. &region=UK&year=2025).'
		});
	}
	if (region !== null && yearRaw !== null) {
		if (!region)
			return badRequest({ kind: 'invalid_parameter', message: 'Supply a non-empty grid region.' });
		const year = Number.parseInt(yearRaw, 10);
		if (!Number.isSafeInteger(year) || year <= 0 || String(year) !== yearRaw.trim()) {
			return badRequest({
				kind: 'invalid_parameter',
				message: `Invalid year "${yearRaw}" — use a positive integer year, e.g. 2025.`
			});
		}
		options.region = region;
		options.year = year;
	}

	const sigfigsRaw = url.searchParams.get('sigfigs');
	if (sigfigsRaw !== null) {
		const sigfigsText = sigfigsRaw.trim();
		const sigfigs = Number(sigfigsText);
		if (!/^\d+$/.test(sigfigsText) || sigfigs < 1 || sigfigs > 12) {
			return badRequest({
				kind: 'invalid_parameter',
				message: `Invalid sigfigs "${sigfigsRaw}" — use an integer 1..12.`
			});
		}
		options.maxSigFigs = sigfigs;
	}

	const out = getConverter().convertText(q, options);
	if ('error' in out) {
		return badRequest(out.error);
	}
	return ok({ api_version: API_VERSION, exactness_note: EXACTNESS_NOTE, result: out });
}
