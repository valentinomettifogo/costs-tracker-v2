/**
 * Converts a min/max date string pair (YYYY-MM-DD) from the bootstrap view
 * into a descending list of years for the filter UI. The current year is always
 * there, or on January 1st it would be missing until someone adds a movement.
 */
export function buildAvailableYearsFromRange(
	oldestDate: string | null,
	newestDate: string | null,
	currentYear = new Date().getUTCFullYear()
): number[] {
	const yearOf = (date: string | null) => (date ? Number(date.slice(0, 4)) : currentYear);
	const minYear = Math.min(yearOf(oldestDate), currentYear);
	const maxYear = Math.max(yearOf(newestDate), currentYear);
	const years: number[] = [];
	for (let y = maxYear; y >= minYear; y--) years.push(y);
	return years;
}

// ─── In-memory cache ──────────────────────────────────────────────────────────
// Module-level Map persists across requests in the same server process,
// eliminating redundant Supabase roundtrips on every filter change.
interface CacheEntry<T> { data: T; expiresAt: number }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const _cache = new Map<string, CacheEntry<any>>();

export async function withCache<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
	const now = Date.now();
	const entry = _cache.get(key) as CacheEntry<T> | undefined;
	if (entry && entry.expiresAt > now) return entry.data;
	const data = await fn();
	_cache.set(key, { data, expiresAt: now + ttlMs });
	return data;
}
