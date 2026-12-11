/*
 * Credentials for the phone client (AUTH-DESIGN.md, phase A). Depends only on these HTTP endpoints (same origin):
 *
 *   POST /auth/invite/redeem  {code, display_name, client:"web"} -> {ok, access_token, expires_in, user:{id, display_name}}
 *                             + Set-Cookie refresh token (HttpOnly, Secure, SameSite=Strict, Path=/auth)
 *   POST /auth/refresh        (cookie + Origin)     -> {ok, access_token, expires_in, user}   401: not logged in
 *   POST /auth/logout         (cookie)              revokes this browser's token family
 *   POST /auth/ws-ticket      Authorization: Bearer <access token | lck_ key | legacy token>
 *                                                   -> {ticket, expires_in}; connect with wss://host/?ticket=...
 *   GET  /auth/me                                   -> {ok, user:{id, display_name, ...}}
 *   GET  /auth/sessions                             -> {ok, devices:[{family, client:web|app|pi, label, expires}]}
 *   DELETE /auth/sessions/{family}
 *   GET  /auth/keys -> {ok, keys:[{id, name, created, expires, revoked, last_used}]}   (epoch seconds; revoked and
 *                      last_used may be null; revoked keys stay listed)
 *   POST /auth/keys {name, expires_days} -> {id, key:"lck_..."} (shown once)
 *   DELETE /auth/keys/{id}                          revokes one of the account's keys (404 not_found otherwise)
 *   GET  /auth/device?user_code=XXXX-XXXX           -> {ok, user_code, client_name, expires_in}
 *   POST /auth/device/approve {user_code, approve: true|false}
 *   (keys, sessions and device endpoints need an account access token; an lck_ key gets 403)
 *   Errors: {ok:false, error:"<code>"}; the codes are worded in ERROR_TEXT below.
 *   GET  /auth/methods                              -> {feishu: bool, invite: bool}   (404: feishu false)
 *   GET  /auth/feishu/start   full-page navigation into the company SSO; back on /app/ holding the refresh cookie
 *                             (then /auth/refresh), or /app/?loginError=expired|identity|unavailable|account
 *
 * Local mode (serve.mjs, no gateway): GET /auth/methods answers {local: true}; there are no accounts, the socket
 * carries no credential and every other /auth call is a 404.
 *
 * Field names are read leniently (access_token|token, ticket|ws_ticket, display_name|name, ...).
 * The access token lives in memory only. A manually entered key (lck_... or the legacy shared token) is the
 * fallback before phase A is deployed: it is used as the Bearer for /auth/ws-ticket, and when that endpoint does
 * not exist yet (404/405) it goes on the socket as ?access_token= exactly as before.
 */
import {messages} from './i18n.js';
import TEXT from './locales/auth.js';

const t = messages(TEXT);

const KEY_STORAGE = 'amphionlive.app.token';
const LEGACY_KEY_STORAGE = 'livecode.app.token';

/** A personal key's state from the gateway's row: revoked wins, then expiry (epoch seconds). */
export function keyState(key, now = Date.now() / 1000) {
  if (key?.revoked) return 'revoked';
  const expires = Number(key?.expires);
  return Number.isFinite(expires) && expires < now ? 'expired' : 'active';
}

export class AuthError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind; // 'auth' | 'unavailable' | 'network' | 'invalid' | 'rate' | 'server'
    this.status = status;
    this.code = undefined; // the gateway's error code, when it sent one
    this.body = undefined; // the gateway's whole error body
  }
}

function storage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The gateway's error codes ({ok:false, error}) in words a user can act on. */
const errorText = code => (code && Object.hasOwn(TEXT.en, `error.${code}`) ? t(`error.${code}`) : '');

function errorFor(status, body) {
  const code = typeof body?.error === 'string' ? body.error : '';
  const text = errorText(code) || (typeof body?.message === 'string' ? body.message : '');
  if (status === 401 || status === 403) return new AuthError('auth', text || t('status.auth'), status);
  if (status === 429) return new AuthError('rate', t('status.rate'), status);
  if (status === 400 || status === 404 || status === 409 || status === 410 || status === 422)
    return new AuthError('invalid', text || t('status.invalid'), status);
  if (status === 502 || status === 503 || status === 504)
    return new AuthError('unavailable', t('status.unavailable'), status);
  return new AuthError('server', text || t('status.server', {status}), status);
}

