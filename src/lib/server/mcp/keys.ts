/**
 * Keys that let an AI assistant into the app. A user can have many, each limited
 * to some of the spaces they own. All keys act as the one AI user, which is added
 * to and removed from the members of a space as keys are linked and unlinked.
 *
 * The tables come from docs/query-chiavi-ai.sql. Until it has been run the feature
 * counts as switched off, and the rest of the app must keep working.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureAiUser } from './session';

const KEY_PREFIX = 'bloom_';
const KEY_BYTES = 32;
const MAX_KEYS_PER_USER = 20;
const MAX_NAME_LENGTH = 40;
// last_used_at is only informative: no need to write it on every message.
const LAST_USED_PRECISION_MS = 10 * 60 * 1000;
// Missing table, as reported by PostgREST and by Postgres.
const MISSING_TABLE_CODES = ['PGRST205', '42P01'];

export interface AiKey {
	id: string;
	aiUserId: string;
	name: string;
	createdAt: string;
	lastUsedAt: string | null;
	spaceIds: string[];
}

export interface AuthenticatedKey {
	id: string;
	name: string;
	/** Spaces linked to the key whose owner is still the user who created it. */
	spaceIds: string[];
}

/** Failure with a message that is safe to show in the account page. */
export class AiKeyError extends Error {}

function hashKey(key: string): string {
	return createHash('sha256').update(key).digest('hex');
}

function throwOnError(error: { message: string } | null): void {
	if (error) throw new Error(error.message);
}

/** Id of the AI user, or null when no key exists: then it is in no space either. */
export async function findAiUserId(admin: SupabaseClient): Promise<string | null> {
	const { data, error } = await admin
		.from('costs_ai_keys')
		.select('ai_user_id')
		.limit(1)
		.maybeSingle();
	if (error && MISSING_TABLE_CODES.includes(error.code)) return null;
	throwOnError(error);
	return data?.ai_user_id ?? null;
}

/** @returns the key the secret belongs to, or null when it is unknown or revoked */
export async function authenticateKey(
	admin: SupabaseClient,
	secret: string
): Promise<AuthenticatedKey | null> {
	if (!secret.startsWith(KEY_PREFIX)) return null;
	const { data: key, error } = await admin
		.from('costs_ai_keys')
		.select('id, name, user_id, last_used_at, costs_ai_key_spaces(costs_spaces(id, owner_id))')
		.eq('key_hash', hashKey(secret))
		.maybeSingle();
	if (error && MISSING_TABLE_CODES.includes(error.code)) return null;
	throwOnError(error);
	if (!key) return null;

	const lastUsed = key.last_used_at ? Date.parse(key.last_used_at) : 0;
	if (Date.now() - lastUsed > LAST_USED_PRECISION_MS) {
		const { error: touchError } = await admin
			.from('costs_ai_keys')
			.update({ last_used_at: new Date().toISOString() })
			.eq('id', key.id);
		if (touchError) console.error('authenticateKey: last_used_at not saved:', touchError);
	}

	const links = key.costs_ai_key_spaces as unknown as {
		costs_spaces: { id: string; owner_id: string };
	}[];
	return {
		id: key.id,
		name: key.name,
		// Checked at every use: a space can change owner after the key was created.
		spaceIds: links
			.map((link) => link.costs_spaces)
			.filter((space) => space.owner_id === key.user_id)
			.map((space) => space.id)
	};
}

/** @returns the keys of the user, or null while the feature is switched off */
export async function listKeys(admin: SupabaseClient, userId: string): Promise<AiKey[] | null> {
	const { data, error } = await admin
		.from('costs_ai_keys')
		.select('id, ai_user_id, name, created_at, last_used_at, costs_ai_key_spaces(space_id)')
		.eq('user_id', userId)
		.order('created_at');
	if (error && MISSING_TABLE_CODES.includes(error.code)) return null;
	throwOnError(error);
	return (data ?? []).map((key) => ({
		id: key.id,
		aiUserId: key.ai_user_id,
		name: key.name,
		createdAt: key.created_at,
		lastUsedAt: key.last_used_at,
		spaceIds: key.costs_ai_key_spaces.map((link: { space_id: string }) => link.space_id)
	}));
}

