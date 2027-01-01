/**
 * The Supabase user every AI assistant works as, whichever the product (Claude,
 * Gemini...): a normal account, member of the spaces linked to some key. Reads go
 * through its own session, so RLS limits them to those spaces; tools.ts narrows
 * them further to the spaces of the key in use.
 *
 * The app creates this user by itself and it has no password: the service role
 * asks for a one-time login code and redeems it at once, and no email is sent.
 */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public';

// Supabase needs an address for every account. Nobody writes to it or reads it.
const AI_USER_EMAIL = 'ai-assistant@budget.valentinomettifogo.com';
const AI_USER_NAME = 'AI assistant';
// Sign in again well before the token expires, so it never lapses mid-request.
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const LOGIN_ATTEMPTS = 4;
const LOGIN_RETRY_DELAY_MS = 150;

export interface AiSession {
	user: User;
	/** Logged in as `user`, subject to RLS: use it for every read. */
	reader: SupabaseClient;
	/** Bypasses RLS: pass it only to movementService, which checks membership. */
	admin: SupabaseClient;
}

interface Login {
	session: AiSession;
	expiresAt: number;
}

// Kept as a promise so parallel tool calls share one login.
let currentLogin: Promise<Login> | null = null;

/** Logs the assistant in, reusing the session kept in memory while it is valid. */
export async function getAiSession(admin: SupabaseClient): Promise<AiSession> {
	const previous = currentLogin ?? startLogin(admin);
	const login = await previous;
	if (login.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return login.session;

	// Expired: the first caller starts a new login, the others wait for that one.
	const renewed = currentLogin && currentLogin !== previous ? currentLogin : startLogin(admin);
	return (await renewed).session;
}

/**
 * Creates the assistant's user the first time it is needed.
 * @returns its id
 */
export async function ensureAiUser(admin: SupabaseClient): Promise<string> {
	const { data, error } = await admin.auth.admin.createUser({
		email: AI_USER_EMAIL,
		email_confirm: true,
		user_metadata: { full_name: AI_USER_NAME },
		app_metadata: { is_ai_assistant: true }
	});
	if (error && error.code !== 'email_exists')
		throw new Error(`AI user not created: ${error.message}`);
	const userId = data.user?.id ?? (await getAiSession(admin)).user.id;

	// Spaces and movements reference user_roles.
	const { error: roleError } = await admin
		.from('user_roles')
		.upsert({ user_id: userId, role: 'user' }, { onConflict: 'user_id', ignoreDuplicates: true });
	if (roleError) throw new Error(roleError.message);
	return userId;
}

function startLogin(admin: SupabaseClient): Promise<Login> {
	const login = signIn(admin);
	currentLogin = login;
	// Forget a failed login, so the next call tries again.
	login.catch(() => {
		if (currentLogin === login) currentLogin = null;
	});
	return login;
}

async function signIn(admin: SupabaseClient): Promise<Login> {
	let lastError = '';
	for (let attempt = 1; attempt <= LOGIN_ATTEMPTS; attempt++) {
		const { data: link, error: linkError } = await admin.auth.admin.generateLink({
			type: 'magiclink',
			email: AI_USER_EMAIL
		});
		if (linkError) throw new Error(`AI user login failed: ${linkError.message}`);
		// Sign-ups are open: without this mark, which only the service role can set,
		// someone could have registered this address first and would share the account.
		if (link.user.app_metadata?.is_ai_assistant !== true)
			throw new Error(`${AI_USER_EMAIL} was not created by the app: delete that user.`);

		const reader = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
			auth: { autoRefreshToken: false, persistSession: false }
		});
		const { data, error } = await reader.auth.verifyOtp({
			token_hash: link.properties.hashed_token,
			type: 'magiclink'
		});
		if (data.session && data.user)
			return {
				session: { user: data.user, reader, admin },
				expiresAt: (data.session.expires_at ?? 0) * 1000
			};

		// A new code cancels the previous one: another server instance may have
		// logged in between the two calls. Random delay, so they stop colliding.
		lastError = error?.message ?? 'no session';
		await new Promise((resolve) =>
			setTimeout(resolve, LOGIN_RETRY_DELAY_MS * attempt * (1 + Math.random()))
		);
	}
	throw new Error(`AI user login failed: ${lastError}`);
}
