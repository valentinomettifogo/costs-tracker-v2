/**
 * The tools Claude gets. Limits: a key reads everything in its own spaces, but
 * edits and deletes only the movements created with that same key, and it cannot
 * manage spaces, members or categories.
 */
import {
	applyMovementFilters,
	VALID_TYPES,
	type CategoryType,
	type MovementCriteria
} from '../filters';
import {
	MovementError,
	createMovement,
	deleteMovement,
	isValidIsoDate,
	updateMovement,
	type MovementInput
} from '../movementService';
import { aggregateMovements, type StatsRow } from '../statistics';
import { ToolError, type Tool, type ToolArguments } from './protocol';
import type { AuthenticatedKey } from './keys';
import type { ClaudeSession } from './session';

export interface McpContext extends ClaudeSession {
	key: AuthenticatedKey;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
// Supabase returns at most 1000 rows per request by default.
const PAGE_SIZE = 1000;

const MOVEMENT_COLUMNS =
	'id, date, amount, description, tags, user_id, expense_user_id, category_id, claude_key_id';

interface Space {
	space_id: string;
	name: string;
	currency: string;
	target_needs: number;
	target_wants: number;
	target_savings: number;
	categories: { id: string; name: string; type: CategoryType }[];
	members_map: Record<string, string>;
	oldest_movement_date: string | null;
	newest_movement_date: string | null;
}

interface MovementRecord {
	id: string;
	date: string;
	amount: number;
	description: string | null;
	tags: string[] | null;
	user_id: string | null;
	expense_user_id: string | null;
	category_id: string | null;
	claude_key_id: string | null;
	costs_categories: { name: string; type: CategoryType } | null;
}

// ─── Argument parsing ────────────────────────────────────────────────────────

function readString(args: ToolArguments, key: string): string | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'string') throw new ToolError(`"${key}" must be a string.`);
	return value.trim();
}

function requireString(args: ToolArguments, key: string): string {
	const value = readString(args, key);
	if (!value) throw new ToolError(`"${key}" is required.`);
	return value;
}

function readNumber(args: ToolArguments, key: string): number | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'number') throw new ToolError(`"${key}" must be a number.`);
	return value;
}

function readBoolean(args: ToolArguments, key: string): boolean | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'boolean') throw new ToolError(`"${key}" must be true or false.`);
	return value;
}

function readStrings(args: ToolArguments, key: string): string[] | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
		throw new ToolError(`"${key}" must be a list of strings.`);
	return (value as string[]).map((item) => item.trim()).filter(Boolean);
}

function readDate(args: ToolArguments, key: string): string | null {
	const value = readString(args, key);
	if (!value) return null;
	if (!isValidIsoDate(value)) throw new ToolError(`"${key}" must be a real date, YYYY-MM-DD.`);
	return value;
}

/** Finds an entry by id or by name (case-insensitive); the error lists the valid names. */
function pickByName<T extends { id: string; name: string }>(
	entries: T[],
	wanted: string,
	label: string
): T {
	const byId = entries.find((entry) => entry.id === wanted);
	if (byId) return byId;
	const matches = entries.filter((e) => e.name.toLowerCase() === wanted.toLowerCase());
	if (matches.length === 1) return matches[0];
	if (matches.length > 1)
		throw new ToolError(
			`More than one ${label} is called "${wanted}": use the id (${matches.map((m) => m.id).join(', ')}).`
		);
	const names = entries.map((entry) => entry.name).join(', ') || 'none';
	throw new ToolError(`No ${label} "${wanted}". Available: ${names}.`);
}

// ─── Data access ─────────────────────────────────────────────────────────────

/** The spaces of the key. Every tool gets its space from here, so none can leave them. */
async function loadSpaces({ reader, key }: McpContext): Promise<Space[]> {
	const { data, error } = await reader
		.from('v_space_home_bootstrap')
		.select(
			'space_id, name, currency, target_needs, target_wants, target_savings, categories, members_map, oldest_movement_date, newest_movement_date'
		)
		.in('space_id', key.spaceIds)
		.order('name');
	if (error) throw new Error(error.message);
	return data as Space[];
}