/** @returns the secret, which cannot be read again later */
export async function createKey(
	admin: SupabaseClient,
	userId: string,
	name: string,
	spaceIds: string[]
): Promise<string> {
	if (!name || name.length > MAX_NAME_LENGTH)
		throw new AiKeyError(`Give the key a name, up to ${MAX_NAME_LENGTH} characters.`);
	await assertOwnsSpaces(admin, userId, spaceIds);
	const keys = await listKeys(admin, userId);
	if (!keys) throw new AiKeyError('AI keys are not available yet.');
	if (keys.length >= MAX_KEYS_PER_USER)
		throw new AiKeyError(`You can have up to ${MAX_KEYS_PER_USER} keys: revoke one first.`);

	const aiUserId = await ensureAiUser(admin);
	const secret = KEY_PREFIX + randomBytes(KEY_BYTES).toString('base64url');
	const { data: key, error } = await admin
		.from('costs_ai_keys')
		.insert({ user_id: userId, ai_user_id: aiUserId, name, key_hash: hashKey(secret) })
		.select('id')
		.single();
	throwOnError(error);
	await linkSpaces(admin, key!.id, spaceIds);
	await syncAiMembership(admin, aiUserId, spaceIds);
	return secret;
}

/** Replaces the spaces a key can use. */
export async function setKeySpaces(
	admin: SupabaseClient,
	userId: string,
	keyId: string,
	spaceIds: string[]
): Promise<void> {
	await assertOwnsSpaces(admin, userId, spaceIds);
	const key = await getOwnKey(admin, userId, keyId);
	const removed = key.spaceIds.filter((id) => !spaceIds.includes(id));
	const added = spaceIds.filter((id) => !key.spaceIds.includes(id));

	if (removed.length > 0) {
		const { error } = await admin
			.from('costs_ai_key_spaces')
			.delete()
			.eq('key_id', keyId)
			.in('space_id', removed);
		throwOnError(error);
	}
	await linkSpaces(admin, keyId, added);
	await syncAiMembership(admin, key.aiUserId, [...removed, ...added]);
}

export async function revokeKey(
	admin: SupabaseClient,
	userId: string,
	keyId: string
): Promise<void> {
	const key = await getOwnKey(admin, userId, keyId);
	const { error } = await admin.from('costs_ai_keys').delete().eq('id', keyId);
	throwOnError(error);
	await syncAiMembership(admin, key.aiUserId, key.spaceIds);
}

/**
 * Unlinks every key from the spaces and takes the assistant out of them. Needed
 * when it is removed as a member, or a later link would revive the old keys.
 */
export async function disconnectAi(
	admin: SupabaseClient,
	aiUserId: string,
	spaceIds: string[]
): Promise<void> {
	if (spaceIds.length === 0) return;
	const { error } = await admin
		.from('costs_ai_key_spaces')
		.delete()
		.in('space_id', spaceIds);
	throwOnError(error);
	await syncAiMembership(admin, aiUserId, spaceIds);
}

async function getOwnKey(admin: SupabaseClient, userId: string, keyId: string): Promise<AiKey> {
	const key = (await listKeys(admin, userId))?.find((k) => k.id === keyId);
	if (!key) throw new AiKeyError('Key not found.');
	return key;
}

// Owners only, as for invites: a key lets the assistant read the expenses of every member.
async function assertOwnsSpaces(
	admin: SupabaseClient,
	userId: string,
	spaceIds: string[]
): Promise<void> {
	if (spaceIds.length === 0) throw new AiKeyError('Choose at least one space.');
	const { data, error } = await admin.from('costs_spaces').select('id').eq('owner_id', userId);
	throwOnError(error);
	const owned = new Set((data ?? []).map((space) => space.id));
	if (spaceIds.some((id) => !owned.has(id)))
		throw new AiKeyError('You can only choose spaces you own.');
}

async function linkSpaces(admin: SupabaseClient, keyId: string, spaceIds: string[]): Promise<void> {
	if (spaceIds.length === 0) return;
	const { error } = await admin
		.from('costs_ai_key_spaces')
		.upsert(spaceIds.map((space_id) => ({ key_id: keyId, space_id })));
	throwOnError(error);
}

/** Makes the AI user a member of exactly those given spaces that some key can use. */
async function syncAiMembership(
	admin: SupabaseClient,
	aiUserId: string,
	spaceIds: string[]
): Promise<void> {
	if (spaceIds.length === 0) return;
	const { data, error } = await admin
		.from('costs_ai_key_spaces')
		.select('space_id')
		.in('space_id', spaceIds);
	throwOnError(error);
	const linked = new Set((data ?? []).map((link) => link.space_id as string));
	const unlinked = spaceIds.filter((id) => !linked.has(id));

	if (linked.size > 0) {
		const { error: joinError } = await admin
			.from('costs_spaces_connections')
			.upsert([...linked].map((space_id) => ({ space_id, user_id: aiUserId })));
		throwOnError(joinError);
	}
	if (unlinked.length > 0) {
		const { error: leaveError } = await admin
			.from('costs_spaces_connections')
			.delete()
			.eq('user_id', aiUserId)
			.in('space_id', unlinked);
		throwOnError(leaveError);
	}
}
