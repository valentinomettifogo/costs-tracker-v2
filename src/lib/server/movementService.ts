/**
 * Create, update and delete movements. Shared by the web form actions and the
 * MCP server, so both apply the same access checks, sign rules and notifications.
 *
 * Every function takes the admin client, which bypasses RLS: the membership
 * check in here is the ONLY thing protecting other people's spaces. Never trust
 * a space id coming from the caller (user_metadata.active_space_id included:
 * users can edit their own metadata through the Supabase API).
 */
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { isSpaceMember } from './auth';
import { sendPushToUsers } from './push';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = SupabaseClient<any>;

/** NUMERIC(10, 2) upper bound of costs_movements.amount. */
const MAX_AMOUNT = 99_999_999.99;
const RECURRING_TAG = 'recurring';
/** Added to every movement created by an AI assistant, to find them on the site. */
const AI_TAG = 'AI';

export interface MovementInput {
	/** Always positive: the sign comes from the category type. */
	amount: number;
	/** YYYY-MM-DD */
	date: string;
	description: string | null;
	categoryId: string;
	expenseUserId: string | null;
	tags: string[];
	/** Flips the sign given by the category (refunds, corrections). */
	invertSign: boolean;
}

/** The key the AI assistant is using, when the write comes from the MCP server. */
export interface AiKeyOrigin {
	id: string;
	name: string;
}

/** Failure with a message that is safe to show, and the matching HTTP status. */
export class MovementError extends Error {
	constructor(
		readonly status: 400 | 403 | 404 | 500,
		message: string
	) {
		super(message);
		this.name = 'MovementError';
	}
}

/** True only for real calendar dates in YYYY-MM-DD form (rejects 2026-02-31). */
export function isValidIsoDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * One date per month from `date` to December of the same year. Days that do not
 * exist in a shorter month are clamped to its last day.
 */
export function expandRecurringDates(date: string): string[] {
	const [year, month, day] = date.split('-').map(Number);
	return Array.from({ length: 12 - month + 1 }, (_, i) => {
		const targetMonth = month + i;
		const lastDay = new Date(Date.UTC(year, targetMonth, 0)).getUTCDate();
		return new Date(Date.UTC(year, targetMonth - 1, Math.min(day, lastDay)))
			.toISOString()
			.slice(0, 10);
	});
}

const isAiTag = (tag: string) => tag.toUpperCase() === AI_TAG;

export function hasAiTag(tags: string[]): boolean {
	return tags.some(isAiTag);
}

/** Adds AI_TAG once, replacing variants such as "ai": the tag filter is case-sensitive. */
export function withAiTag(tags: string[]): string[] {
	return [...tags.filter((tag) => !isAiTag(tag)), AI_TAG];
}

/** Income is stored positive, every other type negative; invertSign flips it. */
export function signedAmount(amount: number, categoryType: string, invertSign: boolean): number {
	const sign = categoryType === 'income' ? 1 : -1;
	return Math.abs(amount) * sign * (invertSign ? -1 : 1);
}

async function assertSpaceMember(
	admin: AdminClient,
	userId: string,
	spaceId: string
): Promise<void> {
	if (!(await isSpaceMember(admin, userId, spaceId)))
		throw new MovementError(403, 'You do not have access to this space.');
}

// Not cached: a category created a moment ago on another server instance must be accepted.
async function getSpaceCategory(admin: AdminClient, spaceId: string, categoryId: string) {
	const { data, error } = await admin
		.from('costs_categories')
		.select('name, type')
		.eq('id', categoryId)
		.eq('space_id', spaceId)
		.maybeSingle();
	if (error) throw new MovementError(500, error.message);
	if (!data) throw new MovementError(400, 'This category does not belong to the space.');
	return data as { name: string; type: string };
}

function assertValidInput(input: MovementInput): void {
	if (!Number.isFinite(input.amount) || input.amount <= 0 || !input.date || !input.categoryId)
		throw new MovementError(400, 'Amount (positive), date, and category are required.');
	if (input.amount > MAX_AMOUNT) throw new MovementError(400, 'Amount is too large.');
	if (!isValidIsoDate(input.date)) throw new MovementError(400, 'Invalid date.');
}

/**
 * Inserts a movement, or one per remaining month of the year when recurring,
 * then notifies the other members of the space.
 * @param aiKey marks the rows as created with that key, and tags them with AI_TAG
 * @returns the inserted rows, by date
 */
