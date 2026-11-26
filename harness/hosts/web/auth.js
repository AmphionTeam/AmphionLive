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

const KEY_STORAGE = 'livecode.app.token'; // same key the first version used, so testers keep their entry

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
const ERROR_TEXT = {
  hosted_disabled: '服务器执行暂不可用，请稍后重试。',
  hosted_unavailable: '服务器工作区启动失败，请稍后重试。',
  hosted_capacity: '服务器工作区名额已满，请稍后再试。',
  hosted_requires_account: '服务器执行需要登录个人账号，请使用飞书或邀请码登录。',
  hosted_busy: '请先结束使用该工作区的通话。',
  invalid_invite: '邀请码无效、已过期或已用完。',
  display_name_required: '请填写显示名。',
  rate_limited: '尝试太频繁，请稍后再试。',
  access_token_required: '这个操作需要登录账号，访问密钥不能使用。',
  invalid_key_name: '请填写 1 到 64 个字符的密钥名称。',
  invalid_expires_days: '密钥有效期应为 1 到 365 天。',
  missing_token: '请先登录。',
  invalid_token: '登录已失效，请重新登录。',
  token_reused: '登录凭证异常，已全部失效，请重新登录。',
  not_found: '没有找到，可能已过期或已被撤销。',
  invalid_code: '这个代码无效或已过期。',
  expired_code: '这个代码已过期。',
  origin_not_allowed: '请求来源不被允许。',
  origin_required: '请求来源不被允许。',
  user_disabled: '你的账号已被停用，请联系管理员。',
  account_disabled: '你的账号已被停用，请联系管理员。',
  token_expired: '登录已过期，请重新登录。',
  token_revoked: '登录已被撤销，请重新登录。',
  key_revoked: '这个访问密钥已被吊销。',
  invalid_user_code: '这个代码无效或已过期。',
  invalid_grant: '授权无效或已过期。',
  invalid_role: '角色无效。',
  invalid_json: '请求格式错误。',
  credential_not_allowed_in_url: '访问密钥不能放在网址里。',
  user_pending: '你的账号正在等待管理员审批。',
  not_admin: '需要管理员权限。',
  cannot_modify_self: '不能停用或降级自己的账号。',
  last_admin: '至少要保留一个启用的管理员。',
  not_pending: '这个账号不是待审批状态。',
  label_required: '请填写用途。',
  invalid_expires_hours: '有效期应在 1 到 8760 小时之间（最长 1 年）。',
  invite_active: '有效邀请码不能删除，请先撤销。',
  invalid_max_uses: '可用次数应在 1 到 1000 之间。',
  invalid_max_sessions: '并发上限应在 0 到 1000 之间。',
  invalid_daily_minutes: '每日分钟应在 0 到 1440 之间。',
  nothing_to_update: '没有需要保存的修改。',
  invalid_filter: '筛选条件无效。',
  invalid_paging: '分页参数无效。',
  memories_require_account: '记忆需要登录账号（旧测试令牌不支持）。',
  text_required: '内容不能为空。',
  text_too_long: '太长了，一条最多 500 字。',
};

function errorFor(status, body) {
  const code = typeof body?.error === 'string' ? body.error : '';
  const text = ERROR_TEXT[code] || (typeof body?.message === 'string' ? body.message : '');
  if (status === 401 || status === 403) return new AuthError('auth', text || '登录已失效，请重新登录。', status);
  if (status === 429) return new AuthError('rate', '尝试太频繁，请稍后再试。', status);
  if (status === 400 || status === 404 || status === 409 || status === 410 || status === 422)
    return new AuthError('invalid', text || '请求无效。', status);
  if (status === 502 || status === 503 || status === 504)
    return new AuthError('unavailable', '服务暂时不可用，请稍后再试。', status);
  return new AuthError('server', text || `服务器错误（${status}）。`, status);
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
    if (this.mode === 'key') return this.key?.startsWith('lck_') ? '个人密钥' : '测试令牌';
    if (this.mode === 'local') return '本机';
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
      throw new AuthError('network', '网络连接失败，请检查网络后重试。');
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
    if (!token) throw new AuthError('server', '服务器返回的登录信息不完整。');
    this.mode = 'account';
    this.accessToken = token;
    this.expiresAt = Date.now() + 1000 * Number(data.expires_in ?? 900);
    if (data.user) this.user = data.user;
  }

  /** On page load: a stored manual key wins (explicit choice); otherwise try the refresh cookie. */
  async restore() {
    const stored = storage()?.getItem(KEY_STORAGE);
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
      if (remember) storage()?.setItem(KEY_STORAGE, this.key);
    } catch {
      // storage blocked: this visit only
    }
  }

  forgetKey() {
    try {
      storage()?.removeItem(KEY_STORAGE);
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
    if (this.mode !== 'account') throw new AuthError('auth', '请先登录。');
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
      if (!ticket) throw new AuthError('server', '服务器没有返回连接票据。');
      return {ticket};
    }
    // No ticket endpoint yet (or, for a legacy token, not accepted there): the original query-token path.
    if (this.mode === 'key') return {token: this.key};
    throw new AuthError('unavailable', '登录服务尚未开放，请使用「直接输入访问密钥」。', result.status);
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
      if (data.local === true) return {local: true, ...(data.control === true ? {control: true} : {}), feishu: false, invite: false};
      return {feishu: data.feishu === true, invite: data.invite !== false};
    } catch {
      return {feishu: false, invite: true};
    }
  }
}
