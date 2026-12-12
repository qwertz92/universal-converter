/**
 * Clipboard helper with a graceful fallback for non-secure contexts. Returns a
 * boolean so callers can flash a "copied" confirmation.
 */

export async function copyText(text: string): Promise<boolean> {
	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* fall through to legacy path */
	}
	// Legacy fallback (older browsers / http): a hidden textarea + execCommand.
	if (typeof document === 'undefined') return false;
	const previous = document.querySelector<HTMLElement>(':focus');
	const ta = document.createElement('textarea');
	try {
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.left = '-9999px';
		document.body.appendChild(ta);
		ta.select();
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		ta.remove();
		previous?.focus({ preventScroll: true });
	}
}
