/** Aggregation of movements, shared by the statistics page and the MCP server. */

export type StatsTotals = { income: number; needs: number; wants: number; savings: number };
export type CategoryTotal = { name: string; total: number };
export type MonthlyPoint = { label: string; sortKey: string; income: number; costs: number; savings: number };
export type StatsRow = {
	amount: number;
	date: string;
	costs_categories: { name: string; type: string } | null;
};

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Totals per type, per category and per month. Expenses and savings are stored
 * negative and come out positive here.
 */
export function aggregateMovements(rows: StatsRow[]): {
	totals: StatsTotals;
	categoryTotals: CategoryTotal[];
	monthlyTrend: MonthlyPoint[];
} {
	const totals: StatsTotals = { income: 0, needs: 0, wants: 0, savings: 0 };
	const catMap = new Map<string, number>();
	const monthMap = new Map<string, MonthlyPoint>();

	for (const m of rows) {
		const type = m.costs_categories?.type;
		const catName = m.costs_categories?.name ?? 'Uncategorized';
		const sortKey = m.date.slice(0, 7); // "YYYY-MM"

		if (type === 'income') totals.income += m.amount;
		else if (type === 'needs') totals.needs -= m.amount;
		else if (type === 'wants') totals.wants -= m.amount;
		else if (type === 'savings') totals.savings -= m.amount;

		if (type !== 'income') {
			catMap.set(catName, (catMap.get(catName) ?? 0) - m.amount);
		}

		if (!monthMap.has(sortKey)) {
			const mo = parseInt(sortKey.slice(5), 10);
			const label = `${MONTH_ABBR[mo - 1]} ${sortKey.slice(2, 4)}`;
			monthMap.set(sortKey, { label, sortKey, income: 0, costs: 0, savings: 0 });
		}
		const point = monthMap.get(sortKey)!;
		if (type === 'income') point.income += m.amount;
		else if (type === 'needs' || type === 'wants') point.costs -= m.amount;
		else if (type === 'savings') point.savings -= m.amount;
	}

	const categoryTotals: CategoryTotal[] = Array.from(catMap.entries())
		.map(([name, total]) => ({ name, total }))
		.sort((a, b) => b.total - a.total);

	const monthlyTrend: MonthlyPoint[] = Array.from(monthMap.values())
		.sort((a, b) => a.sortKey.localeCompare(b.sortKey))
		.map(p => ({ ...p, income: Math.round(p.income), costs: Math.round(p.costs), savings: Math.round(p.savings) }));

	return { totals, categoryTotals, monthlyTrend };
}
