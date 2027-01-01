<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmModal from './ConfirmModal.svelte';

	interface AiKey {
		id: string;
		name: string;
		createdAt: string;
		lastUsedAt: string | null;
		spaceIds: string[];
	}
	interface Props {
		keys: AiKey[];
		/** Only the spaces the user owns can be linked. */
		spaces: { id: string; name: string }[];
		mcpUrl: string;
		/** Secret of the key just created: it is shown this one time only. */
		newKey: string | null;
		error: string | null;
	}

	let { keys, spaces, mcpUrl, newKey, error }: Props = $props();

	let keyToRevoke = $state<AiKey | null>(null);
	let revokeForm = $state<HTMLFormElement>();
	let copied = $state(false);

	const formatDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB');

	async function copyKey() {
		if (!newKey) return;
		await navigator.clipboard.writeText(newKey);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	function confirmRevoke() {
		revokeForm?.requestSubmit();
		keyToRevoke = null;
	}
</script>

{#snippet spaceChoices(selected: string[])}
	<fieldset>
		<legend class="text-sm font-medium text-gray-700">Spaces the assistant can use</legend>
		<div class="mt-2 flex flex-wrap gap-x-5 gap-y-2">
			{#each spaces as space (space.id)}
				<label class="flex items-center gap-2 text-sm text-gray-700">
					<input
						type="checkbox"
						name="space"
						value={space.id}
						defaultChecked={selected.includes(space.id)}
						class="rounded border-gray-300 text-primary focus:ring-primary"
					/>
					{space.name}
				</label>
			{/each}
		</div>
	</fieldset>
{/snippet}

<section class="mt-6 rounded-2xl border border-gray-200 bg-white p-6">
	<h2 class="text-lg font-bold text-gray-900">AI keys</h2>
	<p class="mt-2 text-sm text-gray-600">
		A key lets your AI assistant (Claude, Gemini or any other that supports MCP) read the spaces
		you choose and add transactions to them. It joins those spaces as the member
		<em>AI assistant</em> and can only change what it added with the same key.
		<strong>It will see the transactions of every member</strong>, so let them know first.
	</p>

	{#if error}
		<p class="mt-4 text-sm text-red-600" role="alert">{error}</p>
	{/if}

	{#if newKey}
		<div class="mt-4 rounded-lg border border-green-200 bg-green-50 p-4 text-sm" role="status">
			<p class="font-medium text-green-800">Copy the key now: you won't be able to see it again.</p>
			<div class="mt-2 flex flex-wrap items-center gap-2">
				<code class="break-all text-gray-900">{newKey}</code>
				<button type="button" class="btn btn-outline btn-xs" onclick={copyKey}>
					{copied ? 'Copied' : 'Copy'}
				</button>
			</div>
			<p class="mt-3 text-gray-600">
				In your assistant, add an MCP server (in Claude, a custom connector) with the address
				<code class="break-all">{mcpUrl}</code> and the key as
				<em>Authorization: Bearer</em>.
			</p>
		</div>
	{/if}

	{#each keys as key (key.id)}
		<form
			method="POST"
			action="?/updateKey"
			class="mt-4 space-y-3 rounded-lg border border-gray-200 p-4"
			use:enhance={() =>
				({ update }) =>
					update({ reset: false })}
		>
			<input type="hidden" name="id" value={key.id} />
			<div>
				<h3 class="font-medium text-gray-900">{key.name}</h3>
				<p class="text-xs text-gray-500">
					Created {formatDate(key.createdAt)} ·
					{key.lastUsedAt ? `last used ${formatDate(key.lastUsedAt)}` : 'never used'}
				</p>
			</div>
			{@render spaceChoices(key.spaceIds)}
			<div class="flex gap-2">
				<button type="submit" class="btn btn-outline btn-sm">Save spaces</button>
				<button type="button" class="btn btn-ghost btn-sm" onclick={() => (keyToRevoke = key)}>
					Revoke
				</button>
			</div>
		</form>
	{/each}

	{#if spaces.length === 0}
		<p class="mt-4 text-sm text-gray-500">You need to own a space to create a key.</p>
	{:else}
		<form method="POST" action="?/createKey" class="mt-6 space-y-3" use:enhance>
			<label for="key-name" class="block text-sm font-medium text-gray-700">New key name</label>
			<input
				id="key-name"
				name="name"
				class="input-base"
				maxlength="40"
				placeholder="My Claude, Anna's Gemini…"
				autocomplete="off"
				required
			/>
			{@render spaceChoices([])}
			<button type="submit" class="btn btn-primary">Create key</button>
		</form>
	{/if}
</section>

<form bind:this={revokeForm} method="POST" action="?/revokeKey" use:enhance hidden>
	<input type="hidden" name="id" value={keyToRevoke?.id ?? ''} />
</form>

{#if keyToRevoke}
	<ConfirmModal
		title="Revoke key"
		message={`The assistant will stop working with "${keyToRevoke.name}". The transactions it added stay.`}
		confirmLabel="Revoke"
		onConfirm={confirmRevoke}
		onCancel={() => (keyToRevoke = null)}
	/>
{/if}
