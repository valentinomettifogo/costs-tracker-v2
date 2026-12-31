import { expect, it } from 'vitest';
import { aggregateMovements } from '../src/lib/server/statistics';

it('sums per type, category and month, with refunds lowering the expense', () => {
	const food = { name: 'Food', type: 'needs' };
	const result = aggregateMovements([
		{ amount: 1000, date: '2026-12-01', costs_categories: { name: 'Salary', type: 'income' } },
		{ amount: -50, date: '2026-12-02', costs_categories: food },
		{ amount: 10, date: '2026-12-03', costs_categories: food },
		{ amount: -20, date: '2027-01-01', costs_categories: { name: 'Fund', type: 'savings' } }
	]);
	expect(result.totals).toEqual({ income: 1000, needs: 40, wants: 0, savings: 20 });
	expect(result.categoryTotals).toEqual([
		{ name: 'Food', total: 40 },
		{ name: 'Fund', total: 20 }
	]);
	expect(result.monthlyTrend.map((p) => [p.sortKey, p.income, p.costs, p.savings])).toEqual([
		['2026-12', 1000, 40, 0],
		['2027-01', 0, 0, 20]
	]);
});
