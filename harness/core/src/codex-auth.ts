/**
 * The ChatGPT sign-in the Codex CLI stores in `auth.json`, renewed the way the
 * Codex CLI renews it. A host without its own ChatGPT login (DSH, or Pi without
 * `/login`) reads voice credentials here. This module imports only Node built-ins,
 * so a host can load it while it starts.
 */
import {open, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

/** The public OAuth client the Codex CLI signs in with. */
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const TOKEN_URL = 'https://auth.openai.com/oauth/token';
/** Renew a little before expiry so a session does not start on a token about to lapse. */
const REFRESH_MARGIN_MS = 5 * 60_000;
const LOCK_WAIT_MS = 15_000;
const LOCK_POLL_MS = 100;
/** A lock older than this was left by a process that died while renewing. */
const LOCK_STALE_MS = 60_000;

export const CODEX_SIGN_IN_COMMAND =
  'codex -c \'cli_auth_credentials_store="file"\' login --device-auth';

export interface CodexCliCredential {
  accessToken: string;
  accountId: string;
}

export interface CodexCliLoginOptions {
  /** Defaults to `CODEX_HOME`, then `~/.codex`. */
  codexHome?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** The stored sign-in exists but could not be renewed; signing in again fixes it. */
export class CodexLoginExpiredError extends Error {
  constructor(reason: string) {
    super(
      `ChatGPT voice login expired and could not be renewed (${reason}). Sign in again: ${CODEX_SIGN_IN_COMMAND}`
    );
    this.name = 'CodexLoginExpiredError';
  }
}

interface StoredTokens {
  access_token?: unknown;
  refresh_token?: unknown;
  id_token?: unknown;
  account_id?: unknown;
}

interface StoredAuth {
  tokens?: StoredTokens;
  [key: string]: unknown;
}

/**
 * Reads the Codex CLI sign-in, renewing it when the access token has expired or
 * is about to. A renewed sign-in is written back so the Codex CLI keeps working:
 * each refresh token is single-use. Resolves undefined when there is no usable
 * sign-in; throws {@link CodexLoginExpiredError} when renewal fails.
 */
export async function readCodexCliCredential(
  options: CodexCliLoginOptions = {}
): Promise<CodexCliCredential | undefined> {
  const now = options.now ?? Date.now;
  const path = join(codexHome(options), 'auth.json');
  const stored = await readAuth(path);
  if (stored === undefined) return undefined;
  const fresh = usableCredential(stored, now() + REFRESH_MARGIN_MS);
  if (fresh !== undefined) return fresh;
  if (refreshTokenOf(stored) === undefined) return usableCredential(stored, now());

  const release = await acquireLock(`${path}.livecode.lock`);
  try {
    // Another process may have renewed it while this one waited.
    const latest = (await readAuth(path)) ?? stored;
    const renewedMeanwhile = usableCredential(latest, now() + REFRESH_MARGIN_MS);
    if (renewedMeanwhile !== undefined) return renewedMeanwhile;
    const refreshToken = refreshTokenOf(latest);
    if (refreshToken === undefined) return usableCredential(latest, now());
    let renewed: StoredAuth;
    try {
      renewed = await refresh(latest, refreshToken, options.fetch ?? fetch, now);
    } catch (error) {
      // A token that still works is better than failing the session start.
      const current = usableCredential(latest, now());
      if (current !== undefined) return current;
      throw new CodexLoginExpiredError(error instanceof Error ? error.message : String(error));
    }
    // The old refresh token is spent either way, so a failed write still starts this
    // session; the next one will ask the user to sign in again.
    await writeAuth(path, renewed).catch(() => undefined);
    return usableCredential(renewed, now());
  } finally {
    await release();
  }
}

/** Extracts only the non-secret account identifier claim from a JWT. */
export function extractAccountId(accessToken: string): string | undefined {
  const auth = jwtClaims(accessToken)?.['https://api.openai.com/auth'];
  if (!auth || typeof auth !== 'object') return undefined;
  const accountId = (auth as Record<string, unknown>).chatgpt_account_id;
  return typeof accountId === 'string' && accountId.length > 0 ? accountId : undefined;
}

/** True when the JWT's `exp` is at or before `at` (ms); tokens without one never expire. */
export function tokenExpired(accessToken: string, at: number = Date.now()): boolean {
  const exp = jwtClaims(accessToken)?.exp;
  return typeof exp === 'number' && exp * 1000 <= at;
}

function codexHome(options: CodexCliLoginOptions): string {
  return options.codexHome ?? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'));
}

async function readAuth(path: string): Promise<StoredAuth | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const tokens = (parsed as StoredAuth).tokens;
    return tokens && typeof tokens === 'object' ? (parsed as StoredAuth) : undefined;
  } catch {
    return undefined;
  }
}

