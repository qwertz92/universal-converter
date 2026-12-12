<script lang="ts">
	/**
	 * The control that answers a `context_required: time` prompt (rulebook §D.1).
	 *
	 * Before v0.3 the converter asked for a duration but offered nowhere to enter
	 * one, so `5 kW` was a dead end. Applying a duration writes it into the query
	 * text ("5 kW for 3 h") rather than into hidden state: it stays visible,
	 * editable and shareable, and the engine still never assumes it.
	 */
	import type { Unit } from '#lib/conversion/types.js';
	import { isAmount } from '#lib/ui/guided.js';

	let {
		units,
		onapply,
		id = 'uc-duration'
	}: {
		units: Unit[];
		/** Returns a validation message if the query cannot accept this duration. */
		onapply: (clause: string) => string | undefined;
		/**
		 * Base for this instance's element ids. More than one prompt can exist on
		 * a page — `5 kW to MJ` asks for a duration on the requested-target row
		 * AND on the kWh row — and hardcoded ids made every `label for` in both
		 * prompts resolve to the FIRST input, so the second prompt's label
		 * focused the first prompt's field and each kept separate state.
		 */
		id?: string;
	} = $props();

	const timeUnits = $derived(units.filter((u) => u.dimension === 'time'));

	let amount = $state('1');
	let unitId = $state('hour');
	let error = $state<string>();
	let field: HTMLInputElement;

	const presets = [
		{ label: '1 hour', clause: 'for 1 h' },
		{ label: '24 hours', clause: 'for 24 h' },
		{ label: '1 year', clause: 'for 1 yr' }
	];

	function apply(clause?: string): void {
		if (clause) {
			error = onapply(clause);
		} else {
			const unit = timeUnits.find((u) => u.id === unitId);
			error =
				unit && isAmount(amount)
					? onapply(`for ${amount.trim()} ${unit.symbols[0]}`)
					: 'Enter a duration as a number, e.g. 1.5.';
		}
		if (error) field.focus();
	}
</script>

<div class="flex flex-wrap items-end gap-2">
	<div>
		<label for="{id}-amount" class="mb-1 block text-xs font-medium" style="color:var(--text-muted)">
			For how long?
		</label>
		<form
			class="flex flex-wrap items-center gap-1.5"
			onsubmit={(event) => {
				event.preventDefault();
				apply();
			}}
		>
			<input
				id="{id}-amount"
				type="text"
				inputmode="decimal"
				enterkeyhint="go"
				bind:this={field}
				bind:value={amount}
				aria-invalid={!!error || undefined}
				aria-describedby={error ? `${id}-error` : undefined}
				oninput={() => (error = undefined)}
				class="uc-num w-20 rounded-lg border px-2.5 py-1.5 text-sm outline-none"
				style="background:var(--surface);border-color:var(--border);color:var(--text)"
			/>
			<label for="{id}-unit" class="sr-only">Time unit</label>
			<select
				id="{id}-unit"
				bind:value={unitId}
				class="rounded-lg border px-2 py-1.5 text-sm outline-none"
				style="background:var(--surface);border-color:var(--border);color:var(--text)"
			>
				{#each timeUnits as u (u.id)}
					<option value={u.id}>{u.names[0]}</option>
				{/each}
			</select>
			<button
				type="submit"
				class="rounded-lg px-3 py-1.5 text-sm font-semibold"
				style="background:var(--accent);color:var(--accent-contrast)"
			>
				Use
			</button>
		</form>
	</div>

	<div class="flex flex-wrap items-center gap-1.5 pb-1">
		{#each presets as p (p.clause)}
			<button
				type="button"
				class="rounded-full border px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-2)]"
				style="border-color:var(--border);color:var(--text-muted)"
				onclick={() => apply(p.clause)}
			>
				{p.label}
			</button>
		{/each}
	</div>
	{#if error}
		<p
			id="{id}-error"
			role="alert"
			class="w-full text-sm wrap-anywhere"
			style="color:var(--warn-fg)"
		>
			{error}
		</p>
	{/if}
</div>
