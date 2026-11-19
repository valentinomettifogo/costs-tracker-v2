<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		onClose: () => void;
		/** Tailwind max-width + padding classes for the dialog box. */
		class?: string;
		children: Snippet;
	}

	let { onClose, class: boxClass = 'max-w-sm p-6', children }: Props = $props();
</script>

<div
	class="fixed inset-0 z-100 flex items-end justify-center bg-black/50 p-4 backdrop-blur-sm sm:items-center"
	onclick={(e) => e.target === e.currentTarget && onClose()}
	role="presentation"
>
	<div class="w-full overflow-hidden rounded-2xl bg-white shadow-2xl {boxClass}" role="dialog" aria-modal="true">
		{@render children()}
	</div>
</div>