async function loadSpace(context: McpContext, args: ToolArguments): Promise<Space> {
	const wanted = requireString(args, 'space');
	const spaces = await loadSpaces(context);
	return pickByName(
		spaces.map((space) => ({ ...space, id: space.space_id })),
		wanted,
		'space'
	);
}

function pickMemberId(space: Space, wanted: string): string {
	const members = Object.entries(space.members_map).map(([id, name]) => ({ id, name }));
	return pickByName(members, wanted, 'member').id;
}

function readCriteria(space: Space, args: ToolArguments): MovementCriteria {
	const type = readString(args, 'type') || null;
	if (type && !(VALID_TYPES as readonly string[]).includes(type))
		throw new ToolError(`"type" must be one of: ${VALID_TYPES.join(', ')}.`);
	return {
		fromDate: readDate(args, 'from'),
		toDate: readDate(args, 'to'),
		categoryIds: (readStrings(args, 'categories') ?? []).map(
			(name) => pickByName(space.categories, name, 'category').id
		),
		type: type as CategoryType | null,
		query: readString(args, 'search') ?? '',
		tag: readString(args, 'tag') || null
	};
}

function categoryRelation(criteria: MovementCriteria): string {
	return criteria.type ? 'costs_categories!inner' : 'costs_categories';
}

/** Every matching movement, with only the columns needed for sums. */
async function fetchAllForStats(
	{ reader }: McpContext,
	spaceId: string,
	criteria: MovementCriteria
): Promise<StatsRow[]> {
	const rows: StatsRow[] = [];
	for (;;) {
		const query = reader
			.from('costs_movements')
			.select(`amount, date, ${categoryRelation(criteria)}(name, type)`)
			.eq('space_id', spaceId)
			.order('date')
			.order('id');
		const { data, error } = await applyMovementFilters(query, criteria).range(
			rows.length,
			rows.length + PAGE_SIZE - 1
		);
		if (error) throw new Error(error.message);
		rows.push(...(data as unknown as StatsRow[]));
		if (data.length < PAGE_SIZE) return rows;
	}
}

function roundCents(value: number): number {
	return Math.round(value * 100) / 100;
}

function describeMovement(space: Space, movement: MovementRecord, keyId: string) {
	const nameOf = (id: string | null) => (id ? (space.members_map[id] ?? 'former member') : null);
	return {
		id: movement.id,
		date: movement.date,
		amount: movement.amount,
		category: movement.costs_categories?.name ?? null,
		type: movement.costs_categories?.type ?? null,
		description: movement.description,
		paid_by: nameOf(movement.expense_user_id),
		added_by: nameOf(movement.user_id),
		tags: movement.tags ?? [],
		editable: movement.claude_key_id === keyId
	};
}

/** Loads a movement for editing; the error explains why it cannot be touched. */
async function loadOwnMovement(
	{ reader, key }: McpContext,
	space: Space,
	movementId: string
): Promise<MovementRecord> {
	const { data, error } = await reader
		.from('costs_movements')
		.select(`${MOVEMENT_COLUMNS}, costs_categories(name, type)`)
		.eq('space_id', space.space_id)
		.eq('claude_key_id', key.id)
		.in('id', isUuid(movementId) ? [movementId] : []);
	if (error) throw new Error(error.message);
	const movement = (data as unknown as MovementRecord[])[0];
	if (!movement)
		throw new ToolError(
			'Movement not found among those you created. You can only change your own (editable: true).'
		);
	return movement;
}

