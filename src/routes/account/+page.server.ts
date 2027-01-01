import { fail, redirect } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Actions, PageServerLoad } from './$types';
import { clearAuthCookies, getAdminClient } from '$lib/server/auth';
import {
	ClaudeKeyError,
	createKey,
	disconnectClaude,
	listKeys,
	revokeKey,
	setKeySpaces,
	type ClaudeKey
} from '$lib/server/mcp/keys';
import { getClaudeUserId } from '$lib/server/mcp/session';

type OwnedSpace = { id: string; name: string; otherMembers: number };

/**
 * Runs a change to the Claude keys of the logged-in user. Expected problems come
 * back as `keyError`, next to the form.
 */
async function runKeyAction(
	locals: App.Locals,
	change: (admin: SupabaseClient, claudeUserId: string, userId: string) => Promise<string | void>
) {
	const { user } = await locals.safeGetSession();
	if (!user) throw redirect(303, '/login');
	try {
		const admin = getAdminClient();
		const claudeUserId = await getClaudeUserId();
		if (!admin || !claudeUserId) return fail(500, { keyError: 'Service unavailable.' });
		const newKey = await change(admin, claudeUserId, user.id);
		return { newKey: newKey ?? null };
	} catch (err) {
		if (err instanceof ClaudeKeyError) return fail(400, { keyError: err.message });
		console.error('[account] Claude key change failed:', err);
		return fail(500, { keyError: 'Something went wrong. Please try again.' });
	}
}

function readSpaceIds(form: FormData): string[] {
	return [...new Set(form.getAll('space').map(String))];
}

/** Keys and Claude user id; null hides the section (MCP off or not reachable). */
async function loadClaude(admin: SupabaseClient, userId: string) {
	try {
		const claudeUserId = await getClaudeUserId();
		if (!claudeUserId) return null;
		return { claudeUserId, keys: await listKeys(admin, userId) };
	} catch (err) {
		console.error('[account] Claude keys not loaded:', err);
		return null;
	}
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) throw redirect(303, '/login?redirectTo=/account');

	const admin = getAdminClient();
	const mcpUrl = `${url.origin}/mcp`;
	if (!admin)
		return {
			email: user.email ?? '',
			ownedSpaces: [] as OwnedSpace[],
			claudeKeys: null as ClaudeKey[] | null,
			mcpUrl
		};

	const claude = await loadClaude(admin, user.id);

	const { data: spaces } = await admin
		.from('costs_spaces')
		.select('id, name')
		.eq('owner_id', user.id)
		.order('created_at', { ascending: true });

	const spaceIds = (spaces ?? []).map((s: { id: string }) => s.id);

	// Connections RLS only exposes the caller's own rows, so member counts
	// need the admin client.
	const { data: connections } = spaceIds.length
		? await admin
				.from('costs_spaces_connections')
				.select('space_id, user_id')
				.in('space_id', spaceIds)
				.neq('user_id', user.id)
		: { data: [] };

	const counts = new Map<string, number>();
	for (const { space_id, user_id } of (connections ?? []) as Array<{
		space_id: string;
		user_id: string;
	}>) {
		// Claude leaves with the owner's keys, so it never inherits a space.
		if (user_id === claude?.claudeUserId) continue;
		counts.set(space_id, (counts.get(space_id) ?? 0) + 1);
	}

	const ownedSpaces: OwnedSpace[] = (spaces ?? []).map((s: { id: string; name: string }) => ({
		id: s.id,
		name: s.name,
		otherMembers: counts.get(s.id) ?? 0
	}));

	return { email: user.email ?? '', ownedSpaces, claudeKeys: claude?.keys ?? null, mcpUrl };
};

export const actions: Actions = {
	createKey: async ({ request, locals }) => {
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		return runKeyAction(locals, (admin, claudeUserId, userId) =>
			createKey(admin, claudeUserId, userId, name, readSpaceIds(form))
		);
	},

	updateKey: async ({ request, locals }) => {
		const form = await request.formData();
		const keyId = String(form.get('id') ?? '');
		return runKeyAction(locals, (admin, claudeUserId, userId) =>
			setKeySpaces(admin, claudeUserId, userId, keyId, readSpaceIds(form))
		);
	},

	revokeKey: async ({ request, locals }) => {
		const keyId = String((await request.formData()).get('id') ?? '');
		return runKeyAction(locals, (admin, claudeUserId, userId) =>
			revokeKey(admin, claudeUserId, userId, keyId)
		);
	},

	deleteAccount: async ({ request, locals, cookies }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const confirmation = String(form.get('confirmation') ?? '')
			.trim()
			.toLowerCase();
		if (!user.email || confirmation !== user.email.toLowerCase()) {
			return fail(400, { error: 'Type your email address exactly to confirm.' });
		}

		const admin = getAdminClient();
		if (!admin) return fail(500, { error: 'Service unavailable. Please try again later.' });

		// Otherwise Claude could be picked as the new owner of a space.
		try {
			const claudeUserId = await getClaudeUserId();
			if (claudeUserId) {
				const { data: owned, error } = await admin
					.from('costs_spaces')
					.select('id')
					.eq('owner_id', user.id);
				if (error) throw new Error(error.message);
				await disconnectClaude(
					admin,
					claudeUserId,
					owned.map((space) => space.id)
				);
			}
		} catch (err) {
			console.error('[account] disconnecting Claude failed:', user.id, err);
			return fail(500, { error: 'Could not delete your data. Please try again or contact me.' });
		}

		// Transfers/removes app data first: if the auth deletion below fails,
		// re-running this is idempotent and the account can be retried.
		const { error: prepErr } = await admin.rpc('prepare_account_deletion', {
			_user_id: user.id
		});
		if (prepErr) {
			console.error('[account] prepare_account_deletion failed:', user.id, prepErr);
			return fail(500, { error: 'Could not delete your data. Please try again or contact me.' });
		}

		const { error: delErr } = await admin.auth.admin.deleteUser(user.id);
		if (delErr) {
			console.error('[account] auth deleteUser failed:', user.id, delErr);
			return fail(500, {
				error: 'Your data was removed but the login could not be deleted. Please contact me.'
			});
		}

		clearAuthCookies(cookies, locals);
		throw redirect(303, '/?account_deleted=1');
	}
};