function usableCredential(stored: StoredAuth, validAt: number): CodexCliCredential | undefined {
  const tokens = stored.tokens ?? {};
  const accessToken = tokens.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) return undefined;
  if (tokenExpired(accessToken, validAt)) return undefined;
  const storedAccountId =
    typeof tokens.account_id === 'string' && tokens.account_id.length > 0
      ? tokens.account_id
      : undefined;
  const accountId = storedAccountId ?? extractAccountId(accessToken);
  return accountId ? {accessToken, accountId} : undefined;
}

function refreshTokenOf(stored: StoredAuth): string | undefined {
  const token = stored.tokens?.refresh_token;
  return typeof token === 'string' && token.length > 0 ? token : undefined;
}

async function refresh(
  stored: StoredAuth,
  refreshToken: string,
  fetchImpl: typeof fetch,
  now: () => number
): Promise<StoredAuth> {
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: CODEX_CLIENT_ID,
      scope: 'openid profile email',
    }),
  });
  if (!response.ok)
    throw new Error(`token refresh returned ${response.status}${await errorCode(response)}`);
  const body = (await response.json()) as Record<string, unknown>;
  const accessToken = body.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new Error('token refresh returned no access token');
  }
  const tokens: StoredTokens = {...stored.tokens, access_token: accessToken};
  if (typeof body.refresh_token === 'string' && body.refresh_token.length > 0) {
    tokens.refresh_token = body.refresh_token;
  }
  if (typeof body.id_token === 'string' && body.id_token.length > 0) {
    tokens.id_token = body.id_token;
  }
  tokens.account_id = extractAccountId(accessToken) ?? tokens.account_id;
  return {...stored, tokens, last_refresh: new Date(now()).toISOString()};
}

/** The OAuth error code only; the body may echo request details, so nothing else is kept. */
async function errorCode(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {error?: unknown};
    const code =
      typeof body.error === 'string'
        ? body.error
        : body.error && typeof body.error === 'object'
          ? (body.error as {code?: unknown}).code
          : undefined;
    return typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? ` ${code}` : '';
  } catch {
    return '';
  }
}

/** Replaces the file in one step, owner-only, so a reader never sees half a file. */
async function writeAuth(path: string, auth: StoredAuth): Promise<void> {
  const temporary = join(dirname(path), `.auth.json.amphionlive-${process.pid}-${Date.now()}`);
  await writeFile(temporary, `${JSON.stringify(auth, null, 2)}\n`, {mode: 0o600});
  try {
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/** One renewal at a time across AmphionLive processes; each refresh token is single-use. */
async function acquireLock(path: string): Promise<() => Promise<void>> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.close();
      return () => unlink(path).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const age = await stat(path).then(
      info => Date.now() - info.mtimeMs,
      () => 0
    );
    if (age > LOCK_STALE_MS) {
      await unlink(path).catch(() => undefined);
      continue;
    }
    if (Date.now() >= deadline) {
      throw new CodexLoginExpiredError('another process is renewing the sign-in');
    }
    await new Promise(resolve => setTimeout(resolve, LOCK_POLL_MS));
  }
}

function jwtClaims(token: string): Record<string, unknown> | undefined {
  try {
    const payload = token.split('.')[1];
    if (!payload) return undefined;
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
