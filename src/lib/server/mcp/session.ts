/**
 * The Supabase user Claude works as: a normal account, invited to spaces like
 * anyone else. Reads go through its own session, so RLS limits them to those spaces.
 */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { env as privateEnv } from '$env/dynamic/private';
import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public';
import { getAdminClient } from '../auth';

export interface McpContext {
	user: User;
	/** Logged in as `user`, subject to RLS: use it for every read. */
	reader: SupabaseClient;
	/** Bypasses RLS: pass it only to movementService, which checks membership. */
	admin: SupabaseClient;
}

// Sign in again well before the token expires, so it never lapses mid-request.
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

interface Login {
	context: McpContext;
	expiresAt: number;
}

// Kept as a promise so parallel tool calls share one login.
let currentLogin: Promise<Login> | null = null;

/** The configured API key, or null when the MCP server is switched off. */
export function getMcpKey(): string | null {
	return privateEnv.MCP_KEY || null;
}

/** Logs Claude in, reusing the session kept in memory while it is valid. */
export async function getMcpContext(): Promise<McpContext> {
	const previous = currentLogin ?? startLogin();
	const login = await previous;
	if (login.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return login.context;

	// Expired: the first caller starts a new login, the others wait for that one.
	const renewed = currentLogin && currentLogin !== previous ? currentLogin : startLogin();
	return (await renewed).context;
}

function startLogin(): Promise<Login> {
	const login = signIn();
	currentLogin = login;
	// Forget a failed login, so the next call tries again.
	login.catch(() => {
		if (currentLogin === login) currentLogin = null;
	});
	return login;
}

async function signIn(): Promise<Login> {
	const admin = getAdminClient();
	const { MCP_EMAIL: email, MCP_PASSWORD: password } = privateEnv;
	if (!admin || !email || !password)
		throw new Error('Set MCP_EMAIL, MCP_PASSWORD and SUPABASE_SERVICE_ROLE_KEY.');

	const reader = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
		auth: { autoRefreshToken: false, persistSession: false }
	});
	const { data, error } = await reader.auth.signInWithPassword({ email, password });
	if (error) throw new Error(`MCP user login failed: ${error.message}`);
	return {
		context: { user: data.user, reader, admin },
		expiresAt: (data.session.expires_at ?? 0) * 1000
	};
}
