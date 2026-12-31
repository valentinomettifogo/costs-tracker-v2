import { fail, redirect } from '@sveltejs/kit';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import type { Actions, PageServerLoad } from './$types';
import { getAdminClient } from '$lib/server/auth';
import {
	MovementError,
	createMovement,
	updateMovement,
	deleteMovement,
	type MovementInput
} from '$lib/server/movementService';
import { withCache, buildAvailableYearsFromRange } from '$lib/server/movements';
import {
	parseUrlFilters,
	applyMovementFilters,
	toMovementCriteria,
	type ParsedFilters
} from '$lib/server/filters';

const DEFAULT_LIMIT = 20;
const PAGE_STEP = 20;
const MAX_LIMIT = 200;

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

type HomeBootstrapViewRow = {
	space_id: string;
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
	categories: Category[] | null;
	members_map: Record<string, string> | null;
	oldest_movement_date: string | null;
	newest_movement_date: string | null;
};

export type MovementRow = {
	id: string;
	amount: number;
	date: string;
	description: string | null;
	user_id: string | null;
	expense_user_id: string | null;
	tags: string[] | null;
	category_id: string | null;
	costs_categories: { id: string; name: string; type: string } | null;
};

function runMovementsQuery(
	supabase: SupabaseClient,
	activeSpaceId: string,
	filters: ParsedFilters,
	limit: number
) {
	const categoryRelation = filters.type ? 'costs_categories!inner' : 'costs_categories';

	const query = supabase
		.from('costs_movements')
		.select(
			`id, amount, date, description, user_id, expense_user_id, tags, category_id, ${categoryRelation}(id, name, type)`,
			{ count: 'exact' }
		)
		.eq('space_id', activeSpaceId)
		.order('date', { ascending: false });

	return applyMovementFilters(query, toMovementCriteria(filters)).range(0, limit - 1);
}

// Fetches the `amount` of every row matching the filters (no pagination) so the
// net total reflects the full filtered set, not just the loaded page. Mirrors
// the fetch-and-sum pattern used by the statistics page.
async function fetchFilteredTotal(
	supabase: SupabaseClient,
	activeSpaceId: string,
	filters: ParsedFilters
): Promise<number> {
	const categoryRelation = filters.type ? 'costs_categories!inner' : 'costs_categories';

	const query = supabase
		.from('costs_movements')
		.select(`amount, ${categoryRelation}(type)`)
		.eq('space_id', activeSpaceId);

	const { data, error } = await applyMovementFilters(query, toMovementCriteria(filters));
	if (error) {
		console.error('[filtered total]', error);
		return 0;
	}

	return ((data as unknown as { amount: number }[]) ?? []).reduce((sum, r) => sum + r.amount, 0);
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();

	const empty = {
		activeSpace: null as Space | null,
		categories: [] as Category[],
		availableYears: [] as number[],
		membersMap: {} as Record<string, string>,
		movements: [] as MovementRow[],
		totalMovements: 0,
		filteredTotal: 0,
		limit: DEFAULT_LIMIT,
		pageStep: PAGE_STEP,
		filters: {
			year: null as number | null,
			month: null as number | null,
			ytd: false,
			categoryIds: [] as string[],
			type: null as 'needs' | 'wants' | 'income' | 'savings' | null,
			query: '',
			tag: null as string | null
		},
		filterQueryString: ''
	};

	if (!user) return empty;

	const activeSpaceId = (user.user_metadata?.active_space_id as string | undefined) ?? null;
	if (!activeSpaceId) return empty;

	const limitParam = parseInt(url.searchParams.get('limit') ?? String(DEFAULT_LIMIT), 10);
	const limit =
		isNaN(limitParam) || limitParam < DEFAULT_LIMIT
			? DEFAULT_LIMIT
			: Math.min(limitParam, MAX_LIMIT);

	// Parse filters optimistically (no availableYears validation) so the
	// movements query can run concurrently with the bootstrap query.
	const optimisticFilters = parseUrlFilters(url, {
		optimistic: true,
		defaultToCurrentPeriod: true
	});

	// Read home bootstrap data from a single view query. This collapses
	// membership + space + categories + movement year-range lookups.
	const [bootstrap, optimisticResult, optimisticTotal] = await Promise.all([
		withCache<HomeBootstrapViewRow | null>(
			`home-bootstrap:${user.id}:${activeSpaceId}`,
			60_000,
			async () => {
				const { data } = await locals.supabase
					.from('v_space_home_bootstrap')
					.select(
						'space_id, name, currency, format, owner_id, color_needs, color_wants, color_savings, target_needs, target_wants, target_savings, categories, members_map, oldest_movement_date, newest_movement_date'
					)
					.eq('space_id', activeSpaceId)
					.maybeSingle();
				return (data as HomeBootstrapViewRow | null) ?? null;
			}
		),
		runMovementsQuery(locals.supabase, activeSpaceId, optimisticFilters, limit),
		fetchFilteredTotal(locals.supabase, activeSpaceId, optimisticFilters)
	]);

	if (!bootstrap) return empty;

	const space: Space = {
		id: bootstrap.space_id,
		name: bootstrap.name,
		currency: bootstrap.currency,
		format: bootstrap.format,
		owner_id: bootstrap.owner_id,
		color_needs: bootstrap.color_needs,
		color_wants: bootstrap.color_wants,
		color_savings: bootstrap.color_savings,
		target_needs: bootstrap.target_needs,
		target_wants: bootstrap.target_wants,
		target_savings: bootstrap.target_savings
	};
	const categories = (bootstrap.categories ?? []) as Category[];
	const availableYears = buildAvailableYearsFromRange(
		bootstrap.oldest_movement_date,
		bootstrap.newest_movement_date
	);
	const membersMap = bootstrap.members_map ?? {};

	// Re-parse with the real availableYears: if the optimistic assumption was
	// wrong (e.g. no movements in the current year, or an out-of-range explicit
	// year param), re-run the movements query with the corrected filters.
	const filters = parseUrlFilters(url, {
		availableYears,
		defaultToCurrentPeriod: true
	});

	const optimisticMatched =
		filters.year === optimisticFilters.year &&
		filters.month === optimisticFilters.month &&
		filters.ytd === optimisticFilters.ytd;

	const { data: movements, count, error: movError } = optimisticMatched
		? optimisticResult
		: await runMovementsQuery(locals.supabase, activeSpaceId, filters, limit);
	if (movError) console.error('[movements load]', movError);

	const filteredTotal = optimisticMatched
		? optimisticTotal
		: await fetchFilteredTotal(locals.supabase, activeSpaceId, filters);

	const filterParams = new URLSearchParams(url.searchParams);
	filterParams.delete('limit');

	return {
		activeSpace: space as Space,
		categories: (categories as Category[]) ?? [],
		availableYears,
		membersMap,
		userId: user.id,
		movements: (movements as unknown as MovementRow[]) ?? [],
		totalMovements: count ?? 0,
		filteredTotal,
		limit,
		pageStep: PAGE_STEP,
		filters,
		filterQueryString: filterParams.toString()
	};
};

