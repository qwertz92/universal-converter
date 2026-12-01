<script lang="ts">
	/** Site header: brand, primary nav, theme toggle, responsive menu. */
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import ThemeToggle from './ThemeToggle.svelte';

	/**
	 * The current path, for the active-link marking. Passed in rather than read
	 * from `$app/state` here: that state only exists inside a request, so reading
	 * it in this component made the header unrenderable anywhere else — the
	 * accessibility tests had to replace the whole SvelteKit module to render it.
	 * The root layout hands it over, and it stays reactive across navigation.
	 */
	let { pathname }: { pathname: string } = $props();

	const links = [
		{ href: '/convert', label: 'Convert' },
		{ href: '/units', label: 'Units' },
		{ href: '/fuels', label: 'Fuels' },
		{ href: '/learn', label: 'Learn' },
		{ href: '/methodology', label: 'Methodology' },
		{ href: '/sources', label: 'Sources' },
		// A first-time visitor's "what is this and what can't it do?" page was
		// reachable only from the footer.
		{ href: '/about', label: 'About' }
	] as const;

	let menuOpen = $state(false);
	let menuButtonEl = $state<HTMLButtonElement | null>(null);
	let menuPanelEl = $state<HTMLElement | null>(null);
	let headerEl = $state<HTMLElement | null>(null);

	// Opening the menu moves focus to its first link: without it a keyboard or
	// screen-reader user stays on the toggle with no sign that anything appeared.
	// Esc (below) is the way back to the toggle.
	$effect(() => {
		if (menuOpen) menuPanelEl?.querySelector('a')?.focus();
	});

	// Any navigation closes the menu — the logo and the browser's Back button
	// included, which neither the menu's own links nor tap-outside cover.
	$effect(() => {
		void pathname;
		untrack(() => (menuOpen = false));
	});

	// Tap-outside closes the menu. `pointerdown` rather than `click`: iOS Safari
	// does not deliver `click` to a non-interactive element such as page text, so
	// a click listener would never see a tap on plain content.
	function onWindowPointerdown(e: PointerEvent) {
		if (menuOpen && e.target instanceof Node && !headerEl?.contains(e.target)) menuOpen = false;
	}

	// When Tab moves into the page, the menu must stop covering the focused content.
	function onHeaderFocusout(e: FocusEvent) {
		if (menuOpen && e.relatedTarget instanceof Node && !headerEl?.contains(e.relatedTarget)) {
			menuOpen = false;
		}
	}

	// The panel the toggle claims to expand. Derived per instance rather than
	// written as a literal so it stays unique even if a page ever mounts a second
	// header — a repeated id silently rewires the relationship to the wrong menu.
	// Two lines because `$props.id()` may only initialise a declaration.
	const uid = $props.id();
	const menuId = `uc-nav-${uid}`;

	function isActive(href: string): boolean {
		return pathname === href || pathname.startsWith(href + '/');
	}

	function onHeaderKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && menuOpen) {
			e.preventDefault();
			menuOpen = false;
			menuButtonEl?.focus();
		}
	}
</script>

<svelte:window onkeydown={onHeaderKeydown} onpointerdown={onWindowPointerdown} />

<header
	bind:this={headerEl}
	onfocusout={onHeaderFocusout}
	class="sticky top-0 z-40 border-b backdrop-blur"
	style="border-color:var(--border);background-color:color-mix(in srgb, var(--bg) 88%, transparent)"
>
	<div class="mx-auto flex min-h-16 max-w-6xl items-center gap-2 px-3 sm:gap-3 sm:px-6">
		<a
			href={resolve('/')}
			class="flex min-h-11 min-w-0 items-center gap-2 font-semibold tracking-tight sm:gap-2.5"
		>
			<span
				class="flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--accent-contrast)]"
				style="background:var(--accent)"
				aria-hidden="true"
			>
				<svg width="18" height="18" viewBox="0 0 24 24" fill="none">
					<path
						d="M4 8h11l-3-3M20 16H9l3 3"
						stroke="currentColor"
						stroke-width="1.8"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</span>
			<span class="text-[0.98rem] leading-tight wrap-anywhere">Universal Converter</span>
		</a>

		<nav class="ml-auto hidden items-center gap-1 lg:flex" aria-label="Primary">
			{#each links as link (link.href)}
				<a
					href={resolve(link.href)}
					class="flex min-h-11 items-center rounded-lg border-b-2 px-3 py-2 text-sm font-medium transition-colors hover:bg-[var(--surface-2)]"
					style={isActive(link.href)
						? 'color:var(--accent);border-color:var(--accent)'
						: 'color:var(--text-muted);border-color:transparent'}
					aria-current={isActive(link.href) ? 'page' : undefined}
				>
					{link.label}
				</a>
			{/each}
		</nav>

		<div class="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2 lg:ml-2">
			<ThemeToggle />
			<button
				type="button"
				bind:this={menuButtonEl}
				class="inline-flex size-11 items-center justify-center rounded-lg border lg:hidden"
				style="border-color:var(--border)"
				aria-label="Toggle navigation menu"
				aria-expanded={menuOpen}
				aria-controls={menuId}
				onclick={() => (menuOpen = !menuOpen)}
			>
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
					{#if menuOpen}
						<path
							d="M6 6l12 12M18 6L6 18"
							stroke="currentColor"
							stroke-width="1.8"
							stroke-linecap="round"
						/>
					{:else}
						<path
							d="M4 7h16M4 12h16M4 17h16"
							stroke="currentColor"
							stroke-width="1.8"
							stroke-linecap="round"
						/>
					{/if}
				</svg>
			</button>
		</div>
	</div>

	{#if menuOpen}
		<nav
			id={menuId}
			bind:this={menuPanelEl}
			class="absolute top-full right-0 left-0 z-40 max-h-[calc(100dvh-4rem)] overflow-y-auto border-t px-3 pb-3 shadow-lg sm:px-6 lg:hidden"
			style="border-color:var(--border);background:var(--bg)"
			aria-label="Primary mobile"
		>
			{#each links as link (link.href)}
				<a
					href={resolve(link.href)}
					class="flex min-h-11 items-center rounded-lg px-3 py-2.5 text-sm font-medium"
					style={isActive(link.href)
						? 'color:var(--accent);background-color:var(--surface-2)'
						: 'color:var(--text-muted)'}
					aria-current={isActive(link.href) ? 'page' : undefined}
					onclick={() => (menuOpen = false)}
				>
					{link.label}
				</a>
			{/each}
		</nav>
	{/if}
</header>
