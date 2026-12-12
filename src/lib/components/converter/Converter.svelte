<script lang="ts">
	/**
	 * The core converter (spec §8.1, rulebook §C), in two modes over one engine:
	 *
	 *  - guided (the default): pick what you are converting and fill in a few
	 *    fields; the answer follows as you type. The form composes a query in
	 *    the text grammar, so nothing about the engine or its guards differs.
	 *  - text: the free-text field with completion, quick examples and the
	 *    options bar, for anyone who would rather type "10 L diesel to kg".
	 *
	 * URL state (`?q=`, `?basis=`) keeps conversions shareable in either mode;
	 * a shared query opens in the guided form when one can express all of it.
	 */
	import { onDestroy, tick, untrack } from 'svelte';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { browser } from '$app/env';
	import type {
		ConversionResult,
		ConversionResultSet,
		EngineOptions,
		ParseError,
		HeatingBasis,
		Fuel
	} from '#lib/conversion/types.js';
	import { engine, allUnits, allFuels, gridIntensityOptions } from '#lib/ui/engine.js';
	import { appendDurationClause } from '#lib/conversion/parser.js';
	import { resultContextLabel } from '#lib/ui/result-row.js';
	import { debounce, searchFuels } from '#lib/ui/search.js';
	import {
		buildQueryString,
		readUrlState,
		resultQuery,
		type ConverterUrlState
	} from '#lib/ui/query-state.js';
	import { exportFilename, resultSetToCsv, resultSetToJson } from '#lib/ui/export.js';
	import { cancelPendingCopy } from '#lib/ui/clipboard.js';
	import {
		clearRecent,
		clearSaved,
		createHistoryStore,
		pushRecent,
		readRecent,
		readSaved,
		save as saveQuery,
		unsave as unsaveQuery,
		type HistoryEntry,
		type SavedEntry
	} from '#lib/ui/history.js';
	import { applyPin, decodePin, encodePin, type Pin } from '#lib/ui/pin.js';
	import HistoryPanel from './HistoryPanel.svelte';
	import CopyButton from '#lib/components/results/CopyButton.svelte';
	import OptionsBar from './OptionsBar.svelte';
	import GridPicker from './GridPicker.svelte';
	import QueryField from './QueryField.svelte';
	import DurationPrompt from './DurationPrompt.svelte';
	import QuickExamples from './QuickExamples.svelte';
	import GuidedForm from './GuidedForm.svelte';
	import { nextRadioIndex } from '#lib/ui/radio-keys.js';
	import {
		composeFuelPick,
		composeQuery,
		defaultState,
		guidedIssue,
		stateFromQuery,
		type GuidedState
	} from '#lib/ui/guided.js';
	import ResultSet from '#lib/components/results/ResultSet.svelte';
	import ParseErrorNote from '#lib/components/results/ParseErrorNote.svelte';
	import Combobox, { type ComboOption } from '#lib/components/search/Combobox.svelte';

	let { syncUrl = true }: { syncUrl?: boolean } = $props();

	const units = allUnits();
	const fuels = allFuels();
	const knownGrid = gridIntensityOptions();

	// ---- state ----------------------------------------------------------------
	// Only read searchParams in the browser. The prerendered page has no request URL.
	const initial: ConverterUrlState = untrack(() =>
		syncUrl && browser ? readUrlState(page.url, knownGrid) : { q: '', basis: 'lhv' }
	);
	const initialPin = untrack(() =>
		syncUrl && browser ? decodePin(page.url.searchParams.get('pin'), units) : {}
	);
	const DEFAULT_TASK = 'fuel';
	const example = composeQuery(defaultState(DEFAULT_TASK), units, fuels) ?? '';

	function guidedState(text: string): GuidedState | undefined {
		const parsed = engine().parse(text);
		return parsed.ok ? stateFromQuery(parsed.query, units) : undefined;
	}

	function gridSelection(url: ConverterUrlState): string {
		return url.region !== undefined && url.year !== undefined ? `${url.region}|${url.year}` : '';
	}

	const initialText = initial.q.trim() ? initial.q : example;
	const initialForm = initialPin.from || initialPin.to ? undefined : guidedState(initialText);
	let mode = $state<'guided' | 'text'>(initialForm ? 'guided' : 'text');
	let showOptions = $state(false);
	const uid = $props.id();
	const optionsId = `uc-options-${uid}`;
	let form = $state<GuidedState>(initialForm ?? defaultState(DEFAULT_TASK));
	const composed = $derived(composeQuery(form, units, fuels));

	let queryText = $state(initialText);
	let basis = $state<HeatingBasis>(initial.basis);
	// Grid region/year for electricity (rulebook §C.6), encoded "region|year"; '' = unset.
	let grid = $state(gridSelection(initial));

	/** Decode the `grid` selection into engine options ({} when unset/invalid). */
	function gridParts(g: string): Pick<EngineOptions, 'region' | 'year'> {
		if (!g) return {};
		const sep = g.lastIndexOf('|');
		if (sep <= 0) return {};
		const region = g.slice(0, sep);
		const year = Number.parseInt(g.slice(sep + 1), 10);
		if (!region || !Number.isInteger(year)) return {};
		return { region, year };
	}

	let resultSet = $state<ConversionResultSet | null>(null);
	let currentHistory = $state<HistoryEntry>();
	let parseError = $state<ParseError | null>(null);
	let textEdited = $state(false);

	let fuelPickQuery = $state('');

	// Pinned units: "iterate mode". A pin lets a bare number be a whole query,
	// which is the difference between one lookup and twenty. It is the user
	// supplying the unit once — visibly, reversibly and carried in the URL —
	// not the tool assuming one.
	let pin = $state<Pin>(initialPin);

	/** The query the engine actually runs, with any pinned unit filled in. */
	function effectiveQuery(text: string) {
		return applyPin(text, pin, (t) => engine().parse(t), units);
	}

	const pinned = $derived(effectiveQuery(queryText));

	/**
	 * The single result row that owns each context control.
	 *
	 * More than one row can be missing the SAME thing: `5 kW to MJ` asks for a
	 * duration on both the requested-target row and the kWh row, and
	 * `1 kWh electricity to kg CO2e` asks for a region/year twice. Both rows are
	 * correct and both must stay — §C.8 requires an explicitly requested target
	 * to be answered or told precisely why not — but rendering the INPUT twice
	 * gave the reader two controls for one question, each with its own state and
	 * (before the id prop) colliding element ids.
	 *
	 * So: every row keeps its explanation, the first one to ask gets the control.
	 */
	const controlOwner = $derived.by<{ region?: ConversionResult; time?: ConversionResult }>(() => {
		const rows = resultSet?.groups.flatMap((g) => g.results) ?? [];
		return {
			region: rows.find((r) => r.exactness === 'context_required' && r.missing?.includes('region')),
			time: rows.find((r) => r.exactness === 'context_required' && r.missing?.includes('time'))
		};
	});

	/**
	 * Set or clear the pin.
	 *
	 * Clearing drops the TARGET pin too. A `?pin=>MJ` link sets only `pin.to`,
	 * which the interface never surfaced and this function never wrote — so that
	 * link silently appended "to MJ" to every query for the rest of the session
	 * with no way to stop it. One control, one thing it does: no pin left behind.
	 */
	function setPin(unitId: string | undefined): void {
		pin = unitId ? { ...pin, from: unitId } : {};
		runConversion(queryText);
		pushUrl();
	}

	// ---- conversion -----------------------------------------------------------
	let appliedOptions: { basis: HeatingBasis; grid: string } | undefined;

	function runConversion(text: string): HistoryEntry | undefined {
		if (browser) cancelPendingCopy();
		// Any conversion supersedes a keystroke still waiting in the debounce —
		// otherwise the queued older text would overwrite this result.
		debouncedRun.cancel();
		textEdited = false;
		appliedOptions = { basis, grid };
		currentHistory = undefined;
		const trimmed = text.trim();
		if (trimmed === '') {
			resultSet = null;
			parseError = null;
			return;
		}
		const conv = engine();
		// Fill in a pinned unit/target first, so "5" becomes the query it stands
		// for before anything else looks at it.
		const effective = effectiveQuery(trimmed).text;
		const { region, year } = gridParts(grid);
		const out = conv.convertText(effective, { basis, region, year });
		if ('error' in out) {
			parseError = out.error;
			resultSet = null;
			return;
		}
		resultSet = out;
		parseError = null;
		const entry: HistoryEntry = { query: effective, basis };
		if (out.input.fuel_id === 'electricity') {
			entry.grid = region !== undefined && year !== undefined ? { region, year } : null;
		}
		currentHistory = entry;
		return entry;
	}

	const debouncedRun = debounce((t: string) => {
		runConversion(t);
		pushUrl();
	}, 260);

	// The worked example a first visit opens with is computed during render, on
	// the server and in the browser alike, so the prerendered page already shows
	// its result and hydration finds the same markup — no empty box that fills
	// in a moment later. A shared ?q= cannot be known at prerender time; it is
	// converted by the boot effect below, as before.
	if (!initial.q.trim()) untrack(() => runConversion(queryText));

	// ---- guided mode ----------------------------------------------------------
	/** Re-run after a form edit. Debounced, and it reads the form only when it
	 *  fires, so it never sees a half-applied input event. */
	let formEdited = $state(false);
	const incomplete = $derived(mode === 'guided' && !composed);
	const pending = $derived(mode === 'guided' ? formEdited : textEdited);
	function applyForm(): void {
		if (mode !== 'guided') return;
		formEdited = false;
		pin = {};
		// An incomplete form has no shareable query. Keep the unfinished
		// fields in the form, never in the URL or export of a previous answer.
		queryText = composed ?? '';
		const entry = runConversion(queryText);
		pushUrl();
		// Record edits, leaving task tabs' worked examples out of recent history.
		if (entry && composed !== composeQuery(defaultState(form.task), units, fuels)) {
			rememberSoon(entry);
		}
	}
	const applyGuided = debounce(applyForm, 150);
	const rememberSoon = debounce((entry: HistoryEntry) => remember(entry), 1500);

	// Keep the typed conversion active while showing a form that cannot express it.
	let heldText = $state<string | undefined>();

	/** A form edit by the reader: what was held is no longer what they want. */
	function onFormChange(): void {
		rememberSoon.cancel();
		heldText = undefined;
		formEdited = true;
		applyGuided();
	}

	const MODES = [
		{ id: 'guided', label: 'Guided' },
		{ id: 'text', label: 'Type a query' }
	] as const;

	/** Arrow keys switch the mode, as in any radio group; focus stays on it. */
	function onModeKeydown(event: KeyboardEvent, index: number): void {
		const next = nextRadioIndex(event.key, index, MODES.length);
		if (next === undefined) return;
		event.preventDefault();
		setMode(MODES[next].id, false);
		void tick().then(() => document.getElementById(`uc-mode-${MODES[next].id}-${uid}`)?.focus());
	}

	function setMode(next: 'guided' | 'text', focusField = true): void {
		if (next === mode) return;
		applyGuided.cancel();
		if (next === 'text') {
			if (formEdited) applyForm();
			heldText = undefined;
			formEdited = false;
			mode = 'text';
			if (focusField) void tick().then(() => document.getElementById('uc-query')?.focus());
			return;
		}
		const text = effectiveQuery(queryText).text;
		if (!text) {
			// Preserve an unfinished form. Clearing a text query should leave
			// a blank amount, not introduce a new worked example.
			if (composed) form = { ...form, amount: '' };
			mode = 'guided';
			runConversion('');
			pushUrl();
			return;
		}
		const state = guidedState(text);
		heldText = state || !text ? undefined : text;
		// Keep the exact spelling of a number (e.g. "25.") on an unchanged round trip.
		if (!state || text !== composed) form = state ?? defaultState(DEFAULT_TASK);
		mode = 'guided';
		if (heldText !== undefined) {
			// Flush a newer typed edit without replacing it with the example below.
			if (textEdited) {
				runConversion(queryText);
				pushUrl();
			}
			return;
		}
		// In a guided calculation, any units supplied by a text pin are explicit.
		pin = {};
		queryText = state ? text : example;
		runConversion(queryText);
		pushUrl();
	}

	/** Open a saved or recent query in whichever mode can show it. */
	function openQuery(query: string): void {
		formEdited = false;
		const state = guidedState(query);
		if (mode !== 'guided') return;
		if (state) {
			form = state;
			pin = {};
		} else {
			mode = 'text';
		}
	}

	/** The engine's own parser, for the input field's live interpretation. */
	function parseQuery(text: string) {
		return engine().parse(text);
	}

	/**
	 * Append a clause the user chose from a context prompt (a duration, so far)
	 * to the query text. Writing it into the query — rather than into hidden
	 * component state — keeps it visible, editable and shareable.
	 */
	function appendClause(clause: string): string | undefined {
		const text = mode === 'guided' && formEdited ? composed : effectiveQuery(queryText).text;
		if (!text) return;
		// Materialize the pinned unit before appending: "5 for 24 h" is not a
		// bare number, so a pin would no longer supply the source unit.
		const pending = engine().convertText(text, { basis, ...gridParts(grid) });
		const needsTime =
			!('error' in pending) &&
			pending.groups.some((group) =>
				group.results.some((result) => result.missing?.includes('time'))
			);
		const next = needsTime ? appendDurationClause(text, clause) : text;
		const parsed = engine().parse(next);
		if (!parsed.ok) return parsed.error.message;
		if (parsed.query.dimension === 'energy' && Number(parsed.query.time?.value) === 0) {
			return 'Average power needs a duration greater than zero.';
		}
		if (mode === 'guided' && formEdited) pin = {};
		applyGuided.cancel();
		rememberSoon.cancel();
		heldText = undefined;
		queryText = next;
		openQuery(queryText);
		remember(runConversion(queryText));
		pushUrl();
		void revealResults(true);
	}

	function pushUrl(): void {
		if (!syncUrl || !browser) return;
		// `params` is the query string WITHOUT a leading '?', or '' when empty.
		// The pin rides along so a shared link reproduces exactly what the sender
		// saw — "?q=5" alone would be meaningless without it.
		const pinParam = encodePin(pin, units);
		// The grid only changes electricity results; written into every link it
		// lingered in fuel and unit URLs after the Electricity task was left.
		const parsedNow = engine().parse(effectiveQuery(queryText).text);
		const usesGrid = parsedNow.ok && parsedNow.query.fuel_id === 'electricity';
		const urlState: ConverterUrlState = { q: queryText, basis };
		if (usesGrid) {
			const g = gridParts(grid);
			urlState.region = g.region;
			urlState.year = g.year;
		}
		const params = [
			buildQueryString(urlState).replace(/^\?/, ''),
			pinParam ? `pin=${encodeURIComponent(pinParam)}` : ''
		]
			.filter(Boolean)
			.join('&');
		// resolve() keeps the URL base-path safe and, as the direct goto() argument,
		// satisfies svelte/no-navigation-without-resolve (it returns a ResolvedPathname).
		// A literal route prefix ('/' or '/convert') lets the typed router validate the
		// ?q=/?basis= search suffix. Derive "am I on /convert" from the actual
		// pathname (not route.id) so a future third mount point degrades to the
		// nearest sensible base instead of silently syncing to '/'.
		// When there are no params, skip the '?' branch entirely so an empty
		// submit doesn't leave a bare trailing '?' in the URL.
		const onConvert = page.url.pathname.endsWith('/convert');
		const target = params
			? onConvert
				? resolve(`convert?${params}`)
				: resolve(`?${params}`)
			: onConvert
				? resolve('convert')
				: resolve('/');
		goto(target, {
			replace: true,
			reset: false
		});
	}

	function cancelPending(): void {
		debouncedRun.cancel();
		applyGuided.cancel();
		rememberSoon.cancel();
	}

	beforeNavigate(({ type }) => {
		if (type !== 'goto') cancelPending();
	});

	afterNavigate(({ from, to, type }) => {
		// The other converter mount initializes from the new URL on route changes.
		// Converter edits also navigate, but have already applied their state.
		if (!syncUrl || type === 'goto' || !from || !to || from.url.pathname !== to.url.pathname) {
			return;
		}
		if (from.url.search === to.url.search) return;
		const state = readUrlState(to.url, knownGrid);
		queryText = state.q.trim() ? state.q : example;
		basis = state.basis;
		grid = gridSelection(state);
		pin = decodePin(to.url.searchParams.get('pin'), units);
		const nextForm = pin.from || pin.to ? undefined : guidedState(queryText);
		mode = nextForm ? 'guided' : 'text';
		form = nextForm ?? defaultState(DEFAULT_TASK);
		formEdited = false;
		heldText = undefined;
		runConversion(queryText);
	});

	onDestroy(cancelPending);

	let recent = $state<HistoryEntry[]>([]);
	let saved = $state<SavedEntry[]>([]);
	const store = untrack(() => {
		try {
			return createHistoryStore(browser ? window.localStorage : undefined);
		} catch {
			return createHistoryStore();
		}
	});

	function remember(entry: HistoryEntry | undefined): void {
		if (entry) recent = pushRecent(store, entry);
	}

	function runSaved(entry: HistoryEntry): void {
		applyGuided.cancel();
		rememberSoon.cancel();
		heldText = undefined;
		// A stored query already includes any units supplied by its original pin.
		pin = {};
		if (entry.basis) basis = entry.basis;
		if (entry.grid !== undefined) {
			grid = entry.grid ? `${entry.grid.region}|${entry.grid.year}` : '';
		}
		openQuery(entry.query);
		queryText = entry.query;
		remember(runConversion(queryText));
		pushUrl();
		revealResults();
	}

	function submit(): void {
		remember(runConversion(queryText));
		pushUrl();
		if (queryText.trim()) void revealResults(true);
	}

	function confirmForm(): void {
		applyGuided.cancel();
		if (formEdited) applyForm();
		rememberSoon.cancel();
		remember(currentHistory);
		void revealResults(true);
	}

	/**
	 * Bring the answer on screen after an explicit action (Enter, an example,
	 * a history entry). On a phone the results start below the fold, so tapping
	 * an example changed nothing visible but the text in the field. Never on a
	 * debounced keystroke, and not at all when the results are already in view.
	 */
	let resultsEl = $state<HTMLDivElement | null>(null);
	async function revealResults(moveFocus = false): Promise<void> {
		if (!browser) return;
		await tick();
		if (!resultsEl) return;
		if (moveFocus) resultsEl.focus({ preventScroll: true });
		const top = resultsEl.getBoundingClientRect().top;
		const margin = parseFloat(getComputedStyle(resultsEl).scrollMarginTop);
		if (top >= margin && top < window.innerHeight - 160) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		resultsEl.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
	}

	function onInput(): void {
		rememberSoon.cancel();
		textEdited = true;
		debouncedRun(queryText);
	}

	function useExample(input: string): void {
		heldText = undefined;
		queryText = input;
		remember(runConversion(input));
		pushUrl();
		revealResults();
	}

	/**
	 * Apply a repair chosen from a parse error.
	 *
	 * `replaces` is the token the choice is for. Swapping the LAST word instead
	 * deleted whatever followed it: "10 gallons diesel" + "US gallon" became
	 * "10 gallons US gallon" — the material gone, the ambiguity intact, the same
	 * prompt back again with no way out. With no token (the example chips) the
	 * whole query is replaced, which is what those chips mean.
	 */
	function onErrorPick(text: string, replaces?: string): void {
		cancelPending();
		heldText = undefined;
		if (!replaces) {
			queryText = text;
		} else {
			const escaped = replaces.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const pattern = new RegExp(`(^|\\s|/)${escaped}(?=\\s|[?]|$)`, 'i');
			queryText = pattern.test(queryText)
				? queryText.replace(pattern, `$1${text}`)
				: `${queryText.replace(/\S+\s*$/, '')}${text}`;
		}
		openQuery(queryText);
		submit();
	}

	// Fuel picker options for the context_required prompt.
	const fuelPickOptions = $derived.by<ComboOption[]>(() =>
		searchFuels(fuels, fuelPickQuery, 200).map((f: Fuel) => ({
			id: f.id,
			label: f.names[0],
			group: f.category
		}))
	);

	function onPickFuel(id: string | undefined): void {
		const fuel = fuels.find((item) => item.id === id);
		const parsed = engine().parse(effectiveQuery(queryText).text);
		if (!fuel || !parsed.ok) return;
		const next = composeFuelPick(parsed.query, fuel, units);
		if (!next) return;

		applyGuided.cancel();
		rememberSoon.cancel();
		heldText = undefined;
		fuelPickQuery = '';
		openQuery(next);
		queryText = next;
		submit();
	}

	// ---- effects --------------------------------------------------------------
	// One effect covers both the mount-time seed (URL-shared query) and later
	// basis / grid changes. The first run converts WITHOUT pushUrl — issuing an
	// unsolicited replaceState navigation on a deep-linked page load (and
	// double-running the conversion via a second mount effect) was audit finding
	// UI#2. Reading basis/grid into consts registers the reactive dependencies.
	// Reactive twin of `booted`: a shared "?q=" link is prerendered WITHOUT the
	// query, so the served HTML would show the empty-state panel and then swap
	// it for a full result set on hydration — a large shift on the primary entry
	// path for every shared link. The panel waits until the first conversion has
	// had its chance.
	let settled = $state(false);
	let booted = false;
	$effect(() => {
		const activeBasis = basis;
		const activeGrid = grid;
		if (!browser) return;
		untrack(() => {
			if (!booted) {
				recent = readRecent(store);
				saved = readSaved(store);
			}
			if (!booted || appliedOptions?.basis !== activeBasis || appliedOptions.grid !== activeGrid) {
				runConversion(queryText);
				if (booted) pushUrl();
			}
			booted = true;
			settled = true;
			// Reveal the conversion after the shared query has been rendered.
			if (syncUrl && document.documentElement.dataset.ucShared !== undefined) {
				void tick().then(() => delete document.documentElement.dataset.ucShared);
			}
		});
	});

	/** One short sentence for the screen-reader status line. */
	const resultSummary = $derived.by(() => {
		if (incomplete) return guidedIssue(form)?.message ?? '';
		if (pending) return '';
		if (parseError) return parseError.message;
		if (!resultSet) return '';
		const rows = resultSet.groups.flatMap((g) => g.results);
		const answered = rows.filter((r) => r.value !== null).length;
		const answer = rows.find((r) => r.is_target && r.value !== null);
		const { value, unit_id, unit_label, fuel_label, duration } = resultSet.input;
		const sameDimension =
			units.find((unit) => unit.id === unit_id)?.dimension === resultSet.target?.dimension;
		const subject = [
			value,
			unit_label,
			fuel_label,
			duration && !sameDimension && `over ${duration}`
		]
			.filter(Boolean)
			.join(' ');
		const head = answer
			? `${subject} = ${answer.value} ${answer.unit_label}${resultContextLabel(answer) ? ', ' + resultContextLabel(answer) : ''}. `
			: '';
		// Announce the outcome of a duration or tariff action, even if a
		// different target stays constant when the grid selection changes.
		const highlights =
			duration || rows.some((r) => r.category === 'cost')
				? rows
						.filter(
							(r) =>
								r.value !== null &&
								!r.is_target &&
								r.unit_id !== unit_id &&
								(r.category === 'cost' ||
									r.category === 'emissions' ||
									(duration &&
										((r.category === 'energy' && r.unit_id === 'kilowatt_hour') ||
											(r.category === 'power' && r.unit_id === 'kilowatt'))))
						)
						.map(
							(r) => [r.value, r.unit_label, resultContextLabel(r)].filter(Boolean).join(' ') + '. '
						)
						.join('')
				: '';
		const warned = resultSet.warnings.length;
		return `${head}${highlights}${answered} values in ${resultSet.groups.length} groups${warned ? `, ${warned} ${warned === 1 ? 'warning' : 'warnings'}` : ''}.`;
	});

	// Does the current result set contain a "pick a fuel" context prompt?
	const needsFuel = $derived.by(() => {
		if (!resultSet) return false;
		return resultSet.groups.some((g) =>
			g.results.some((r) => r.exactness === 'context_required' && r.missing?.includes('fuel'))
		);
	});

	// ---- export (roadmap 0.2 import/export slice) -----------------------------
	function downloadFile(content: string, filename: string, mime: string): void {
		const blob = new Blob([content], { type: mime });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		// Revoking synchronously after click() races the download in Firefox,
		// which can still be reading the blob — the download then fails silently.
		// One frame is enough for every browser to have taken the handle.
		setTimeout(() => URL.revokeObjectURL(url), 0);
	}

	function downloadJson(): void {
		if (!resultSet) return;
		downloadFile(resultSetToJson(resultSet), exportFilename(resultSet, 'json'), 'application/json');
	}

	function downloadCsv(): void {
		if (!resultSet) return;
		downloadFile(resultSetToCsv(resultSet), exportFilename(resultSet, 'csv'), 'text/csv');
	}

	// The address bar can lag an edit, carry unrelated parameters or omit
	// the worked example entirely. Both links use the completed calculation.
	const resultSearch = $derived(currentHistory ? resultQuery(currentHistory) : '');
	const apiHref = $derived(`${resolve('api/convert')}${resultSearch}`);
	const shareHref = $derived(`${page.url.origin}${resolve('convert')}${resultSearch}`);
