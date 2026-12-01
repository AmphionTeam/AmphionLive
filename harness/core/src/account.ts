/**
 * Signing a host in to an AmphionLive account, the gateway that serves the voice front end online. It is the device
 * flow of RFC 8628 as the gateway serves it:
 *
 *   POST /auth/device/code  {client_name}  -> {device_code, user_code "ABCD-EFGH", verification_uri(_complete),
 *                                              expires_in, interval}
 *   POST /auth/device/token {device_code}  -> 400 {error: authorization_pending | slow_down | access_denied |
 *                                              expired_token | invalid_grant}, then {access_token, refresh_token, user}
 *   POST /auth/refresh {refresh_token}     -> {access_token, refresh_token (rotated)}
 *   POST /auth/logout {refresh_token}
 *
 * The person approves the code on a page where they are signed in: the device page the link opens, or the web
 * client on this computer, which reads the waiting code from login-pending.json and approves it by itself. The refresh
 * token is kept beside the user config in account.json (only the owner can read it); each voice start makes an access
 * token from it for the front end's socket, saving the rotated refresh token.
 */
import {chmod, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

export interface DeviceGrant {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

export interface AccountUser {
  id?: string;
  display_name?: string;
}

/** account.json: who this computer is signed in as, on which gateway. */
export interface SavedAccount {
  server: string;
  refresh_token: string;
  user?: AccountUser;
  saved: number;
}

/** login-pending.json: a sign-in waiting for its code to be approved. */
export interface PendingLogin {
  server: string;
  user_code: string;
  verification_uri: string;
  client_name: string;
  expires: number;
  pid: number;
}

type Fetch = typeof fetch;

export function accountPath(configPath: string): string {
  return join(dirname(configPath), 'account.json');
}

export function pendingLoginPath(configPath: string): string {
  return join(dirname(configPath), 'login-pending.json');
}

/** Where a front end's gateway answers /auth: ws://host:port/path becomes http://host:port. */
export function gatewayOrigin(websocketUrl: string): string {
  const url = new URL(websocketUrl);
  if (url.protocol === 'ws:') url.protocol = 'http:';
  else if (url.protocol === 'wss:') url.protocol = 'https:';
  return url.origin;
}

/** A failed sign-in, with the RFC 8628 error (access_denied, expired_token, ...) or the HTTP status. */
export class AccountError extends Error {
  constructor(
    readonly code: string,
    message = code
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

async function post(
  fetchImpl: Fetch,
  origin: string,
  path: string,
  body: Record<string, unknown>
): Promise<{status: number; data: Record<string, unknown>}> {
  const response = await fetchImpl(`${origin}${path}`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return {status: response.status, data};
}

const errorOf = (status: number, data: Record<string, unknown>) =>
  typeof data.error === 'string' ? data.error : `http_${status}`;

/** Asks the gateway for a code to approve. */
export async function startDeviceLogin(
  origin: string,
  clientName: string,
  fetchImpl: Fetch = fetch
): Promise<DeviceGrant> {
  const {status, data} = await post(fetchImpl, origin, '/auth/device/code', {
    client_name: clientName,
  });
  if (status !== 200 || typeof data.device_code !== 'string' || typeof data.user_code !== 'string')
    throw new AccountError(errorOf(status, data));
  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_uri: String(data.verification_uri ?? `${origin}/app/device`),
    ...(typeof data.verification_uri_complete === 'string'
      ? {verification_uri_complete: data.verification_uri_complete}
      : {}),
    expires_in: Number(data.expires_in) || 600,
    interval: Number(data.interval) || 5,
  };
}

export interface WaitOptions {
  fetchImpl?: Fetch;
  signal?: AbortSignal;
  /** Waits between polls; tests pass one that does not. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AccountError('cancelled'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new AccountError('cancelled'));
      },
      {once: true}
    );
  });

/**
 * Polls until the code is approved (RFC 8628: every `interval` seconds, five more after slow_down) and returns the
 * tokens; throws an AccountError with access_denied, expired_token, invalid_grant or cancelled.
 */
export async function waitForApproval(
  origin: string,
  grant: DeviceGrant,
  {fetchImpl = fetch, signal, sleep = pause, now = Date.now}: WaitOptions = {}
): Promise<{access_token?: string; refresh_token: string; user?: AccountUser}> {
  let interval = Math.max(1, grant.interval) * 1000;
  const deadline = now() + grant.expires_in * 1000;
  for (;;) {
    await sleep(interval, signal);
    if (now() > deadline) throw new AccountError('expired_token');
    const {status, data} = await post(fetchImpl, origin, '/auth/device/token', {
      device_code: grant.device_code,
    });
    if (status === 200 && typeof data.refresh_token === 'string') {
      return {
        refresh_token: data.refresh_token,
        ...(typeof data.access_token === 'string' ? {access_token: data.access_token} : {}),
        ...(data.user && typeof data.user === 'object' ? {user: data.user as AccountUser} : {}),
      };
    }
    const code = errorOf(status, data);
    if (code === 'authorization_pending') continue;
    if (code === 'slow_down') {
      interval += 5000;
      continue;
    }
    throw new AccountError(code);
  }
}

async function writePrivate(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {mode: 0o600});
  await chmod(path, 0o600);
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export async function saveAccount(path: string, account: SavedAccount): Promise<void> {
  await writePrivate(path, account);
}

export async function loadAccount(path: string): Promise<SavedAccount | undefined> {
  const data = await readJson(path);
  if (!data || typeof data.server !== 'string' || typeof data.refresh_token !== 'string')
    return undefined;
  return {
    server: data.server,
    refresh_token: data.refresh_token,
    ...(data.user && typeof data.user === 'object' ? {user: data.user as AccountUser} : {}),
    saved: Number(data.saved) || 0,
  };
}

export async function writePendingLogin(path: string, pending: PendingLogin): Promise<void> {
  await writePrivate(path, pending);
}

export async function clearPendingLogin(path: string): Promise<void> {
  await rm(path, {force: true});
}

/**
 * An access token for the voice socket of `websocketUrl`, made from the account saved beside `configPath`; the
 * refresh token rotates and is saved again. Undefined when this computer is not signed in to that gateway; throws an
 * AccountError (signed_out) when the gateway no longer takes the saved sign-in.
 */
export async function accountAccessToken(
  configPath: string,
  websocketUrl: string,
  fetchImpl: Fetch = fetch
): Promise<string | undefined> {
  const file = accountPath(configPath);
  const account = await loadAccount(file);
  if (!account) return undefined;
  const origin = gatewayOrigin(websocketUrl);
  if (account.server !== origin) return undefined;
  const {status, data} = await post(fetchImpl, origin, '/auth/refresh', {
    refresh_token: account.refresh_token,
  });
  if (status === 400 || status === 401 || status === 403) throw new AccountError('signed_out');
  if (status !== 200 || typeof data.access_token !== 'string')
    throw new AccountError(errorOf(status, data));
  if (typeof data.refresh_token === 'string' && data.refresh_token !== account.refresh_token)
    await saveAccount(file, {...account, refresh_token: data.refresh_token, saved: Date.now()});
  return data.access_token;
}

/** Signs this computer out: the gateway forgets the sign-in (best effort) and account.json goes. */
export async function signOut(
  configPath: string,
  fetchImpl: Fetch = fetch
): Promise<SavedAccount | undefined> {
  const file = accountPath(configPath);
  const account = await loadAccount(file);
  if (account) {
    await post(fetchImpl, account.server, '/auth/logout', {
      refresh_token: account.refresh_token,
    }).catch(() => undefined);
  }
  await rm(file, {force: true});
  return account;
}
