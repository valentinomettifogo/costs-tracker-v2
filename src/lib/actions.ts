/** Calls `onOutside` when a click lands outside `node` (capture phase). */
export function clickOutside(node: HTMLElement, onOutside: () => void) {
	const handle = (event: MouseEvent) => {
		const target = event.target as Node | null;
		// Ignore clicks on elements Svelte already removed from the DOM.
		if (!target || !document.body.contains(target)) return;
		if (!node.contains(target) && !event.defaultPrevented) onOutside();
	};
	document.addEventListener('click', handle, true);
	return {
		update(next: () => void) {
			onOutside = next;
		},
		destroy() {
			document.removeEventListener('click', handle, true);
		}
	};
}
