<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import {
		CONSENT_KEY,
		isAnalyticsOrigin,
		readConsent,
		startBeacon,
		stopBeacon,
		writeConsent,
		type AnalyticsConsent
	} from '#lib/ui/analytics-consent.js';

	let available = $state(false);
	let consent = $state<AnalyticsConsent>();
	let storageBlocked = $state(false);
	let stoppedForError = false;
	let beacon: HTMLScriptElement | undefined;

	function stop(reload: boolean): void {
		if (!beacon) return;
		stopBeacon(beacon);
		beacon = undefined;
		if (reload) window.location.reload();
	}

	function syncConsent(): void {
		if (!available || storageBlocked) return;
		consent = readConsent();
		if (consent === 'allowed') {
			if (!beacon && !stoppedForError && page.status === 200) beacon = startBeacon();
		} else {
			stop(true);
		}
	}

	function choose(choice: AnalyticsConsent): void {
		if (!available) return;
		storageBlocked = !writeConsent(choice);
		if (storageBlocked) {
			consent = undefined;
			stop(false);
			return;
		}
		syncConsent();
	}

	function onStorage(event: StorageEvent): void {
		if (event.key === CONSENT_KEY || event.key === null) syncConsent();
	}

	afterNavigate(() => {
		if (page.status !== 200) {
			stoppedForError = true;
			stop(false);
		}
	});

	onMount(() => {
		available = isAnalyticsOrigin(window.location.origin);
		if (!available) return;
		syncConsent();
		window.addEventListener('storage', onStorage);
		window.addEventListener('pageshow', syncConsent);
		// Check before the beacon's document listener can send on hide, even if a
		// background tab has not yet handled the storage event.
		document.addEventListener('visibilitychange', syncConsent, true);
		return () => {
			window.removeEventListener('storage', onStorage);
			window.removeEventListener('pageshow', syncConsent);
			document.removeEventListener('visibilitychange', syncConsent, true);
			stop(false);
		};
	});

	const choiceClass =
		'min-h-11 rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-[var(--surface-2)]';
</script>

<details id="privacy" class="group mt-4 border-t pt-2" style="border-color:var(--border)">
	<summary class="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
		<span class="mr-2 group-open:rotate-90" aria-hidden="true">▸</span> Privacy &amp; analytics
	</summary>
	<div class="mb-2 max-w-3xl space-y-3 text-sm leading-relaxed" style="color:var(--text-muted)">
		{#if available}
			<p>
				Help Thomas Farfeleder understand page loads and performance with optional Cloudflare Web
				Analytics. The converter works with either choice.
			</p>
			<div class="inline-grid max-w-full grid-cols-2 gap-2">
				<button
					type="button"
					class={choiceClass}
					style="border-color:var(--border-strong)"
					aria-pressed={consent === 'allowed'}
					onclick={() => choose('allowed')}
				>
					Allow analytics
				</button>
				<button
					type="button"
					class={choiceClass}
					style="border-color:var(--border-strong)"
					aria-pressed={consent === 'declined'}
					onclick={() => choose('declined')}
				>
					Turn analytics off
				</button>
			</div>
			<p role="status">
				{#if storageBlocked}
					Analytics is off on this page. Your browser blocked saving the choice. You can remove a
					previous choice by clearing this site's saved data.
				{:else if consent === 'allowed'}
					Analytics allowed. You can change your choice here at any time.
				{:else}
					Analytics off.
				{/if}
			</p>
		{/if}
		<p>
			Thomas Farfeleder operates Universal Converter. Cloudflare hosts and protects the site and
			processes the network information needed to serve requests, including IP addresses. The
			operator has a legitimate interest in delivering and securing the site. The browser stores
			your theme, conversion history and saved conversions locally. A shared link includes the
			conversion text in the URL. Opening or reloading it sends that URL to the hosting service.
		</p>
		<p>
			With consent, Cloudflare receives the page path, referring origin when available, browser and
			device information, and performance timings. The optional reports omit conversion text and URL
			query strings. Cloudflare says its analytics service discards the IP address after receiving
			the request. Cloudflare may process data in another country. It documents seven days of
			unsampled data and a six-month reporting window.
			<a
				href="https://developers.cloudflare.com/speed/observatory/rum-beacon/"
				rel="external noreferrer"
				class="underline"
			>
				What Cloudflare measures
			</a>
			·
			<a
				href="https://www.cloudflare.com/privacypolicy/"
				rel="external noreferrer"
				class="underline"
			>
				Cloudflare privacy policy
			</a>
			·
			<a
				href="https://www.cloudflare.com/cloudflare-customer-dpa/"
				rel="external noreferrer"
				class="underline"
			>
				International transfer safeguards
			</a>.
		</p>
		<p>
			Your analytics choice is stored in this browser for each site address until you change it or
			clear the site's data. To withdraw consent, choose “Turn analytics off”. A tab running
			measurements reloads when the saved choice is withdrawn. Withdrawal affects future
			measurement.
		</p>
		<p>
			<a href="mailto:privacy@universal-converter.org" rel="noreferrer" class="underline">
				Contact Thomas Farfeleder
			</a>
			about privacy, access, correction, deletion, restriction, portability or objection where applicable.
			You may lodge a complaint with your local authority or the
			<a
				href="https://dsb.gv.at/eingabe-an-die-dsb/beschwerde"
				rel="external noreferrer"
				class="underline"
			>
				Austrian Data Protection Authority
			</a>.
		</p>
	</div>
</details>