// Postgres rejects a malformed uuid with an error, so filter it out first.
function isUuid(value: string): boolean {
	return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

/** Turns the expected failures of movementService into messages for the model. */
async function runWrite<T>(write: Promise<T>): Promise<T> {
	try {
		return await write;
	} catch (err) {
		if (err instanceof MovementError && err.status !== 500) throw new ToolError(err.message);
		throw err;
	}
}

// ─── Tool definitions ────────────────────────────────────────────────────────

const READ = { readOnlyHint: true, openWorldHint: false } as const;

const SPACE = { type: 'string', description: 'Space name or id, from list_spaces' };
const FILTERS = {
	space: SPACE,
	from: { type: 'string', description: 'First day included, YYYY-MM-DD' },
	to: { type: 'string', description: 'Last day included, YYYY-MM-DD' },
	categories: { type: 'array', items: { type: 'string' }, description: 'Category names or ids' },
	type: { type: 'string', enum: [...VALID_TYPES] },
	search: { type: 'string', description: 'Text in the description, or an exact amount' },
	tag: { type: 'string' }
};
const MOVEMENT_FIELDS = {
	amount: {
		type: 'number',
		exclusiveMinimum: 0,
		description: 'Always positive: the sign comes from the category type'
	},
	date: { type: 'string', description: 'YYYY-MM-DD' },
	category: { type: 'string', description: 'Category name or id, from get_space' },
	description: { type: 'string' },
	paid_by: {
		type: 'string',
		description: 'Name or id of the member who paid (or received the income)'
	},
	tags: { type: 'array', items: { type: 'string' } },
	refund: {
		type: 'boolean',
		description: 'Flips the sign: money back on an expense, or a corrected income'
	}
};

export const tools: Tool<McpContext>[] = [
	{
		name: 'list_spaces',
		description: 'Lists the spaces you can use, with currency, members and period covered.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: READ,
		run: async (context) =>
			(await loadSpaces(context)).map((space) => ({
				id: space.space_id,
				name: space.name,
				currency: space.currency,
				members: Object.values(space.members_map),
				first_movement: space.oldest_movement_date,
				last_movement: space.newest_movement_date
			}))
	},
	{
		name: 'get_space',
		description:
			'Categories, members and budget targets (percent of income) of a space. Read it before adding movements.',
		inputSchema: {
			type: 'object',
			properties: { space: SPACE },
			required: ['space'],
			additionalProperties: false
		},
		annotations: READ,
		run: async (context, args) => {
			const space = await loadSpace(context, args);
			return {
				id: space.space_id,
				name: space.name,
				currency: space.currency,
				categories: space.categories.map(({ id, name, type }) => ({ id, name, type })),
				members: Object.entries(space.members_map).map(([id, name]) => ({
					id,
					name,
					is_you: id === context.user.id
				})),
				targets_percent: {
					needs: space.target_needs,
					wants: space.target_wants,
					savings: space.target_savings
				}
			};
		}
	},
	{
		name: 'list_movements',
		description:
			'Movements of a space, newest first, with the count and net total of everything that matches. Expenses and savings are negative, income is positive.',
		inputSchema: {
			type: 'object',
			properties: {
				...FILTERS,
				limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
				offset: { type: 'integer', minimum: 0, default: 0 }
			},
			required: ['space'],
			additionalProperties: false
		},
		annotations: READ,
		run: async (context, args) => {
			const limit = readNumber(args, 'limit') ?? DEFAULT_LIMIT;
			const offset = readNumber(args, 'offset') ?? 0;
			if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
				throw new ToolError(`"limit" must be an integer from 1 to ${MAX_LIMIT}.`);
			if (!Number.isInteger(offset) || offset < 0)
				throw new ToolError('"offset" must be an integer, 0 or more.');

			const space = await loadSpace(context, args);
			const criteria = readCriteria(space, args);
			const all = await fetchAllForStats(context, space.space_id, criteria);
			const summary = {
				currency: space.currency,
				total_count: all.length,
				net_total: roundCents(all.reduce((sum, row) => sum + row.amount, 0))
			};
			// PostgREST answers 416 to an offset past the end.
			if (offset >= all.length) return { ...summary, movements: [] };

			const query = context.reader
				.from('costs_movements')
				.select(`${MOVEMENT_COLUMNS}, ${categoryRelation(criteria)}(name, type)`)
				.eq('space_id', space.space_id)
				.order('date', { ascending: false })
				.order('id');
			const { data, error } = await applyMovementFilters(query, criteria).range(
				offset,
				offset + limit - 1
			);
			if (error) throw new Error(error.message);
			return {
				...summary,
				movements: (data as unknown as MovementRecord[]).map((movement) =>
					describeMovement(space, movement, context.key.id)
				)
			};
		}
	},
	{
		name: 'get_statistics',
		description:
			'Totals of a space per type, per category and per month (rounded). Here expenses and savings are positive.',
		inputSchema: {
			type: 'object',
			properties: FILTERS,
			required: ['space'],
			additionalProperties: false
		},
		annotations: READ,
		run: async (context, args) => {
			const space = await loadSpace(context, args);
			const rows = await fetchAllForStats(context, space.space_id, readCriteria(space, args));
			const { totals, categoryTotals, monthlyTrend } = aggregateMovements(rows);
			return {
				currency: space.currency,
				movement_count: rows.length,
				totals: Object.fromEntries(
					Object.entries(totals).map(([type, total]) => [type, roundCents(total)])
				),
				by_category: categoryTotals.map(({ name, total }) => ({ name, total: roundCents(total) })),
				by_month: monthlyTrend.map(({ sortKey, income, costs, savings }) => ({
					month: sortKey,
					income,
					costs,
					savings
				}))
			};
		}
	},
	{
		name: 'add_movement',
		description:
			'Adds an expense, income or saving to a space. The other members get a notification.',
		inputSchema: {
			type: 'object',
			properties: {
				space: SPACE,
				...MOVEMENT_FIELDS,
				recurring: {
					type: 'boolean',
					description: 'Also adds one copy for each remaining month of that year'
				}
			},
			required: ['space', 'amount', 'date', 'category'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		run: async (context, args) => {
			const space = await loadSpace(context, args);
			const amount = readNumber(args, 'amount');
			if (amount === undefined) throw new ToolError('"amount" is required.');
			const paidBy = readString(args, 'paid_by');
			const input: MovementInput = {
				amount,
				date: requireString(args, 'date'),
				description: readString(args, 'description') || null,
				categoryId: pickByName(space.categories, requireString(args, 'category'), 'category').id,
				expenseUserId: paidBy ? pickMemberId(space, paidBy) : null,
				tags: readStrings(args, 'tags') ?? [],
				invertSign: readBoolean(args, 'refund') ?? false
			};
			const recurring = readBoolean(args, 'recurring') ?? false;
			const added = await runWrite(
				createMovement(context.admin, context.user, space.space_id, input, recurring, context.key)
			);
			return { added };
		}
	},
	{
		name: 'update_movement',
		description:
			'Changes a movement you created. Only the fields you pass change; an empty description or paid_by clears it.',
		inputSchema: {
			type: 'object',
			properties: {
				space: SPACE,
				id: { type: 'string', description: 'Movement id, from list_movements' },
				...MOVEMENT_FIELDS
			},
			required: ['space', 'id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		run: async (context, args) => {
			const space = await loadSpace(context, args);
			const current = await loadOwnMovement(context, space, requireString(args, 'id'));

			const category = readString(args, 'category');
			const categoryId = category
				? pickByName(space.categories, category, 'category').id
				: current.category_id;
			if (!categoryId)
				throw new ToolError('This movement has no category any more: pass "category".');

			const paidBy = readString(args, 'paid_by');
			const currentIsIncome = current.costs_categories?.type === 'income';
			const input: MovementInput = {
				amount: readNumber(args, 'amount') ?? Math.abs(current.amount),
				date: readString(args, 'date') ?? current.date,
				description:
					'description' in args ? readString(args, 'description') || null : current.description,
				categoryId,
				expenseUserId:
					paidBy === undefined
						? current.expense_user_id
						: paidBy
							? pickMemberId(space, paidBy)
							: null,
				tags: readStrings(args, 'tags') ?? current.tags ?? [],
				// A sign that disagrees with the category means it was saved as a refund.
				invertSign: readBoolean(args, 'refund') ?? current.amount > 0 !== currentIsIncome
			};
			await runWrite(
				updateMovement(
					context.admin,
					context.user,
					space.space_id,
					current.id,
					input,
					context.key
				)
			);
			return describeMovement(
				space,
				await loadOwnMovement(context, space, current.id),
				context.key.id
			);
		}
	},
	{
		name: 'delete_movement',
		description:
			'Permanently deletes one movement you created. Copies of a recurring movement are separate.',
		inputSchema: {
			type: 'object',
			properties: {
				space: SPACE,
				id: { type: 'string', description: 'Movement id, from list_movements' }
			},
			required: ['space', 'id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		run: async (context, args) => {
			const space = await loadSpace(context, args);
			const movement = await loadOwnMovement(context, space, requireString(args, 'id'));
			await runWrite(
				deleteMovement(context.admin, context.user, space.space_id, movement.id, context.key)
			);
			return { deleted: describeMovement(space, movement, context.key.id) };
		}
	}
];