</script>

<svelte:head>
	{#if syncUrl}
		<!-- The prerendered example is unrelated to a shared query. Hide the
		     example before paint and reveal the shared conversion when ready. -->
		<script>
			if (new URLSearchParams(location.search).get('q')?.trim()) {
				document.documentElement.dataset.ucShared = '';
			}
		</script>
	{/if}
</svelte:head>

<noscript>
	<p class="mb-4 text-sm" style="color:var(--text-muted)">
		The converter below shows a worked example. Enable JavaScript to run your own conversion or open
		a shared one.
	</p>
</noscript>

<div class="space-y-4" class:uc-shared-converter={syncUrl}>
	<!-- Mode switch on the left, settings on the right. The settings apply to
	     both modes and open only on request, so neither mode carries a bar the
	     other lacks — which kept the two the same height. -->
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div
			role="radiogroup"
			aria-label="How do you want to enter it?"
			class="inline-flex rounded-lg border p-0.5"
			style="border-color:var(--border);background:var(--surface-2)"
		>
			{#each MODES as m, i (m.id)}
				<button
					type="button"
					role="radio"
					id="uc-mode-{m.id}-{uid}"
					aria-checked={mode === m.id}
					tabindex={mode === m.id ? 0 : -1}
					onkeydown={(e) => onModeKeydown(e, i)}
					class="min-h-9 rounded-md px-3 text-sm font-medium transition-colors"
					style={mode === m.id
						? 'background:var(--surface);color:var(--text);box-shadow:0 1px 2px rgb(0 0 0 / 0.08)'
						: 'color:var(--text-muted)'}
					onclick={() => setMode(m.id)}
				>
					{m.label}
				</button>
			{/each}
		</div>
		<button
			type="button"
			class="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-medium hover:underline"
			style="color:var(--text-muted)"
			aria-expanded={showOptions}
			aria-controls={optionsId}
			onclick={() => (showOptions = !showOptions)}
		>
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
				<path
					d="M4 7h10M18 7h2M4 17h4M12 17h8"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
				/>
				<circle cx="16" cy="7" r="2" stroke="currentColor" stroke-width="1.8" />
				<circle cx="10" cy="17" r="2" stroke="currentColor" stroke-width="1.8" />
			</svg>
			Settings
			<span class="font-normal" style="color:var(--text-faint)">
				· {basis === 'lhv' ? 'net heating value' : 'gross heating value'}{gridParts(grid).region
					? ` · grid ${gridParts(grid).region} ${gridParts(grid).year}`
					: ''}
			</span>
		</button>
	</div>
	{#if showOptions}
		<div id={optionsId}><OptionsBar bind:basis bind:grid /></div>
	{/if}

	<!-- The input area is as tall as what it shows. It used to reserve the
	     tallest task's height so a task or mode switch never moved the results,
	     but that left up to ~100px of empty space under the shorter forms on a
	     phone. A switch is the reader's own click, and a shift right after one's
	     own input is expected (web.dev/articles/cls excludes shifts within 500 ms
	     of input); empty space is paid on every visit. flow-root keeps the task
	     strip's negative margin inside this box. -->
	<!-- An edit made before hydration changes the native field alone, leaving
	     the prerendered example available for download as if it were current. -->
	<fieldset class="flow-root min-w-0" disabled={!settled}>
		<legend class="sr-only">Conversion inputs</legend>
		{#if mode === 'guided'}
			<GuidedForm
				bind:form
				bind:grid
				{basis}
				{units}
				{fuels}
				onchange={onFormChange}
				onconfirm={confirmForm}
				{composed}
				held={heldText}
				onedittext={() => setMode('text')}
			/>
		{:else}
			<div class="space-y-4">
				<!-- Free-text input: completes units, and says what it understood. -->
				<QueryField
					bind:value={queryText}
					{units}
					{fuels}
					parse={parseQuery}
					onsubmit={submit}
					oninput={onInput}
					effective={pinned.text}
					pinApplied={pinned.usedFrom || pinned.usedTo}
					pinnedFrom={pin.from}
					pinnedTo={pin.to}
					onpin={setPin}
				/>
				<QuickExamples onpick={useExample} />
			</div>
		{/if}
	</fieldset>

	<!-- Fuel context prompt (rulebook §C.8: "pick a material") -->
	{#if needsFuel && !pending && !incomplete}
		<div
			class="rounded-[var(--radius-card)] border p-4"
			style="border-color:var(--border);background:var(--surface)"
		>
			<p class="mb-2 text-sm font-medium" style="color:var(--text)">
				This conversion needs a material — pick a fuel to get mass, energy and emissions:
			</p>
			{#if fuels.length === 0}
				<p class="text-sm" style="color:var(--text-faint)">
					The fuel catalog is not loaded in this build, so material-based results are not available
					yet.
				</p>
			{:else}
				<div class="max-w-sm">
					<Combobox
						id="ctx-fuel"
						label="Fuel / material"
						placeholder="Search fuels…"
						options={fuelPickOptions}
						bind:query={fuelPickQuery}
						onselect={onPickFuel}
					/>
				</div>
			{/if}
		</div>
	{/if}

	<!-- Controls rendered inside the rows that ask for context, so the answer to
	     "what's missing?" sits exactly where the question is asked. Present in
	     compact mode too, where the OptionsBar picker is not shown. -->
	{#snippet gridControl(result: ConversionResult)}
		{#if result === controlOwner.region && !(mode === 'guided' && form.task === 'electricity')}
			<!-- Only where a region/year is actually being ASKED for. Rendering it
			     for every region_year_specific row put two identical, inert
			     "Grid region & year" selects (with the same DOM id) under a diesel
			     conversion, where picking one changed nothing but still wrote
			     ?region=&year= into the shared URL. -->
			<div class="mt-2"><GridPicker bind:value={grid} id="uc-grid-inline" /></div>
		{:else if result === controlOwner.time}
			{#key resultSet?.input.original_input}
				<div class="mt-2"><DurationPrompt {units} onapply={appendClause} id="uc-duration" /></div>
			{/key}
		{/if}
	{/snippet}

	<!--
		A one-line spoken summary. The results themselves are NOT a live region:
		announcing them re-read ~165 words on every debounced keystroke, which
		made the tool unusable with a screen reader. The detail is still fully
		reachable — it is ordinary content below this status line.
	-->
	<p class="sr-only" role="status" aria-live="polite">{resultSummary}</p>

	<!--
		Results / errors.

		The min-height reserves the empty-state panel's own height. That panel is
		gated on `settled`, which is only ever true after hydration — so without a
		reserved box the server sent nothing here and the panel popped in on
		hydration, pushing the history section and the footer down by about 7rem
		on the plain entry path. Reserving the space costs nothing when a result
		is present, because a result is always taller than the box.
	-->
	<!-- Keep the layout stable during the debounce, but do not let a stale
	     answer be copied, downloaded or used to change the current input. -->
	<div
		bind:this={resultsEl}
		tabindex="-1"
		role="region"
		aria-label="Conversion results"
		class="min-h-[7.5rem] scroll-mt-20 transition-opacity"
		style={incomplete ? 'opacity:0.45' : undefined}
		inert={pending || incomplete}
		aria-busy={pending}
	>
		{#if parseError}
			<ParseErrorNote error={parseError} onpick={onErrorPick} />
		{:else if resultSet}
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="text-base font-semibold">Results</h2>
				<CopyButton text={shareHref} label="Copy link" copiedLabel="Link copied" />
			</div>
			<ResultSet
				{resultSet}
				contextControl={gridControl}
				echo={mode === 'text' || heldText !== undefined}
			/>

			<!-- Export toolbar: take the whole grouped, sourced result set with you. -->
			<div class="mt-3 flex flex-wrap items-center gap-2 text-xs" style="color:var(--text-faint)">
				<span class="font-semibold tracking-wide uppercase">Export</span>
				<CopyButton text={resultSetToJson(resultSet)} label="Copy JSON" compact />
				<button
					type="button"
					class="rounded-md border px-2 py-1 font-medium hover:bg-[var(--surface-2)]"
					style="border-color:var(--border);color:var(--text-muted)"
					onclick={downloadJson}
				>
					Download JSON
				</button>
				<button
					type="button"
					class="rounded-md border px-2 py-1 font-medium hover:bg-[var(--surface-2)]"
					style="border-color:var(--border);color:var(--text-muted)"
					onclick={downloadCsv}
				>
					Download CSV
				</button>
				<!-- apiHref is resolve('api/convert') + a query string; the typed router
				     models search suffixes for pages but not for endpoints, so the rule
				     is disabled for this one element rather than for the file. -->
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={apiHref}
					target="_blank"
					rel="noopener"
					class="rounded-md border px-2 py-1 font-medium hover:bg-[var(--surface-2)]"
					style="border-color:var(--border);color:var(--text-muted)"
					title="The same conversion on the public JSON API (draft)"
				>
					API ↗
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{:else if settled && !incomplete}
			<div
				class="rounded-[var(--radius-card)] border border-dashed p-8 text-center"
				style="border-color:var(--border)"
			>
				<p class="text-sm" style="color:var(--text-faint)">
					Enter a value and a unit above — try one of the examples to see grouped, sourced results.
				</p>
			</div>
		{/if}
		{#if parseError || resultSet}
			<a
				href="https://github.com/qwertz92/universal-converter/issues/new?template=calculation.yml"
				rel="external noreferrer"
				class="mt-2 inline-flex min-h-11 items-center text-xs underline underline-offset-2"
				style="color:var(--text-muted)"
			>
				Report a calculation issue on GitHub
			</a>
		{/if}
	</div>

	<!-- History lives below the results, not inside the empty state: the moment
	     you have a result is exactly when you want to jump back to the last one. -->
	<HistoryPanel
		{recent}
		{saved}
		current={pending || incomplete ? undefined : currentHistory}
		onrun={runSaved}
		onsave={(q) => (saved = saveQuery(store, q))}
		onunsave={(q) => (saved = unsaveQuery(store, q))}
		onclearRecent={() => (recent = clearRecent(store))}
		onclearSaved={() => (saved = clearSaved(store))}
	/>
</div>

<style>
	/* Keep the initial footprint during hydration. If the app fails to start,
	   restore the worked example so the converter is still visible. */
	:global(html[data-uc-shared]) .uc-shared-converter {
		visibility: hidden;
		animation: uc-show 0s 4s forwards;
	}

	@keyframes uc-show {
		to {
			visibility: visible;
		}
	}
</style>
