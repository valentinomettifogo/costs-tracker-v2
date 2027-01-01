import type { SupabaseClient, User } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
	createMovement,
	deleteMovement,
	expandRecurringDates,
	isValidIsoDate,
	signedAmount,
	updateMovement,
	withAiTag
} from '../src/lib/server/movementService';

describe('signedAmount', () => {
	it.each([
		['income', false, 10],
		['needs', false, -10],
		['wants', false, -10],
		['savings', false, -10],
		['income', true, -10],
		['needs', true, 10]
	])('%s with invertSign %s gives %d', (type, invertSign, expected) => {
		expect(signedAmount(10, type, invertSign)).toBe(expected);
	});
});

describe('withAiTag', () => {
	it('adds the tag after the others', () => expect(withAiTag(['trip'])).toEqual(['trip', 'AI']));
	it('never doubles it, whatever the case', () =>
		expect(withAiTag(['ai', 'AI'])).toEqual(['AI']));
});

describe('expandRecurringDates', () => {
	it('covers every month left, clamping to the end of short months', () => {
		expect(expandRecurringDates('2027-01-31').slice(0, 4)).toEqual([
			'2027-01-31',
			'2027-02-28',
			'2027-03-31',
			'2027-04-30'
		]);
		expect(expandRecurringDates('2027-01-31')).toHaveLength(12);
	});

	it('uses February 29 in leap years', () => {
		expect(expandRecurringDates('2028-01-30')[1]).toBe('2028-02-29');
	});

	it('gives one date in December', () => {
		expect(expandRecurringDates('2027-12-05')).toEqual(['2027-12-05']);
	});
});

describe('isValidIsoDate', () => {
	it.each(['2026-02-31', '2027-02-29', '2027-13-01', '01/02/2027', '2027-1-1', ''])(
		'rejects "%s"',
		(value) => expect(isValidIsoDate(value)).toBe(false)
	);
	it('accepts a leap day', () => expect(isValidIsoDate('2028-02-29')).toBe(true));
});

/**
 * Admin client where the category exists but the user is not a member. Any write
 * throws, so a missing membership check fails the test.
 */
function adminWithoutMembership(): SupabaseClient {
	const forbidWrite = () => {
		throw new Error('write reached without a membership check');
	};
	const from = (table: string) => {
		const query = {
			select: () => query,
			eq: () => query,
			insert: forbidWrite,
			update: forbidWrite,
			delete: forbidWrite,
			maybeSingle: async () => ({
				data: table === 'costs_categories' ? { name: 'Food', type: 'needs' } : null,
				error: null
			})
		};
		return query;
	};
	return { from } as unknown as SupabaseClient;
}

describe('a user outside the space', () => {
	const outsider = { id: 'outsider', user_metadata: { active_space_id: 'space' } } as unknown as User;
	const input = {
		amount: 5,
		date: '2027-01-01',
		description: null,
		categoryId: 'category',
		expenseUserId: null,
		tags: [],
		invertSign: false
	};
	const forbidden = expect.objectContaining({ status: 403 });

	it('cannot create', () =>
		expect(
			createMovement(adminWithoutMembership(), outsider, 'space', input, false)
		).rejects.toEqual(forbidden));
	it('cannot update', () =>
		expect(
			updateMovement(adminWithoutMembership(), outsider, 'space', 'movement', input)
		).rejects.toEqual(forbidden));
	it('cannot delete', () =>
		expect(
			deleteMovement(adminWithoutMembership(), outsider, 'space', 'movement')
		).rejects.toEqual(forbidden));
});
