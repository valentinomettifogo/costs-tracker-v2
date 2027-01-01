import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getAdminClient, isSpaceMember } from '$lib/server/auth';
import { disconnectClaude } from '$lib/server/mcp/keys';
import { getClaudeUserId } from '$lib/server/mcp/session';

type Space = {
	id: string;
	name: string;
	currency: string;
	format: string;
	owner_id: string;
	color_needs: string;
	color_wants: string;
	color_savings: string;
	target_needs: number;
	target_wants: number;
	target_savings: number;
};

type Category = {
	id: string;
	name: string;
	type: string;
	space_id: string;
};

type Member = {
	id: string;
	email: string;
};

type Invite = {
	id: string;
	expires_at: string;
};

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) throw redirect(303, '/login');

	// Verify access to the space
	const { data: conn } = await locals.supabase
		.from('costs_spaces_connections')
		.select('space_id')
		.eq('space_id', params.id)
		.eq('user_id', user.id)
		.maybeSingle();

	if (!conn) throw error(403, 'You do not have access to this space.');

	const { data: space } = await locals.supabase
		.from('costs_spaces')
		.select('id, name, currency, format, owner_id, color_needs, color_wants, color_savings, target_needs, target_wants, target_savings')
		.eq('id', params.id)
		.single();

	if (!space) throw error(404, 'Space not found.');

	const { data: categories } = await locals.supabase
		.from('costs_categories')
		.select('id, name, type, space_id')
		.eq('space_id', params.id)
		.order('name');

	const admin = getAdminClient();

	// Load member emails for all users in this space
	const membersMap: Record<string, string> = {};
	if (admin) {
		const { data: connections } = await admin
			.from('costs_spaces_connections')
			.select('user_id')
			.eq('space_id', params.id);

		if (connections) {
			await Promise.all(
				connections.map(async (c: { user_id: string }) => {
					const { data } = await admin.auth.admin.getUserById(c.user_id);
					if (data.user?.email) membersMap[c.user_id] = data.user.email;
				})
			);
		}
	}

	let members: Member[] = [];
	let activeInvite: Invite | null = null;

	if (space.owner_id === user.id) {
		members = Object.entries(membersMap).map(([id, email]) => ({ id, email }));

		if (admin) {
			const { data: invite } = await admin
				.from('costs_space_invites')
				.select('id, expires_at')
				.eq('space_id', params.id)
				.eq('is_active', true)
				.gt('expires_at', new Date().toISOString())
				.order('created_at', { ascending: false })
				.limit(1)
				.maybeSingle();

			activeInvite = invite ?? null;
		}
	}

	return {
		space: space as Space,
		categories: (categories as Category[]) ?? [],
		userId: user.id,
		members,
		activeInvite,
		origin: url.origin
	};
};

