import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const prefix = '/api/feishu/';
const oauthStart = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize';
const oauthToken = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token';
const userInfoUrl = 'https://open.feishu.cn/open-apis/authen/v1/user_info';
const tenantTokenUrl = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal';
const tenantInfoUrl = 'https://open.feishu.cn/open-apis/tenant/v2/tenant/query';
const ticketUrl = 'https://open.feishu.cn/open-apis/jssdk/ticket/get';
const sessionCookie = '__Host-inventory-session';
const loginCookie = '__Host-inventory-oauth';
const sessionLifetime = 8 * 3600;
const loginLifetime = 300;
const opaque = /^[A-Za-z0-9_-]{43}$/;
const openIdPattern = /^ou_[A-Za-z0-9_-]{1,128}$/;
const actorIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/i;
const seed = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const now = () => Math.floor(Date.now() / 1000);

const failure = (status, code) => Object.assign(new Error(code), { status, code });

function cookie(req, key) {
  const entries = (req.headers.cookie || '').split(';').map(item => item.trim())
    .filter(item => item.startsWith(key + '='));
  const value = entries.length === 1 ? entries[0].slice(key.length + 1) : '';
  return opaque.test(value) ? value : null;
}

function setCookie(res, key, value, lifetime) {
  res.appendHeader('Set-Cookie', `${key}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${lifetime}`);
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function redirect(res, target) {
  res.writeHead(303, { Location: target }).end();
}

async function readJson(req, errorCode) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw failure(415, errorCode);
  }
  let size = 0;
  const parts = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw failure(413, errorCode);
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString());
  } catch {
    throw failure(400, errorCode);
  }
}

function validateCode(code) {
  if (typeof code !== 'string' || !code || code.length > 1024) {
    throw failure(400, 'invalid_feishu_code');
  }
  return code;
}

