/**
 * Shared URL-filter parsing utilities used by the home and statistics page
 * load functions. Centralises the duplicated year/month/ytd/type/tag logic.
 */

export const VALID_TYPES = ['needs', 'wants', 'income', 'savings'] as const;
export type CategoryType = (typeof VALID_TYPES)[number];

export interface ParsedFilters {
	year: number | null;
	month: number | null;
	ytd: boolean;
	/** Empty array means "no category filter" (show all). */
	categoryIds: string[];
	type: CategoryType | null;
	query: string;
	tag: string | null;
}

interface ParseFilterOptions {
	/** Required unless `optimistic` is set. */
	availableYears?: number[];
	/**
	 * When true, skip validation against availableYears: assume the current
	 * year has data and accept any plausible explicit year param. Lets callers
	 * start the movements query in parallel with the bootstrap query, then
	 * re-parse with real availableYears and correct only if the result differs.
	 */
	optimistic?: boolean;
	/**
	 * When true (statistics page), ytd defaults to true if neither year nor
	 * month params are present.
	 */
	defaultYtd?: boolean;
	/**
	 * When true (home page), month defaults to the current month when neither
	 * year nor month params are present and a year was resolved.
	 */
	defaultToCurrentPeriod?: boolean;
	/**
	 * When true (statistics page), fall back to the first available year if the
	 * current year has no data.
	 */
	fallbackToFirstAvailableYear?: boolean;
}

export function parseUrlFilters(url: URL, options: ParseFilterOptions): ParsedFilters {
	const {
		availableYears = [],
		optimistic = false,
		defaultYtd = false,
		defaultToCurrentPeriod = false,
		fallbackToFirstAvailableYear = false
	} = options;

	const yearRaw = url.searchParams.get('year')?.trim() ?? '';
	const monthRaw = url.searchParams.get('month')?.trim() ?? '';
	const hasYearParam = url.searchParams.has('year');
	const hasMonthParam = url.searchParams.has('month');

	const today = new Date();
	const currentYear = today.getUTCFullYear();
	const currentMonth = today.getUTCMonth() + 1;

	const ytd = monthRaw === 'ytd' || (defaultYtd && !hasYearParam && !hasMonthParam);

	// Allow multiple `category` params; validate each to a reasonable length.
	const categoryIds = url.searchParams
		.getAll('category')
		.map((id) => id.trim())
		.filter((id) => id.length > 0 && id.length <= 36);
	const query = (url.searchParams.get('q')?.trim().toLowerCase() ?? '').slice(0, 100);
	const tag = (url.searchParams.get('tag')?.trim() ?? '').slice(0, 40) || null;

	const typeRaw = url.searchParams.get('type')?.trim().toLowerCase() ?? '';
	const type: CategoryType | null = (VALID_TYPES as readonly string[]).includes(typeRaw)
		? (typeRaw as CategoryType)
		: null;

	const parsedYear = Number.parseInt(yearRaw, 10);
	const parsedMonth = Number.parseInt(monthRaw, 10);

	let year =
		Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
			? parsedYear
			: null;

	// Year defaults when no explicit year param
	if (!hasYearParam) {
		if (optimistic || availableYears.includes(currentYear)) {
			year = currentYear;
		} else if (fallbackToFirstAvailableYear) {
			year = availableYears[0] ?? null;
		}
	}
	if (!optimistic && year && !availableYears.includes(year)) year = null;

	const parsedMonthNum =
		!ytd && Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12
			? parsedMonth
			: null;

	let month: number | null;
	if (ytd || !year) {
		month = null;
	} else if (!hasYearParam && !hasMonthParam && defaultToCurrentPeriod) {
		// Home page default: when arriving with no params, show the current month
		month = currentMonth;
	} else {
		month = parsedMonthNum;
	}

	return { year, month, ytd, categoryIds, type, query, tag };
}

export type MovementSearchFilter =
	| { mode: 'description'; pattern: string }
	| { mode: 'combined'; filter: string };

