export type AnalyticsConsent = 'allowed' | 'declined';

export const CONSENT_KEY = 'uc-analytics-consent-v1';
export const BEACON_URL = 'https://static.cloudflareinsights.com/beacon.min.js';
const SITE_TOKEN = 'b6d8e5eb1d894ac496700a0af0696e1a';

type ConsentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): ConsentStorage | undefined {
	try {
		return globalThis.window?.localStorage;
	} catch {
		return undefined;
	}
}

export function readConsent(storage = browserStorage()): AnalyticsConsent | undefined {
	try {
		const value = storage?.getItem(CONSENT_KEY);
		if (value === 'allowed' || value === 'declined') return value;
	} catch {
		// Analytics stays off when the browser blocks storage.
	}
	return undefined;
}

export function writeConsent(choice: AnalyticsConsent, storage = browserStorage()): boolean {
	if (!storage) return false;
	try {
		storage.setItem(CONSENT_KEY, choice);
		return readConsent(storage) === choice;
	} catch {
		// If storage is full, deleting an old opt-in can still make withdrawal stick.
		if (choice === 'declined') {
			try {
				storage.removeItem(CONSENT_KEY);
				return storage.getItem(CONSENT_KEY) === null;
			} catch {
				return false;
			}
		}
		return false;
	}
}

export function isAnalyticsOrigin(origin: string): boolean {
	return (
		origin === 'https://universal-converter.org' || origin === 'https://www.universal-converter.org'
	);
}

/** The beacon retains the referring URL's path in its payload. Accept only the origin. */
export function isOriginReferrer(referrer: string): boolean {
	if (!referrer) return true;
	try {
		const url = new URL(referrer);
		return referrer === url.origin || referrer === `${url.origin}/`;
	} catch {
		return false;
	}
}

export function beaconOptions(origin: string) {
	return {
		token: SITE_TOKEN,
		// The beacon sees SPA destinations before SvelteKit knows whether they exist.
		spa: false,
		send: { to: `${origin}/cdn-cgi/rum` }
	};
}

export function startBeacon(): HTMLScriptElement | undefined {
	const { origin } = window.location;
	if (!isAnalyticsOrigin(origin) || !isOriginReferrer(document.referrer)) return undefined;
	const script = document.createElement('script');
	script.type = 'module';
	script.src = BEACON_URL;
	script.referrerPolicy = 'no-referrer';
	script.dataset.cfBeacon = JSON.stringify(beaconOptions(origin));
	document.head.appendChild(script);
	return script;
}

export function stopBeacon(script: HTMLScriptElement): void {
	// Cloudflare checks this before sending, including during visibilitychange.
	// Removing the tag on its own does not remove its installed observers.
	Reflect.deleteProperty(window, '__cfBeacon');
	script.remove();
}