// ─── Shared action utilities ──────────────────────────────────────────────────

/**
 * Runs a movement write on the active space of the logged-in user and turns
 * MovementError into the form failure the page expects.
 */
async function runMovementAction(
	locals: App.Locals,
	movementAction: 'create' | 'update' | 'delete',
	write: (admin: SupabaseClient, user: User, spaceId: string) => Promise<void>
) {
	const { user } = await locals.safeGetSession();
	if (!user) throw redirect(303, '/login');
	const activeSpaceId = user.user_metadata?.active_space_id as string | undefined;
	if (!activeSpaceId) return fail(400, { movementError: 'No active space.' });
	const admin = getAdminClient();
	if (!admin) return fail(500, { movementError: 'Service unavailable.' });

	try {
		await write(admin, user, activeSpaceId);
	} catch (err) {
		if (err instanceof MovementError) return fail(err.status, { movementError: err.message });
		throw err;
	}
	return { movementSuccess: true, movementAction };
}

function getMovementId(formData: FormData): string {
	return String(formData.get('id') ?? '').trim();
}

function parseMovementForm(formData: FormData): MovementInput {
	return {
		amount: parseFloat(String(formData.get('amount') ?? '').replace(',', '.')),
		date: String(formData.get('date') ?? '').trim(),
		description: String(formData.get('description') ?? '').trim() || null,
		categoryId: String(formData.get('category_id') ?? '').trim(),
		expenseUserId: String(formData.get('expense_user_id') ?? '').trim() || null,
		tags: String(formData.get('tags') ?? '')
			.split(',')
			.map((t) => t.trim())
			.filter(Boolean),
		invertSign: formData.get('invert_sign') === 'on'
	};
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export const actions: Actions = {
	createMovement: async ({ request, locals }) =>
		runMovementAction(locals, 'create', async (admin, user, spaceId) => {
			const formData = await request.formData();
			const recurring = formData.get('recurring') === 'on';
			await createMovement(admin, user, spaceId, parseMovementForm(formData), recurring);
		}),

	updateMovement: async ({ request, locals }) =>
		runMovementAction(locals, 'update', async (admin, user, spaceId) => {
			const formData = await request.formData();
			await updateMovement(admin, user, spaceId, getMovementId(formData), parseMovementForm(formData));
		}),

	deleteMovement: async ({ request, locals }) =>
		runMovementAction(locals, 'delete', async (admin, user, spaceId) => {
			await deleteMovement(admin, user, spaceId, getMovementId(await request.formData()));
		})
};