const AMOUNT_SEARCH_PATTERN = /^-?\d{1,8}([.,]\d{1,2})?$/;

/**
 * Builds the filter for the shared search box. Plain text always matches the
 * description column. A term that looks like a bare amount (e.g. "45" or
 * "45,50") also matches the movement amount exactly, in both signs, since
 * expenses are stored as negative values. The strict numeric whitelist keeps
 * the term safe to embed in a PostgREST `.or()` filter string (no commas or
 * parens that would break its comma-separated condition list).
 */
export function buildMovementSearchFilter(searchTerm: string): MovementSearchFilter | null {
	if (!searchTerm) return null;

	if (!AMOUNT_SEARCH_PATTERN.test(searchTerm)) {
		return { mode: 'description', pattern: `%${searchTerm}%` };
	}

	const normalized = searchTerm.replace(',', '.');
	const absValue = Math.abs(Number.parseFloat(normalized)).toFixed(2);

	return {
		mode: 'combined',
		filter: `description.ilike.%${normalized}%,amount.eq.${absValue},amount.eq.-${absValue}`
	};
}

export function buildDateRange(
	year: number | null,
	month: number | null,
	ytd: boolean,
	currentYear: number,
	todayIso: string
): { fromDate: string | null; toDate: string | null } {
	if (ytd) {
		const ytdYear = year ?? currentYear;
		return {
			fromDate: `${ytdYear}-01-01`,
			toDate: ytdYear === currentYear ? todayIso : `${ytdYear}-12-31`
		};
	}
	if (year && month) {
		const monthPadded = String(month).padStart(2, '0');
		const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
		return {
			fromDate: `${year}-${monthPadded}-01`,
			toDate: `${year}-${monthPadded}-${String(lastDay).padStart(2, '0')}`
		};
	}
	if (year) {
		return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
	}
	return { fromDate: null, toDate: null };
}

/** Filters for a costs_movements query, with the period resolved to dates. */
export interface MovementCriteria {
	fromDate: string | null;
	toDate: string | null;
	categoryIds: string[];
	type: CategoryType | null;
	query: string;
	tag: string | null;
}

/** Resolves the year/month/ytd of the URL filters to a date range. */
export function toMovementCriteria(filters: ParsedFilters): MovementCriteria {
	const today = new Date();
	const range = buildDateRange(
		filters.year,
		filters.month,
		filters.ytd,
		today.getUTCFullYear(),
		today.toISOString().slice(0, 10)
	);
	return { ...range, categoryIds: filters.categoryIds, type: filters.type, query: filters.query, tag: filters.tag };
}

// Minimal chainable shape shared by the costs_movements query builders so the
// filter helper can stay generic without depending on internal Supabase types.
interface MovementFilterBuilder {
	gte(column: string, value: string): this;
	lte(column: string, value: string): this;
	in(column: string, values: string[]): this;
	eq(column: string, value: string): this;
	ilike(column: string, pattern: string): this;
	or(filters: string): this;
	contains(column: string, value: string[]): this;
}

/**
 * Applies the filters to a costs_movements query. Used by the home page, the
 * statistics page and the MCP server so they never diverge. Filtering by type
 * needs `costs_categories!inner` in the select.
 */
export function applyMovementFilters<T extends MovementFilterBuilder>(
	query: T,
	criteria: MovementCriteria
): T {
	let q = query;
	if (criteria.fromDate) q = q.gte('date', criteria.fromDate);
	if (criteria.toDate) q = q.lte('date', criteria.toDate);
	if (criteria.categoryIds.length > 0) q = q.in('category_id', criteria.categoryIds);
	if (criteria.type) q = q.eq('costs_categories.type', criteria.type);
	const search = buildMovementSearchFilter(criteria.query);
	if (search) q = search.mode === 'combined' ? q.or(search.filter) : q.ilike('description', search.pattern);
	if (criteria.tag) q = q.contains('tags', [criteria.tag]);
	return q;
}
