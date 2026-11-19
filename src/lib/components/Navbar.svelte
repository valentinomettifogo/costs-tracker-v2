<script lang="ts">
	import { enhance } from '$app/forms';
	import { version } from '$app/environment';
	import { invalidateAll, goto } from '$app/navigation';
	import NotificationBell from '$lib/components/NotificationBell.svelte';
	import { clickOutside } from '$lib/actions';
	import type { Notification } from '$lib/types';
	import { Bell, LogOut, LayoutGrid, BarChart3, Users, UserCog } from 'lucide-svelte';

	interface Props {
		user: { id?: string; email?: string; user_metadata?: Record<string, unknown> } | null;
		role: string | null;
		currentPath: string;
		/** May be a streamed promise (SvelteKit streaming) or a resolved array. */
		notifications: Promise<Notification[]> | Notification[];
	}

	let { user, role, currentPath, notifications }: Props = $props();

	const navLinks = [
		{ href: '/', label: 'Home', short: 'Home', icon: LayoutGrid },
		{ href: '/statistics', label: 'Statistics', short: 'Stats', icon: BarChart3 }
	];

	const meta = $derived((user?.user_metadata ?? {}) as Record<string, string | undefined>);
	const displayName = $derived(meta.full_name ?? meta.name ?? user?.email?.split('@')[0] ?? '');
	const initials = $derived(
		displayName
			.split(' ')
			.map((w) => w[0])
			.slice(0, 2)
			.join('')
			.toUpperCase()
	);
	const activePath = $derived(currentPath.split('?')[0]);

	let isUserMenuOpen = $state(false);
	const closeMenu = () => (isUserMenuOpen = false);

	function handleLogout() {
		return async ({ result }: { result: { type: string; location?: string } }) => {
			await invalidateAll();
			goto(result.type === 'redirect' && result.location ? result.location : '/');
		};
	}
</script>

<!-- Opaque, sticky at top:0: lets iOS tint the status bar from the navbar. -->
<nav class="pt-safe sticky top-0 z-50 border-b border-gray-200 bg-white">
	<div class="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
		<div class="flex items-center">
			<a href="/" class="flex shrink-0 items-center">
				<img src="/images/logo-navbar.png" alt="Bloom Budget" class="h-10 w-auto" />
			</a>

			{#if user}
				<div class="hidden md:ml-8 md:flex md:space-x-1">
					{#each navLinks as link (link.href)}
						<a
							href={link.href}
							class="rounded-lg px-3 py-2 text-sm font-medium transition-colors {activePath === link.href
								? 'bg-primary/10 text-primary'
								: 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'}"
						>
							{link.label}
						</a>
					{/each}
				</div>
			{/if}
		</div>

		<div class="flex items-center gap-2">
			{#if user}
				{#await Promise.resolve(notifications)}
					<!-- Placeholder bell while notifications stream in -->
					<span class="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-400">
						<Bell size={20} />
					</span>
				{:then resolved}
					<NotificationBell notifications={resolved} userId={user.id ?? ''} />
				{/await}

				<div class="relative" use:clickOutside={closeMenu}>
					<button
						type="button"
						onclick={() => (isUserMenuOpen = !isUserMenuOpen)}
						class="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-gray-50 transition-all hover:ring-2 hover:ring-primary/20 focus:outline-none"
						aria-label="Account menu"
					>
						{#if meta.avatar_url}
							<img src={meta.avatar_url} alt={displayName} class="pointer-events-none h-full w-full object-cover" referrerpolicy="no-referrer" />
						{:else}
							<span class="pointer-events-none text-sm font-semibold text-primary">{initials}</span>
						{/if}
					</button>

					{#if isUserMenuOpen}
						<div class="absolute right-0 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-2 shadow-xl">
							<div class="px-4 py-3">
								<p class="text-sm font-semibold text-gray-900">{displayName}</p>
								<p class="truncate text-xs text-gray-500">{user.email}</p>
								<span class="badge badge-ghost badge-sm mt-1 capitalize">{role ?? 'user'}</span>
								<p class="mt-1 font-mono text-[10px] text-gray-400">v {version}</p>
							</div>

							<div class="my-1 border-t border-gray-100"></div>

							<a href="/spaces" class="menu-item text-gray-700 hover:bg-gray-50" onclick={closeMenu}>
								<Users size={16} class="text-gray-400" /> Spaces
							</a>
							<a href="/account" class="menu-item text-gray-700 hover:bg-gray-50" onclick={closeMenu}>
								<UserCog size={16} class="text-gray-400" /> Account
							</a>
							<div class="flex gap-3 px-4 pt-1 pb-2 text-xs text-gray-400">
								<a href="/privacy" class="hover:text-gray-600 hover:underline" onclick={closeMenu}>Privacy</a>
								<a href="/terms" class="hover:text-gray-600 hover:underline" onclick={closeMenu}>Terms</a>
							</div>

							<div class="my-1 border-t border-gray-100"></div>

							<form method="POST" action="/login?/logout" use:enhance={handleLogout}>
								<button type="submit" class="menu-item font-medium text-red-600 hover:bg-red-50">
									<LogOut size={16} /> Logout
								</button>
							</form>
						</div>
					{/if}
				</div>
			{:else}
				<a class="btn btn-primary btn-sm" href="/login?redirectTo={encodeURIComponent(currentPath)}">Login</a>
			{/if}
		</div>
	</div>
</nav>

{#if user}
	<!-- Mobile: bottom navigation bar -->
	<nav class="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white md:hidden">
		<ul class="flex h-[calc(2rem+env(safe-area-inset-bottom,0))] items-stretch justify-around px-2">
			{#each navLinks as link (link.href)}
				<li class="flex-1">
					<a
						href={link.href}
						class="flex h-full flex-col items-center justify-center gap-1 transition-colors {activePath === link.href
							? 'text-primary'
							: 'text-gray-500 hover:text-gray-900'}"
					>
						<link.icon size={20} />
						<span class="text-[10px] font-medium">{link.short}</span>
					</a>
				</li>
			{/each}
		</ul>
	</nav>
{/if}