export async function createMovement(
	admin: AdminClient,
	actor: User,
	spaceId: string,
	input: MovementInput,
	recurring: boolean,
	aiKey?: AiKeyOrigin
): Promise<{ id: string; date: string; amount: number }[]> {
	assertValidInput(input);
	const [category] = await Promise.all([
		getSpaceCategory(admin, spaceId, input.categoryId),
		assertSpaceMember(admin, actor.id, spaceId)
	]);

	const amount = signedAmount(input.amount, category.type, input.invertSign);
	const tags = new Set(aiKey ? withAiTag(input.tags) : input.tags);
	if (recurring) tags.add(RECURRING_TAG);
	const dates = recurring ? expandRecurringDates(input.date) : [input.date];

	const { data, error } = await admin
		.from('costs_movements')
		.insert(
			dates.map((date) => ({
				amount,
				date,
				description: input.description,
				category_id: input.categoryId,
				expense_user_id: input.expenseUserId,
				tags: tags.size > 0 ? [...tags] : null,
				space_id: spaceId,
				user_id: actor.id,
				...(aiKey && { ai_key_id: aiKey.id })
			}))
		)
		.select('id, date, amount');
	if (error) throw new MovementError(500, error.message);

	const rows = (data as { id: string; date: string; amount: number }[]).sort((a, b) =>
		a.date.localeCompare(b.date)
	);

	// Best-effort: the movement is saved, a failed notification must not undo that.
	try {
		await dispatchCreationNotifications(admin, actor, {
			actorName: aiKey ? `${getActorName(actor)} (${aiKey.name})` : getActorName(actor),
			spaceId,
			movementId: rows[0]?.id ?? null,
			movementDate: input.date,
			amount,
			description: input.description,
			categoryName: category.name
		});
	} catch (err) {
		console.error('createMovement: notifications failed:', err);
	}

	return rows;
}

/** Overwrites every editable field of one movement of the space. */
export async function updateMovement(
	admin: AdminClient,
	actor: User,
	spaceId: string,
	movementId: string,
	input: MovementInput
): Promise<void> {
	if (!movementId) throw new MovementError(400, 'Invalid data.');
	assertValidInput(input);
	const [category] = await Promise.all([
		getSpaceCategory(admin, spaceId, input.categoryId),
		assertSpaceMember(admin, actor.id, spaceId)
	]);

	const query = admin
		.from('costs_movements')
		.update({
			amount: signedAmount(input.amount, category.type, input.invertSign),
			date: input.date,
			description: input.description,
			category_id: input.categoryId,
			expense_user_id: input.expenseUserId,
			tags: input.tags.length > 0 ? input.tags : null
		})
		.eq('id', movementId)
		.eq('space_id', spaceId);

	const { data, error } = await query.select('id');
	if (error) throw new MovementError(500, error.message);
	if (!data?.length) throw new MovementError(404, 'Movement not found.');
}

/** Deletes one movement of the space. */
export async function deleteMovement(
	admin: AdminClient,
	actor: User,
	spaceId: string,
	movementId: string
): Promise<void> {
	if (!movementId) throw new MovementError(400, 'Invalid ID.');
	await assertSpaceMember(admin, actor.id, spaceId);

	const query = admin
		.from('costs_movements')
		.delete()
		.eq('id', movementId)
		.eq('space_id', spaceId);

	const { data, error } = await query.select('id');
	if (error) throw new MovementError(500, error.message);
	if (!data?.length) throw new MovementError(404, 'Movement not found.');
}

function getActorName(actor: User): string {
	const meta = actor.user_metadata ?? {};
	return (
		meta.full_name ?? meta.name ?? meta.display_name ?? actor.email?.split('@')[0] ?? 'Someone'
	);
}

async function dispatchCreationNotifications(
	admin: AdminClient,
	actor: User,
	payload: {
		actorName: string;
		spaceId: string;
		movementId: string | null;
		movementDate: string | null;
		amount: number;
		description: string | null;
		categoryName: string | null;
	}
) {
	const [{ data: spaceData }, { data: members }] = await Promise.all([
		admin.from('costs_spaces').select('name').eq('id', payload.spaceId).single(),
		admin
			.from('costs_spaces_connections')
			.select('user_id')
			.eq('space_id', payload.spaceId)
			.neq('user_id', actor.id)
	]);

	if (!spaceData || !members?.length) return;

	const memberIds = (members as Array<{ user_id: string }>).map((m) => m.user_id);
	const rows = memberIds.map((userId) => ({
		user_id: userId,
		space_id: payload.spaceId,
		movement_id: payload.movementId,
		movement_date: payload.movementDate,
		actor_id: actor.id,
		actor_name: payload.actorName,
		amount: payload.amount,
		description: payload.description,
		category_name: payload.categoryName,
		space_name: spaceData.name
	}));
	await admin.from('costs_notifications').insert(rows);

	// Counted after the insert so the badge includes this notification
	const { data: unreadRows } = await admin
		.from('costs_notifications')
		.select('user_id')
		.eq('read', false)
		.in('user_id', memberIds);
	const unreadCounts = new Map<string, number>();
	for (const row of (unreadRows ?? []) as Array<{ user_id: string }>) {
		unreadCounts.set(row.user_id, (unreadCounts.get(row.user_id) ?? 0) + 1);
	}

	// Same wording as getNotificationContent() in NotificationBell.svelte
	const formattedAmount = new Intl.NumberFormat('it-IT', {
		style: 'currency',
		currency: 'EUR'
	}).format(payload.amount);
	const title = payload.amount > 0 ? 'New income' : 'New expense';
	const body = `${payload.actorName} added ${formattedAmount} in ${payload.categoryName ?? 'uncategorized'} (${spaceData.name})`;

	await sendPushToUsers(admin, memberIds, (userId) => ({
		title,
		body,
		url: '/',
		tag: `movement-${payload.movementId ?? 'new'}`,
		badgeCount: unreadCounts.get(userId) ?? 1
	}));
}