function openDatabase(database) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS inventory_employee (
      tenant TEXT NOT NULL, open_id TEXT NOT NULL, actor_id TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      PRIMARY KEY (tenant, open_id), UNIQUE (tenant, actor_id)
    );
    CREATE TABLE IF NOT EXISTS inventory_session (
      token_hash TEXT PRIMARY KEY, tenant TEXT NOT NULL, open_id TEXT NOT NULL,
      name TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inventory_session_expiry ON inventory_session(expires_at);
    CREATE TABLE IF NOT EXISTS inventory_oauth (
      state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inventory_oauth_expiry ON inventory_oauth(expires_at);
  `);
  return db;
}

export function importEmployees({ database, tenant, employees }) {
  if (!database || !tenant || !Array.isArray(employees) || !employees.length) {
    throw new Error('Inventory employee import requires a database, tenant and employee records.');
  }
  const openIds = new Set();
  const actorIds = new Set();
  for (const entry of employees) {
    if (!entry || typeof entry.openId !== 'string' || !openIdPattern.test(entry.openId) ||
        typeof entry.actorId !== 'string' || !actorIdPattern.test(entry.actorId) ||
        typeof entry.enabled !== 'boolean' || openIds.has(entry.openId) || actorIds.has(entry.actorId)) {
      throw new Error('Invalid or duplicate inventory employee record.');
    }
    openIds.add(entry.openId);
    actorIds.add(entry.actorId);
  }
  const db = openDatabase(database);
  try {
    const find = db.prepare('SELECT actor_id FROM inventory_employee WHERE tenant = ? AND open_id = ?');
    const write = db.prepare(`
      INSERT INTO inventory_employee (tenant, open_id, actor_id, enabled) VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant, open_id) DO UPDATE SET enabled = excluded.enabled
    `);
    const revoke = db.prepare('DELETE FROM inventory_session WHERE tenant = ? AND open_id = ?');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { openId, actorId, enabled } of employees) {
        const existing = find.get(tenant, openId);
        if (existing && existing.actor_id !== actorId) throw new Error('An existing inventory actor ID cannot be reassigned.');
        write.run(tenant, openId, actorId, Number(enabled));
        if (!enabled) revoke.run(tenant, openId);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

export function createFeishuAuth({ database, tenant, appId, appSecret, origin, fallbackCompanyName = '', request = fetch }) {
  if (!database || !tenant || !/^cli_[a-z0-9]+$/.test(appId || '') || !appSecret || !origin) {
    throw new Error('Set the inventory database, tenant, HTTPS origin and Feishu app credentials.');
  }
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) throw new Error('Use an HTTPS inventory origin without a path.');
  const callbackUrl = origin + prefix + 'callback';
  const db = openDatabase(database);
  const employee = db.prepare('SELECT actor_id FROM inventory_employee WHERE tenant = ? AND open_id = ? AND enabled = 1');
  const provisionEmployee = db.prepare(`
    INSERT INTO inventory_employee (tenant, open_id, actor_id, enabled) VALUES (?, ?, ?, 1)
    ON CONFLICT (tenant, open_id) DO NOTHING
  `);
  const deleteSession = db.prepare('DELETE FROM inventory_session WHERE token_hash = ?');
  const expireSessions = db.prepare('DELETE FROM inventory_session WHERE expires_at <= ?');
  const insertSession = db.prepare('INSERT INTO inventory_session VALUES (?, ?, ?, ?, ?)');
  const session = db.prepare(`
    SELECT e.actor_id AS id, s.name, s.tenant
    FROM inventory_session s JOIN inventory_employee e ON s.tenant = e.tenant AND s.open_id = e.open_id
    WHERE s.token_hash = ? AND s.tenant = ? AND s.expires_at > ? AND e.enabled = 1
  `);
  const expireLogins = db.prepare('DELETE FROM inventory_oauth WHERE expires_at <= ?');
  const startLogin = db.prepare('INSERT INTO inventory_oauth VALUES (?, ?, ?)');
  const consumeLogin = db.prepare('DELETE FROM inventory_oauth WHERE state_hash = ? RETURNING verifier, expires_at');

  function requireOrigin(req) {
    if (req.headers.origin !== origin) throw failure(403, 'inventory_origin_not_allowed');
  }

  function revoke(req) {
    const token = cookie(req, sessionCookie);
    if (token) deleteSession.run(digest(token));
  }

  async function providerJson(endpoint, options, rejectedStatus) {
    let response, data;
    try {
      response = await request(endpoint, { signal: AbortSignal.timeout(8000), ...options, redirect: 'error' });
      data = await response.json();
    } catch {
      throw failure(502, 'feishu_unavailable');
    }
    if (response.status >= 500 || response.status === 429) throw failure(502, 'feishu_unavailable');
    if (!response.ok || !data || (data.code !== undefined && data.code !== 0)) {
      throw failure(rejectedStatus, 'feishu_login_rejected');
    }
    return data;
  }

  async function fetchTenantToken(signal = AbortSignal.timeout(8000)) {
    const { tenant_access_token: token } = await providerJson(tenantTokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal,
    }, 502);
    if (typeof token !== 'string' || !token) throw failure(502, 'feishu_unavailable');
    return token;
  }

  let cachedCompany;
  let companyRequest;

  async function fetchCompanyName() {
    const signal = AbortSignal.timeout(3000);
    const token = await fetchTenantToken(signal);
    const { data } = await providerJson(tenantInfoUrl, {
      headers: { Authorization: 'Bearer ' + token },
      signal,
    }, 502);
    const company = data?.tenant;
    return company?.tenant_key === tenant && typeof company.name === 'string' ? company.name.trim() : '';
  }

  async function companyName() {
    if (cachedCompany?.refreshAt > now()) return cachedCompany.name;
    return companyRequest ??= fetchCompanyName().catch(() => '').then((name) => {
      cachedCompany = { name: name || fallbackCompanyName, refreshAt: now() + (name ? 3600 : 60) };
      return cachedCompany.name;
    }).finally(() => { companyRequest = undefined; });
  }

  let cachedTicket;
  let ticketRequest;

  async function fetchScanTicket() {
    const token = await fetchTenantToken();
    const { data } = await providerJson(ticketUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: '{}',
    }, 502);
    if (typeof data?.ticket !== 'string' || !data.ticket || !Number.isFinite(data.expire_in) || data.expire_in <= 0) {
      throw failure(502, 'feishu_unavailable');
    }
    cachedTicket = { value: data.ticket, refreshAt: now() + Math.max(0, data.expire_in - 60) };
    return cachedTicket.value;
  }

  async function scanConfig(req) {
    if (!identifyRequest(req)) throw failure(401, 'inventory_login_required');
    const { url: pageUrl } = await readJson(req, 'invalid_feishu_page') ?? {};
    const page = typeof pageUrl === 'string' ? URL.parse(pageUrl) : null;
    if (!page || page.origin !== origin || page.username || page.password ||
        pageUrl.includes('#') || !['/', '/index.html'].includes(page.pathname)) {
      throw failure(400, 'invalid_feishu_page');
    }
    const ticket = cachedTicket?.refreshAt > now() ? cachedTicket.value
      : await (ticketRequest ??= fetchScanTicket().finally(() => { ticketRequest = undefined; }));
    const timestamp = Date.now();
    const nonceStr = seed();
    const payload = `jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${pageUrl}`;
    const signature = createHash('sha1').update(payload).digest('hex');
    return { appId, timestamp, nonceStr, signature };
  }

  async function establish(req, res, code, browser = undefined) {
    const credentials = {
      grant_type: 'authorization_code', client_id: appId, client_secret: appSecret, code,
      ...(browser && { redirect_uri: callbackUrl, code_verifier: browser.verifier }),
    };
    const { access_token: accessToken } = await providerJson(oauthToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    }, 401);
    if (typeof accessToken !== 'string' || !accessToken) throw failure(401, 'feishu_login_rejected');
    const { data: user } = await providerJson(userInfoUrl, {
      headers: { Authorization: 'Bearer ' + accessToken },
    }, 502);
    if (user?.tenant_key !== tenant || typeof user.open_id !== 'string' || !openIdPattern.test(user.open_id)) {
      throw failure(403, 'inventory_account_not_allowed');
    }
    const name = typeof user.name === 'string' ? user.name.trim().slice(0, 100) : '';
    const token = seed();
    db.exec('BEGIN IMMEDIATE');
    try {
      provisionEmployee.run(tenant, user.open_id, randomUUID());
      const binding = employee.get(tenant, user.open_id);
      if (!binding) throw failure(403, 'inventory_account_not_allowed');
      const issuedAt = now();
      revoke(req);
      expireSessions.run(issuedAt);
      insertSession.run(digest(token), tenant, user.open_id, name || binding.actor_id, issuedAt + sessionLifetime);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    setCookie(res, sessionCookie, token, sessionLifetime);
  }

  function identifyRequest(req) {
    if (req.method !== 'GET') requireOrigin(req);
    const token = cookie(req, sessionCookie);
    return token ? session.get(digest(token), tenant, now()) : null;
  }

  async function handle(req, res) {
    const target = new URL(req.url, origin);
    if (!target.pathname.startsWith(prefix)) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const path = target.pathname.slice(prefix.length);
    try {
      if (req.method === 'GET' && path === 'config') {
        json(res, 200, { appId });
      } else if (req.method === 'POST' && path === 'scan-config') {
        json(res, 200, await scanConfig(req));
      } else if (req.method === 'GET' && path === 'login') {
        const state = seed(), verifier = seed();
        expireLogins.run(now());
        const previous = cookie(req, loginCookie);
        if (previous) consumeLogin.get(digest(previous));
        startLogin.run(digest(state), verifier, now() + loginLifetime);
        setCookie(res, loginCookie, state, loginLifetime);
        const authorize = new URL(oauthStart);
        authorize.search = new URLSearchParams({
          client_id: appId, redirect_uri: callbackUrl, response_type: 'code',
          state, code_challenge: digest(verifier), code_challenge_method: 'S256',
          target_tenant: tenant,
        });
        redirect(res, authorize.href);
      } else if (req.method === 'GET' && path === 'callback') {
        const state = target.searchParams.get('state');
        const expected = cookie(req, loginCookie);
        if (!expected || !opaque.test(state || '') || !timingSafeEqual(Buffer.from(state), Buffer.from(expected))) {
          throw failure(400, 'invalid_feishu_state');
        }
        const pending = consumeLogin.get(digest(state));
        setCookie(res, loginCookie, '', 0);
        if (!pending || pending.expires_at <= now()) throw failure(400, 'invalid_feishu_state');
        await establish(req, res, validateCode(target.searchParams.get('code')), pending);
        redirect(res, '/');
      } else if (req.method === 'POST' && path === 'inventory-session') {
        requireOrigin(req);
        const body = await readJson(req, 'invalid_feishu_code');
        await establish(req, res, validateCode(body?.code));
        res.writeHead(204).end();
      } else if (req.method === 'POST' && path === 'logout') {
        requireOrigin(req);
        revoke(req);
        setCookie(res, sessionCookie, '', 0);
        res.writeHead(204).end();
      } else {
        json(res, 404, { code: 'not_found' });
      }
    } catch (error) {
      const status = error.status || 500;
      const code = error.code && error.status ? error.code : 'inventory_login_unavailable';
      if (req.method === 'GET' && path === 'callback') redirect(res, '/?login=failed');
      else json(res, status, { code });
    }
    return true;
  }

  return { handle, identifyRequest, companyName, close: () => db.close() };
}