export const actions: Actions = {
	updateSpace: async ({ request, locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		const currency = String(form.get('currency') ?? '').trim();
		const format = String(form.get('format') ?? '').trim();
		const color_needs = String(form.get('color_needs') ?? '').trim();
		const color_wants = String(form.get('color_wants') ?? '').trim();
		const color_savings = String(form.get('color_savings') ?? '').trim();
		const target_needs = parseInt(String(form.get('target_needs') ?? '50'), 10);
		const target_wants = parseInt(String(form.get('target_wants') ?? '30'), 10);
		const target_savings = parseInt(String(form.get('target_savings') ?? '20'), 10);

		if (!name) return fail(400, { error: 'Name is required.' });

		const hexColor = /^#[0-9a-fA-F]{6}$/;
		if (!hexColor.test(color_needs) || !hexColor.test(color_wants) || !hexColor.test(color_savings))
			return fail(400, { error: 'Invalid color format.' });

		if ([target_needs, target_wants, target_savings].some((v) => isNaN(v) || v < 0 || v > 100))
			return fail(400, { error: 'Targets must be between 0 and 100.' });

		const admin = getAdminClient();
		if (!admin) return fail(500, { error: 'Service unavailable.' });
		if (!(await isSpaceMember(admin, user.id, params.id)))
			return fail(403, { error: 'Not authorized.' });

		const { error: err } = await admin
			.from('costs_spaces')
			.update({ name, currency, format, color_needs, color_wants, color_savings, target_needs, target_wants, target_savings })
			.eq('id', params.id);

		if (err) return fail(500, { error: err.message });

		return { success: 'Space updated.' };
	},

	createCategory: async ({ request, locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		const type = String(form.get('type') ?? '').trim();

		if (!name || !type) return fail(400, { categoryError: 'Name and type are required.' });

		const admin = getAdminClient();
		if (!admin) return fail(500, { categoryError: 'Service unavailable.' });
		if (!(await isSpaceMember(admin, user.id, params.id)))
			return fail(403, { categoryError: 'Not authorized.' });

		const { error: err } = await admin
			.from('costs_categories')
			.insert({ name, type, space_id: params.id });

		if (err) return fail(500, { categoryError: err.message });

		return {};
	},

	updateCategory: async ({ request, locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const name = String(form.get('name') ?? '').trim();
		const type = String(form.get('type') ?? '').trim();

		if (!id || !name || !type) return fail(400, { categoryError: 'Name and type are required.' });

		const admin = getAdminClient();
		if (!admin) return fail(500, { categoryError: 'Service unavailable.' });

		if (!(await isSpaceMember(admin, user.id, params.id)))
			return fail(403, { categoryError: 'Not authorized.' });

		// Verify the category belongs to this space
		const { data: cat } = await admin
			.from('costs_categories')
			.select('space_id')
			.eq('id', id)
			.single();

		if (!cat || cat.space_id !== params.id) return fail(403, { categoryError: 'Not authorized.' });

		const { error: err } = await admin
			.from('costs_categories')
			.update({ name, type })
			.eq('id', id);

		if (err) return fail(500, { categoryError: err.message });

		return {};
	},

	deleteCategory: async ({ request, locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const id = String(form.get('id') ?? '');

		const admin = getAdminClient();
		if (!admin) return fail(500, { categoryError: 'Service unavailable.' });

		// Owner only, like the button in the page.
		const { data: space } = await admin
			.from('costs_spaces')
			.select('owner_id')
			.eq('id', params.id)
			.single();
		if (!space || space.owner_id !== user.id)
			return fail(403, { categoryError: 'Not authorized.' });

		const { error: err } = await admin
			.from('costs_categories')
			.delete()
			.eq('id', id)
			.eq('space_id', params.id);
		if (err) return fail(500, { categoryError: err.message });

		return {};
	},

	generateInvite: async ({ locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const admin = getAdminClient();
		if (!admin) return fail(500, { error: 'Service unavailable.' });

		const { data: space } = await admin
			.from('costs_spaces')
			.select('owner_id')
			.eq('id', params.id)
			.single();

		if (!space || space.owner_id !== user.id) return fail(403, { error: 'Not authorized.' });

		// Disable all previous invites for this space
		await admin
			.from('costs_space_invites')
			.update({ is_active: false })
			.eq('space_id', params.id);

		const expiresAt = new Date();
		expiresAt.setDate(expiresAt.getDate() + 7);

		const { error: err } = await admin
			.from('costs_space_invites')
			.insert({ space_id: params.id, created_by: user.id, expires_at: expiresAt.toISOString() });

		if (err) return fail(500, { error: err.message });

		return {};
	},

	revokeInvite: async ({ locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const admin = getAdminClient();
		if (!admin) return fail(500, { error: 'Service unavailable.' });

		const { data: space } = await admin
			.from('costs_spaces')
			.select('owner_id')
			.eq('id', params.id)
			.single();

		if (!space || space.owner_id !== user.id) return fail(403, { error: 'Not authorized.' });

		await admin
			.from('costs_space_invites')
			.update({ is_active: false })
			.eq('space_id', params.id);

		return {};
	},

	removeMember: async ({ request, locals, params }) => {
		const { user } = await locals.safeGetSession();
		if (!user) throw redirect(303, '/login');

		const form = await request.formData();
		const targetUserId = String(form.get('userId') ?? '');

		if (!targetUserId) return fail(400, { error: 'User not specified.' });

		const admin = getAdminClient();
		if (!admin) return fail(500, { error: 'Service unavailable.' });

		const { data: space } = await admin
			.from('costs_spaces')
			.select('owner_id')
			.eq('id', params.id)
			.single();

		if (!space || space.owner_id !== user.id) return fail(403, { error: 'Not authorized.' });
		if (targetUserId === space.owner_id)
			return fail(400, { error: 'You cannot remove the owner.' });
		if (targetUserId === (await getClaudeUserId())) {
			await disconnectClaude(admin, targetUserId, [params.id]);
			return {};
		}

		await admin
			.from('costs_spaces_connections')
			.delete()
			.eq('space_id', params.id)
			.eq('user_id', targetUserId);

		return {};
	}
};
