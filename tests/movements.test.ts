import { expect, it } from 'vitest';
import { buildAvailableYearsFromRange } from '../src/lib/server/movements';

it('includes the current year before it has any movement', () => {
	expect(buildAvailableYearsFromRange('2025-03-01', '2026-12-31', 2027)).toEqual([2027, 2026, 2025]);
});

it('keeps future years that already have movements', () => {
	expect(buildAvailableYearsFromRange('2027-01-01', '2028-01-01', 2027)).toEqual([2028, 2027]);
});

it('offers the current year in an empty space', () => {
	expect(buildAvailableYearsFromRange(null, null, 2027)).toEqual([2027]);
});
