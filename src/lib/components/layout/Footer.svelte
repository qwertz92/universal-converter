<script lang="ts">
	/** Site footer: honest versioned positioning, section links, OGL attribution
	 *  (docs/sources.md: DESNZ-derived figures require the standard OGL line). */
	import { resolve } from '$app/paths';
	import { APP_VERSION } from '#lib/version.js';
	import PrivacySettings from './PrivacySettings.svelte';
	const cols = [
		{
			title: 'Convert',
			links: [
				{ href: '/convert', label: 'Converter' },
				{ href: '/units', label: 'Unit index' },
				{ href: '/fuels', label: 'Fuel catalog' }
			]
		},
		{
			title: 'Understand',
			links: [
				{ href: '/learn', label: 'Learn' },
				{ href: '/methodology', label: 'Methodology' },
				{ href: '/sources', label: 'Sources' }
			]
		},
		{
			title: 'Project',
			links: [
				{ href: '/about', label: 'About' },
				// Deep-links the legend section rather than repeating the bare
				// /methodology link that already sits in the column to the left.
				{ href: '/methodology#exactness-levels', label: 'Exactness levels' }
			]
		}
	] as const;
	const year = new Date().getFullYear();
</script>

<footer class="mt-20 border-t" style="border-color:var(--border)">
	<div class="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-12">
		<!-- Two link columns side by side on a phone: one column of three stacked
		     groups made the footer 900px tall. The brand blurb spans both. -->
		<div class="grid grid-cols-2 gap-x-6 gap-y-6 md:grid-cols-[1.4fr_1fr_1fr_1fr] md:gap-10">
			<div class="col-span-2 max-w-xs md:col-span-1">
				<div class="mb-2 font-semibold tracking-tight">Universal Converter</div>
				<p class="text-sm leading-relaxed" style="color:var(--text-muted)">
					A transparent converter for units, energy, fuels and emissions. Every non-exact result is
					traceable to its source.
				</p>
			</div>
			{#each cols as col (col.title)}
				<div>
					<div
						class="mb-1 text-xs font-semibold tracking-wide uppercase md:mb-3"
						style="color:var(--text-faint)"
					>
						{col.title}
					</div>
					<ul class="md:space-y-2">
						{#each col.links as link (link.href + link.label)}
							<li>
								<a
									href={resolve(link.href)}
									class="block py-2.5 text-sm transition-colors hover:text-[var(--accent)] md:inline md:py-0"
									style="color:var(--text-muted)"
								>
									{link.label}
								</a>
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
		<div
			class="mt-10 flex flex-col gap-2 border-t pt-6 text-xs sm:flex-row sm:items-center sm:justify-between"
			style="border-color:var(--border);color:var(--text-faint)"
		>
			<span>
				&copy; {year} Universal Converter · v{APP_VERSION} — an explanatory reference tool, not a compliance
				calculator.
			</span>
			<span>Sources over invented numbers · exact vs. estimate kept distinct.</span>
		</div>
		<p class="mt-3 text-xs" style="color:var(--text-faint)">
			A number looks wrong? Every figure here names the source it came from — see the
			<a
				href={resolve('sources')}
				class="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
			>
				sources page
			</a>
			— and reporting an error is the most useful thing you can do:
			<a
				href="https://github.com/qwertz92/universal-converter/issues/new"
				rel="noopener external"
				class="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
			>
				open an issue
			</a>. The
			<a
				href="https://github.com/qwertz92/universal-converter"
				rel="noopener external"
				class="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
			>
				source code is open
			</a>.
		</p>
		<p class="mt-3 text-xs leading-relaxed" style="color:var(--text-faint)">
			Contains public sector information licensed under the
			<a
				href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
				rel="license external"
				class="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
			>
				Open Government Licence v3.0
			</a>
			(UK DESNZ 2025 GHG conversion factors) — see
			<a
				href={resolve('sources')}
				class="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
			>
				all sources &amp; licenses
			</a>.
		</p>
		<PrivacySettings contact="mailto:privacy@universal-converter.org" />
	</div>
</footer>
