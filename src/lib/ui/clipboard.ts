// The OS clipboard is shared by every copy button on the page.
let lastAttempt = 0;

export function beginCopy(): () => boolean {
	const attempt = ++lastAttempt;
	return () => attempt === lastAttempt;
}

/** A different conversion may have the same copy text (e.g. 5000 kWh and 5000 MJ). */
export function cancelPendingCopy(): void {
	lastAttempt++;
}

/** Return whether the clipboard or the legacy fallback succeeded. */
export async function copyText(
	text: string,
	stillCurrent: () => boolean = () => true
): Promise<boolean> {
	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* fall through to legacy path */
	}
	// Legacy fallback (older browsers / http): a hidden textarea + execCommand.
	// A delayed rejection must not overwrite a newer copy with old text.
	if (typeof document === 'undefined' || !stillCurrent()) return false;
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