export class Auth {
  constructor({fetchImpl = (...args) => globalThis.fetch(...args), base = ''} = {}) {
    this.fetch = fetchImpl;
    this.base = base;
    this.mode = 'none'; // 'none' | 'account' | 'key' | 'local'
    this.accessToken = undefined;
    this.expiresAt = 0;
    this.user = undefined;
    this.key = undefined;
    this.refreshing = undefined;
  }

  get signedIn() {
    return this.mode !== 'none';
  }

  get displayName() {
    if (this.user?.display_name || this.user?.name) return this.user.display_name || this.user.name;
    if (this.mode === 'key') return this.key?.startsWith('lck_') ? t('name.personalKey') : t('name.testToken');
    if (this.mode === 'local') return t('name.local');
    return '';
  }

  async request(method, path, {body, bearer, allow = []} = {}) {
    const headers = {Accept: 'application/json'};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let response;
    try {
      response = await this.fetch(`${this.base}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin', cache: 'no-store',
      });
    } catch {
      throw new AuthError('network', t('network'));
    }
    let data;
    try {
      data = response.status === 204 ? {} : await response.json();
    } catch {
      data = {};
    }
    if (response.ok || allow.includes(response.status)) return {status: response.status, data};
    const error = errorFor(response.status, data);
    error.code = typeof data?.error === 'string' ? data.error : undefined;
    error.body = data; // e.g. audio_index on a rejected voiceprint clip
    throw error;
  }

  adopt(data) {
    const token = data.access_token ?? data.token;
    if (!token) throw new AuthError('server', t('incompleteLogin'));
    this.mode = 'account';
    this.accessToken = token;
    this.expiresAt = Date.now() + 1000 * Number(data.expires_in ?? 900);
    if (data.user) this.user = data.user;
  }

  /** On page load: a stored manual key wins (explicit choice); otherwise try the refresh cookie. */
  async restore() {
    const saved = storage();
    const stored = saved?.getItem(KEY_STORAGE) ?? saved?.getItem(LEGACY_KEY_STORAGE);
    if (stored) {
      this.useKey(stored, false);
      return 'key';
    }
    try {
      await this.refresh();
      return 'account';
    } catch (error) {
      if (error.kind === 'network' || error.kind === 'unavailable') throw error;
      return 'none'; // no cookie (missing_token), or it expired / was revoked
    }
  }

  async refresh() {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const {data} = await this.request('POST', '/auth/refresh', {body: {}});
        this.adopt(data);
        if (!this.user) await this.loadMe().catch(() => undefined);
      })().finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  async redeemInvite(code, displayName) {
    const {data} = await this.request('POST', '/auth/invite/redeem', {
      body: {code: code.trim().toUpperCase(), display_name: displayName.trim(), client: 'web'},
    });
    this.adopt(data);
    if (!this.user) this.user = {display_name: displayName.trim()};
  }

  useKey(key, remember) {
    this.mode = 'key';
    this.key = key.trim();
    this.accessToken = undefined;
    this.user = undefined;
    try {
      if (remember) {
        const saved = storage();
        saved?.setItem(KEY_STORAGE, this.key);
        saved?.removeItem(LEGACY_KEY_STORAGE);
      }
    } catch {
      // storage blocked: this visit only
    }
  }

  forgetKey() {
    try {
      const saved = storage();
      saved?.removeItem(KEY_STORAGE);
      saved?.removeItem(LEGACY_KEY_STORAGE);
    } catch {
      // nothing stored
    }
    if (this.mode === 'key') {
      this.mode = 'none';
      this.key = undefined;
    }
  }

  /** The Bearer value for /auth calls, refreshing the access token when it is about to expire. */
  /** Local mode: talk to the model server through serve.mjs, without an account. */
  useLocal() {
    this.mode = 'local';
  }

  async bearer() {
    if (this.mode === 'local') return '';
    if (this.mode === 'key') return this.key;
    if (this.mode !== 'account') throw new AuthError('auth', t('signInFirst'));
    if (Date.now() > this.expiresAt - 60000) await this.refresh();
    return this.accessToken;
  }

  /** An authenticated /auth call; one silent refresh on 401 in account mode. */
  async api(method, path, body) {
    if (this.mode === 'local') return (await this.request(method, path, {body})).data;
    try {
      return (await this.request(method, path, {body, bearer: await this.bearer()})).data;
    } catch (error) {
      if (error.status !== 401 || this.mode !== 'account') throw error;
      await this.refresh();
      return (await this.request(method, path, {body, bearer: this.accessToken})).data;
    }
  }

  async loadMe() {
    const data = await this.api('GET', '/auth/me');
    this.user = data.user ?? data;
    return this.user;
  }

  get role() {
    return this.mode === 'account' ? this.user?.role ?? 'user' : 'user';
  }

  /** What to put on the WebSocket URL: {ticket} normally, {token} for a manual key before phase A exists. */
  async socketCredential() {
    if (this.mode === 'local') return {};
    const ask = async () => this.request('POST', '/auth/ws-ticket', {body: {}, bearer: await this.bearer(),
      allow: this.mode === 'key' ? [401, 404, 405] : [404, 405]});
    let result = await ask().catch(async error => {
      if (error.kind !== 'auth' || this.mode !== 'account') throw error;
      await this.refresh();
      return ask();
    });
    if (result.status === 200 || result.status === 201) {
      const ticket = result.data.ticket ?? result.data.ws_ticket;
      if (!ticket) throw new AuthError('server', t('noTicket'));
      return {ticket};
    }
    // No ticket endpoint yet (or, for a legacy token, not accepted there): the original query-token path.
    if (this.mode === 'key') return {token: this.key};
    throw new AuthError('unavailable', t('loginUnavailable'), result.status);
  }

  /** The signed-in account's refresh-token families (web logins, Pi devices): GET /auth/sessions. */
  async devices() {
    const data = await this.api('GET', '/auth/sessions');
    return (data.devices ?? data.sessions ?? []).map(d => ({
      id: d.family ?? d.id,
      client: d.client ?? d.kind ?? '',
      label: d.label ?? d.name ?? '',
      expires: d.expires ?? d.expires_at,
      lastUsed: d.last_used,
    }));
  }

  /** The account's personal keys (GET /auth/keys), each with its state: active | expired | revoked. */
  async keys(now = Date.now() / 1000) {
    const data = await this.api('GET', '/auth/keys');
    return (data.keys ?? []).map(k => ({
      id: k.id,
      name: k.name ?? '',
      created: k.created ?? null,
      expires: k.expires ?? null,
      lastUsed: k.last_used ?? null,
      revoked: k.revoked ?? null,
      state: keyState(k, now),
    }));
  }

  /** DELETE /auth/keys/{id}: the key stops working at once. */
  revokeKey(id) {
    return this.api('DELETE', `/auth/keys/${encodeURIComponent(id)}`);
  }

  /** Logout revokes this browser's token family; `all` first revokes every other family of the account. */
  async logout(all = false) {
    if (this.mode === 'account') {
      if (all) {
        const devices = await this.devices().catch(() => []);
        for (const d of devices)
          await this.api('DELETE', `/auth/sessions/${encodeURIComponent(d.id)}`).catch(() => undefined);
      }
      await this.request('POST', '/auth/logout', {body: {}, bearer: this.accessToken}).catch(() => undefined);
    }
    this.forgetKey();
    this.mode = 'none';
    this.accessToken = undefined;
    this.user = undefined;
  }

  /** GET /auth/methods -> {feishu, invite}; a 404 (not deployed yet) means no Feishu, invites assumed. */
  async methods() {
    try {
      const {status, data} = await this.request('GET', '/auth/methods', {allow: [401, 404, 405]});
      if (status !== 200) return {feishu: false, invite: true};
      if (data.local === true) {
        return {local: true, ...(data.control === true ? {control: true} : {}), feishu: false, invite: false,
          ...(data.model && typeof data.model.url === 'string' ? {model: {url: data.model.url, key: data.model.key === true,
            ...(typeof data.model.editable === 'boolean' ? {editable: data.model.editable} : {})}} : {})};
      }
      return {feishu: data.feishu === true, invite: data.invite !== false};
    } catch {
      return {feishu: false, invite: true};
    }
  }
}
