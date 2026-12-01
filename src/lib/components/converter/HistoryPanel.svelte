<script lang="ts">
	/**
	 * Recent and saved conversions, always reachable.
	 *
	 * The recents used to live in the empty state, which meant they vanished the
	 * moment you had a result — exactly when you want to jump back to the last
	 * calculation. This sits below the results instead, and separates what the
	 * tool remembered for you (recent) from what you deliberately kept (saved).
	 *
	 * Everything here is browser-local. Nothing is sent anywhere.
	 */
	import { historyKey, isSaved, type HistoryEntry, type SavedEntry } from '#lib/ui/history.js';

	let {
		recent,
		saved,
		current,
		onrun,
		onsave,
		onunsave,
		onclearRecent,
		onclearSaved
	}: {
		recent: HistoryEntry[];
		saved: SavedEntry[];
		/** The calculation that produced the displayed results. */
		current?: HistoryEntry;
		onrun: (entry: HistoryEntry) => void;
		onsave: (entry: HistoryEntry) => void;
		onunsave: (entry: HistoryEntry) => void;
		onclearRecent: () => void;
		onclearSaved: () => void;
	} = $props();

	function contextLabel(entry: HistoryEntry): string {
		if (!entry.basis) return 'Current settings';
		const basis = entry.basis.toUpperCase();
		if (entry.grid === null) return `${basis} · No grid selected`;
		if (entry.grid) return `${basis} · ${entry.grid.region} ${entry.grid.year}`;
		return basis;
	}
	const hasAnything = $derived(recent.length > 0 || saved.length > 0);
</script>

{#if hasAnything}
	<section
		class="rounded-[var(--radius-card)] border p-4 sm:p-5"
		style="border-color:var(--border);background:var(--surface)"
		aria-label="Conversion history"
	>
		<header class="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
			<h2 class="text-sm font-semibold tracking-wide uppercase" style="color:var(--text)">
				History
			</h2>
			<p class="text-xs" style="color:var(--text-faint)">
				Kept in this browser only — never sent anywhere.
			</p>
		</header>

		{#if saved.length > 0}
			<div class="mb-4">
				<div class="mb-1.5 flex items-center justify-between gap-3">
					<span class="text-xs font-semibold" style="color:var(--text-muted)">Saved</span>
					<button
						type="button"
						class="min-h-11 rounded px-1.5 py-1 text-xs font-medium hover:underline"
						style="color:var(--text-faint)"
						onclick={onclearSaved}
					>
						Clear saved
					</button>
				</div>
				<ul class="flex flex-wrap gap-1.5">
					{#each saved as entry (historyKey(entry))}
						{@const context = contextLabel(entry)}
						<li class="inline-flex max-w-full items-stretch">
							<button
								type="button"
								class="uc-num min-h-11 min-w-0 rounded-l-full border px-3 py-1.5 text-left text-xs font-medium [overflow-wrap:anywhere] hover:bg-[var(--surface-2)]"
								style="border-color:var(--border);color:var(--text)"
								onclick={() => onrun(entry)}
								title={entry.query}
							>
								{entry.label ?? entry.query}
								<span class="block" style="color:var(--text-muted)">{context}</span>
							</button>
							<button
								type="button"
								class="min-w-11 shrink-0 rounded-r-full border border-l-0 px-2.5 py-1.5 text-xs hover:bg-[var(--surface-2)]"
								style="border-color:var(--border);color:var(--text-faint)"
								onclick={() => onunsave(entry)}
								aria-label={`Remove ${entry.label ?? entry.query} (${context}) from saved`}
								title="Remove from saved"
							>
								×
							</button>
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		{#if recent.length > 0}
			<div>
				<div class="mb-1.5 flex items-center justify-between gap-3">
					<span class="text-xs font-semibold" style="color:var(--text-muted)">Recent</span>
					<button
						type="button"
						class="min-h-11 rounded px-1.5 py-1 text-xs font-medium hover:underline"
						style="color:var(--text-faint)"
						onclick={onclearRecent}
					>
						Clear recent
					</button>
				</div>
				<ul class="flex flex-wrap gap-1.5">
					{#each recent as entry (historyKey(entry))}
						{@const context = contextLabel(entry)}
						{@const stored = isSaved(saved, entry)}
						<li class="inline-flex max-w-full items-stretch">
							<button
								type="button"
								class="uc-num min-h-11 min-w-0 rounded-l-full border px-3 py-1.5 text-left text-xs font-medium [overflow-wrap:anywhere] hover:bg-[var(--surface-2)]"
								style="border-color:var(--border);color:var(--text)"
								onclick={() => onrun(entry)}
							>
								{entry.query}
								<span class="block" style="color:var(--text-muted)">{context}</span>
							</button>
							<button
								type="button"
								class="min-w-11 shrink-0 rounded-r-full border border-l-0 px-2.5 py-1.5 text-xs hover:bg-[var(--surface-2)]"
								style="border-color:var(--border);color:{stored
									? 'var(--accent)'
									: 'var(--text-muted)'}"
								onclick={() => (stored ? onunsave(entry) : onsave(entry))}
								aria-label={`${stored ? 'Unsave' : 'Save'} ${entry.query} (${context})`}
								title={stored ? 'Saved — click to remove' : 'Save this conversion'}
							>
								{stored ? '★' : '☆'}
							</button>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</section>
{/if}

{#if current && !isSaved(saved, current)}
	{@const entry = current}
	<button
		type="button"
		class="min-h-11 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-2)]"
		style="border-color:var(--border);color:var(--text)"
		onclick={() => onsave(entry)}
	>
		☆ Save this conversion
	</button>
{/if}
