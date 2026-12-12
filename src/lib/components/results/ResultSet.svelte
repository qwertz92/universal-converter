<script lang="ts">
	/**
	 * Renders a full ConversionResultSet: the input echo, each result group as a
	 * card (canonical order — the engine already orders them), and set-level
	 * assumptions / warnings / sources meta-panels (spec §8.3, rulebook §C.8).
	 *
	 * `contextControl` lets the parent inject the right control for a
	 * context_required row (a fuel picker, a basis toggle, a region/year prompt).
	 */
	import { resolve } from '$app/paths';
	import type { ConversionResultSet, ConversionResult } from '#lib/conversion/types.js';
	import ResultGroupCard from './ResultGroupCard.svelte';
	import WarningsNote from './WarningsNote.svelte';
	import SourceRefs from './SourceRefs.svelte';
	import ExactnessBadge from '#lib/components/badges/ExactnessBadge.svelte';
	import CopyButton from './CopyButton.svelte';
	import KeyFigures from './KeyFigures.svelte';
	import { keyFigures } from '#lib/ui/key-figures.js';
	import { unitById } from '#lib/ui/engine.js';
	import { displayUnitLabel } from '#lib/formatting/units.js';
	import { resultContextLabel, resultCopyValue } from '#lib/ui/result-row.js';

	let {
		resultSet,
		contextControl,
		echo = true
	}: {
		resultSet: ConversionResultSet;
		contextControl?: import('svelte').Snippet<[ConversionResult]>;
		/** Restate the input above the results. Off under the guided form, which
		 *  already shows it field by field; a requested answer is shown either way. */
		echo?: boolean;
	} = $props();

	// Meta groups are surfaced as their own dedicated panels below the cards.
	const META_KEYS = new Set(['assumptions', 'warnings', 'sources', 'formula']);
	const valueGroups = $derived(resultSet.groups.filter((g) => !META_KEYS.has(g.key)));

	const input = $derived(resultSet.input);

	const figures = $derived.by(() => {
		const dim = unitById(input.unit_id)?.dimension;
		return dim ? keyFigures(resultSet, dim) : [];
	});

	/** The row the user explicitly asked for ("5 kWh to MJ"), when it produced a
	 *  value — shown as a headline so the requested answer is the first thing
	 *  read. Every other group still follows underneath. */
	const answer = $derived.by(() => {
		if (!resultSet.target?.resolved) return undefined;
		return resultSet.groups.flatMap((g) => g.results).find((r) => r.is_target && r.value !== null);
	});
	const answerContext = $derived(answer ? resultContextLabel(answer) : '');
</script>

<div class="space-y-4">
	<!-- Input echo — or, when a target was asked for, the answer itself. -->
	{#if echo || answer}
		<div
			class="rounded-[var(--radius-card)] border px-4 py-3"
			style="border-color:var(--border);background:var(--surface-2)"
		>
			<div class="text-xs font-medium tracking-wide uppercase" style="color:var(--text-faint)">
				{answer ? 'Answer' : 'Converting'}
			</div>
			{#if answer}
				<div class="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-2">
					<!-- The requested answer is the largest text in the result area: it is
				     what was asked, and everything below is supporting context. -->
					<div
						class="min-w-0 text-lg font-semibold wrap-anywhere sm:text-xl"
						style="color:var(--text)"
					>
						<span class="uc-num">{input.value}</span>
						<span style="color:var(--text-muted)">{displayUnitLabel(input.unit_label)}</span>
						{#if input.fuel_label}<span style="color:var(--accent)"> {input.fuel_label}</span>{/if}
						{#if input.duration && unitById(input.unit_id)?.dimension !== resultSet.target?.dimension}<span
								style="color:var(--text-muted)"
							>
								over {input.duration}
							</span>{/if}
						<span class="mx-1.5" style="color:var(--text-faint)">=</span>
						<span class="uc-num text-2xl font-bold tracking-tight sm:text-3xl">{answer.value}</span>
						<span style="color:var(--text-muted)">{displayUnitLabel(answer.unit_label)}</span>
					</div>
					<ExactnessBadge exactness={answer.exactness} />
					<CopyButton text={resultCopyValue(answer)} label="Copy" compact />
				</div>
				{#if answerContext}
					<p class="mt-1 text-xs wrap-anywhere" style="color:var(--text-muted)">{answerContext}</p>
				{/if}
			{:else}
				<div class="mt-0.5 text-lg font-semibold wrap-anywhere" style="color:var(--text)">
					<span class="uc-num">{input.value}</span>
					<span style="color:var(--text-muted)">{displayUnitLabel(input.unit_label)}</span>
					{#if input.fuel_label}<span style="color:var(--accent)"> · {input.fuel_label}</span>{/if}
					{#if input.duration}<span style="color:var(--text-muted)">
							over {input.duration}
						</span>{/if}
				</div>
			{/if}
		</div>
	{/if}

	{#if figures.length > 0}
		<KeyFigures {figures} />
	{/if}

	<!-- Value groups (already in canonical order) -->
	<h2
		class={figures.length > 0 ? 'pt-2 text-xs font-semibold tracking-wide uppercase' : 'sr-only'}
		style="color:var(--text-faint)"
	>
		{figures.length > 0 ? 'All results' : 'Conversion results'}
	</h2>
	<!-- items-start: a two-row Mass card next to an eight-row Energy card was
	     stretched to the same height, leaving a large empty box. -->
	<div class="grid items-start gap-4 md:grid-cols-2">
		{#each valueGroups as group (group.key)}
			<ResultGroupCard {group} {contextControl} />
		{/each}
	</div>

	<!-- Set-level warnings (calm, expandable) -->
	{#if resultSet.warnings.length > 0}
		<WarningsNote warnings={resultSet.warnings} />
	{/if}

	<!-- Set-level assumptions -->
	{#if resultSet.assumptions.length > 0}
		<section
			class="rounded-[var(--radius-card)] border p-4 sm:p-5"
			style="border-color:var(--border);background:var(--surface)"
		>
			<h3 class="mb-2 text-sm font-semibold tracking-wide uppercase" style="color:var(--text)">
				Assumptions
			</h3>
			<ul class="space-y-1.5 text-sm">
				{#each resultSet.assumptions as a, i (a.kind + i)}
					<li class="leading-snug" style="color:var(--text-muted)">
						<span class="font-medium" style="color:var(--text)">{a.kind.replace(/_/g, ' ')}:</span>
						{a.text}
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<!-- Set-level sources -->
	{#if resultSet.source_refs.length > 0}
		<section
			class="rounded-[var(--radius-card)] border p-4 sm:p-5"
			style="border-color:var(--border);background:var(--surface)"
		>
			<h3 class="mb-2 text-sm font-semibold tracking-wide uppercase" style="color:var(--text)">
				Sources
			</h3>
			<SourceRefs refs={resultSet.source_refs} />
			<p class="mt-2 text-xs" style="color:var(--text-faint)">
				Follow each source back to its primary document — that traceability is the point.
				<a
					href={resolve('methodology')}
					class="underline underline-offset-2 hover:text-[var(--accent)]"
					style="color:var(--text-muted)"
				>
					How conversions work →
				</a>
			</p>
		</section>
	{/if}
</div>
