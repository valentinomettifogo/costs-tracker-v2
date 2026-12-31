import { redirect } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageServerLoad } from './$types';
import { withCache, buildAvailableYearsFromRange } from '$lib/server/movements';
import {
	aggregateMovements,
	type StatsRow,
	type StatsTotals,
	type CategoryTotal,
	type MonthlyPoint
} from '$lib/server/statistics';
import {
	parseUrlFilters,
	applyMovementFilters,
	toMovementCriteria,
	type ParsedFilters
} from '$lib/server/filters';

const MAX_STATS_ROWS = 5000;

type Category = { id: string; name: string; type: string };

// Same shape and SELECT as v_space_home_bootstrap — all fields fetched so the
// in-memory cache is fully compatible with the homepage cache (same key).
type BootstrapViewRow = {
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

function runStatsQuery(supabase: SupabaseClient, activeSpaceId: string, filters: ParsedFilters) {
	const categoryRelation = filters.type ? 'costs_categories!inner' : 'costs_categories';

	// Lean SELECT: only what aggregation needs — no id, description, user_id, etc.
	const query = supabase
		.from('costs_movements')
		.select(`amount, date, ${categoryRelation}(name, type)`)
		.eq('space_id', activeSpaceId)
		.order('date', { ascending: true });

	return applyMovementFilters(query, toMovementCriteria(filters)).range(0, MAX_STATS_ROWS - 1);
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) throw redirect(303, '/login');

	const activeSpaceId = (user.user_metadata?.active_space_id as string | undefined) ?? null;

	const empty = {
		totals: { income: 0, needs: 0, wants: 0, savings: 0 } as StatsTotals,
		categoryTotals: [] as CategoryTotal[],
		monthlyTrend: [] as MonthlyPoint[],
		categories: [] as Category[],
		availableYears: [] as number[],
		hasActiveSpace: false,
		currency: 'EUR',
		format: 'EN',
		colorNeeds: '#fbbf24',
		colorWants: '#38bdf8',
		colorSavings: '#a78bfa',
		targetNeeds: 50,
		targetWants: 30,
		targetSavings: 20,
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

	if (!activeSpaceId) return empty;

	// Parse filters optimistically (no availableYears validation) so the
	// stats query can run concurrently with the bootstrap query.
	const optimisticFilters = parseUrlFilters(url, {
		optimistic: true,
		defaultToCurrentPeriod: true,
		fallbackToFirstAvailableYear: true
	});

	// Reuse the same cache key as the homepage — warm if the user came from home.
	// Both pages use an identical SELECT so the cached value is always complete.
	const [bootstrap, optimisticResult] = await Promise.all([
		withCache<BootstrapViewRow | null>(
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
				return (data as BootstrapViewRow | null) ?? null;
			}
		),
		runStatsQuery(locals.supabase, activeSpaceId, optimisticFilters)
	]);

	if (!bootstrap) return empty;

	const categories = (bootstrap.categories ?? []) as Category[];
	const availableYears = buildAvailableYearsFromRange(
		bootstrap.oldest_movement_date,
		bootstrap.newest_movement_date
	);

	// Re-parse with the real availableYears: if the optimistic assumption was
	// wrong (e.g. current year has no data → fallback to first available year),
	// re-run the stats query with the corrected filters.
	const filters = parseUrlFilters(url, {
		availableYears,
		defaultToCurrentPeriod: true,
		fallbackToFirstAvailableYear: true
	});

	const optimisticMatched =
		filters.year === optimisticFilters.year &&
		filters.month === optimisticFilters.month &&
		filters.ytd === optimisticFilters.ytd;

	const { data: rawMovements, error: movError } = optimisticMatched
		? optimisticResult
		: await runStatsQuery(locals.supabase, activeSpaceId, filters);
	if (movError) console.error('[stats movements load]', movError);

	// ─── Server-side aggregation ─────────────────────────────────────────────
	// Only the aggregated result reaches the browser — no raw rows serialised.
	const { totals, categoryTotals, monthlyTrend } = aggregateMovements(
		(rawMovements as unknown as StatsRow[]) ?? []
	);

	return {
		totals,
		categoryTotals,
		monthlyTrend,
		categories,
		availableYears,
		hasActiveSpace: true,
		currency: bootstrap.currency ?? 'EUR',
		format: bootstrap.format ?? 'EN',
		colorNeeds: bootstrap.color_needs ?? '#fbbf24',
		colorWants: bootstrap.color_wants ?? '#38bdf8',
		colorSavings: bootstrap.color_savings ?? '#a78bfa',
		targetNeeds: bootstrap.target_needs ?? 50,
		targetWants: bootstrap.target_wants ?? 30,
		targetSavings: bootstrap.target_savings ?? 20,
		filters,
		filterQueryString: new URLSearchParams(url.searchParams).toString()
	};
};
