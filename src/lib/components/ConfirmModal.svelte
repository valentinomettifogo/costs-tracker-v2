<script lang="ts">
	import Modal from './Modal.svelte';

	interface Props {
		title: string;
		message: string;
		confirmLabel?: string;
		cancelLabel?: string;
		onConfirm: () => void;
		onCancel: () => void;
	}

	let { title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm, onCancel }: Props =
		$props();
</script>

<Modal onClose={onCancel}>
	<h3 class="text-lg font-bold text-gray-900">{title}</h3>
	<p class="mt-2 text-sm text-gray-500">{message}</p>

	<div class="mt-6 flex justify-end gap-3">
		<button type="button" class="btn btn-outline flex-1 sm:flex-none" onclick={onCancel}>
			{cancelLabel}
		</button>
		<button type="button" class="btn btn-error flex-1 sm:flex-none" onclick={onConfirm}>
			{confirmLabel}
		</button>
	</div>
</Modal>
