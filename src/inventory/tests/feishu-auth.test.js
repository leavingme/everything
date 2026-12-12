import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFeishuAuth, importEmployees } from '../server/feishu-auth.js';
import { createSharedInventory } from '../server/shared-inventory.js';

const origin = 'https://inventory.example';
const tenant = 'hengtai-fixture';
const actorId = '14959b27-3ae1-467c-bf96-6cf259c2a028';
const companyEmployee = { openId: 'ou_alice', actorId, enabled: true };
const api = '/api/shared-inventory';
const authApi = '/api/feishu';
let directory, database, base, server, inventory, auth, provider;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'inventory-feishu-test-'));
  database = join(directory, 'inventory.db');
  importEmployees({ database, tenant, employees: [companyEmployee] });
  const profiles = new Map([
    ['alice', { tenant_key: tenant, open_id: 'ou_alice', name: 'Alice' }],
    ['safari', { tenant_key: tenant, open_id: 'ou_alice', name: 'Alice' }],
    ['external', { tenant_key: 'external', open_id: 'ou_alice' }],
    ['first', { tenant_key: tenant, open_id: 'ou_new', name: 'New employee' }],
    ['repeat', { tenant_key: tenant, open_id: 'ou_new', name: 'New employee' }],
  ]);
  const used = new Set();
  provider = vi.fn(async (url, options) => {
    if (url.endsWith('/tenant_access_token/internal')) {
      expect(JSON.parse(options.body)).toEqual({ app_id: 'cli_fixture', app_secret: 'fixture-secret' });
      return Response.json({ code: 0, tenant_access_token: 'tenant-token' });
    }
    if (url.endsWith('/jssdk/ticket/get')) {
      expect(options.method).toBe('POST');
      expect(options.headers.Authorization).toBe('Bearer tenant-token');
      return Response.json({ code: 0, data: { ticket: 'test-ticket', expire_in: 7200 } });
    }
    if (url.endsWith('/tenant/v2/tenant/query')) {
      expect(options.headers.Authorization).toBe('Bearer tenant-token');
      return Response.json({ code: 0, data: { tenant: { tenant_key: tenant, name: ' 恒泰测试公司 ' } } });
    }
    if (url.endsWith('/oauth/token')) {
      const { code } = JSON.parse(options.body);
      if (used.has(code) || !profiles.has(code)) return Response.json({ code: 20074 }, { status: 400 });
      used.add(code);
      return Response.json({ code: 0, access_token: 'token-' + code });
    }
    const key = options.headers.Authorization.slice('Bearer token-'.length);
    return Response.json({ code: 0, data: profiles.get(key) });
  });
  auth = createFeishuAuth({
    database, tenant, appId: 'cli_fixture', appSecret: 'fixture-secret', origin,
    fallbackCompanyName: '恒泰', request: provider,
  });
  inventory = createSharedInventory({ database, tenant, identifyRequest: auth.identifyRequest, companyName: auth.companyName });
  server = createServer(async (req, res) => {
    if (await auth.handle(req, res) || await inventory.handle(req, res)) return;
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  auth.close();
  inventory.close();
  rmSync(directory, { recursive: true, force: true });
});

const send = (path, { method = 'GET', cookie, from = origin, body } = {}) =>
  fetch(base + path, {
    method,
    redirect: 'manual',
    headers: { Origin: from, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
const exchange = (code, extra) => send(authApi + '/inventory-session', { method: 'POST', body: { code }, ...extra });
const getCookie = (response, key) => response.headers.getSetCookie().find(cookie => cookie.startsWith(key + '='))?.split(';')[0];

it('logs in inside Feishu and audits stock writes using the imported historical actor ID', async () => {
  expect((await send(api + '/session')).status).toBe(401);
  const response = await exchange('alice');
  expect(response.status).toBe(204);
  expect(response.headers.getSetCookie()[0]).toContain('; Secure; HttpOnly; SameSite=Lax;');
  const cookie = getCookie(response, '__Host-inventory-session');
  const tokenBody = JSON.parse(provider.mock.calls[0][1].body);
  expect(tokenBody).not.toHaveProperty('redirect_uri');
  expect(await (await send(api + '/session', { cookie })).json()).toEqual({ actor: 'Alice' });

  const body = { id: randomUUID(), changes: [{ key: 'inv:products:v1', patch: { value: [{ id: 'item', quantity: 3 }] } }], actor: 'spoofed' };
  expect((await send(api + '/commit', { method: 'POST', cookie, body, from: 'https://external.example' })).status).toBe(403);
  expect((await send(api + '/commit', { method: 'POST', cookie, body })).status).toBe(200);
  expect((await send(api + '/commit', { method: 'POST', cookie, body })).status).toBe(200);
  expect(await (await send(api + '/values', { cookie })).json()).toMatchObject({ values: { 'inv:products:v1': [{ id: 'item', quantity: 3 }] } });
  expect((await (await send(api + '/audit', { cookie })).json()).map(row => row.actor)).toEqual(['Alice']);
  const db = new DatabaseSync(database);
  expect(db.prepare('SELECT actor FROM inventory_audit').get().actor).toBe(actorId);
  expect(db.prepare('SELECT token_hash FROM inventory_session').get().token_hash).not.toBe(cookie.split('=')[1]);
  db.close();

  expect((await exchange('alice')).status).toBe(401);
  expect((await send(authApi + '/logout', { method: 'POST', cookie, from: 'https://external.example' })).status).toBe(403);
  expect((await send(authApi + '/logout', { method: 'POST', cookie })).status).toBe(204);
  expect((await send(api + '/session', { cookie })).status).toBe(401);
});

it('provisions one audit identity when a verified employee first signs in', async () => {
  const responses = await Promise.all([exchange('first'), exchange('repeat')]);
  for (const response of responses) {
    expect(response.status).toBe(204);
    const cookie = getCookie(response, '__Host-inventory-session');
    expect((await send(api + '/session', { cookie })).status).toBe(200);
  }
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    expect(db.prepare('SELECT actor_id FROM inventory_employee WHERE tenant = ? AND open_id = ? AND enabled = 1').all(tenant, 'ou_new')).toEqual([
      { actor_id: expect.any(String) },
    ]);
  } finally {
    db.close();
  }
});

it('rejects external tenants, disabled employees and cross-origin login', async () => {
  expect((await exchange('alice', { from: 'https://external.example' })).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  importEmployees({ database, tenant, employees: [{ ...companyEmployee, enabled: false }] });
  for (const code of ['external', 'alice']) {
    const response = await exchange(code);
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
  }
});

it('returns only the verified company name after login and shares the lookup across requests', async () => {
  expect((await send(api + '/company')).status).toBe(401);
  expect(provider).not.toHaveBeenCalled();
  const cookie = getCookie(await exchange('alice'), '__Host-inventory-session');
  const responses = await Promise.all([send(api + '/company', { cookie }), send(api + '/company', { cookie })]);
  for (const response of responses) {
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ name: '恒泰测试公司' });
  }
  expect(provider.mock.calls.filter(([url]) => url.endsWith('/tenant/v2/tenant/query'))).toHaveLength(1);
});

it.each([
  ['returns a different tenant', { code: 0, data: { tenant: { tenant_key: 'external', name: 'Outside Company' } } }, 200],
  ['denies access to company information', { code: 99991672 }, 400],
])('uses the configured company name when Feishu %s', async (_, payload, status) => {
  const cookie = getCookie(await exchange('alice'), '__Host-inventory-session');
  const request = provider.getMockImplementation();
  provider.mockImplementation((url, options) => url.endsWith('/tenant/v2/tenant/query')
    ? Response.json(payload, { status })
    : request(url, options));
  expect(await (await send(api + '/company', { cookie })).json()).toEqual({ name: '恒泰' });
  expect((await send(api + '/session', { cookie })).status).toBe(200);
});

it('binds browser OAuth to a one-use state cookie and PKCE challenge', async () => {
  const launch = await send(authApi + '/login');
  expect(launch.status).toBe(303);
  const authorize = new URL(launch.headers.get('Location'));
  expect(authorize.origin).toBe('https://accounts.feishu.cn');
  expect(authorize.searchParams.get('client_id')).toBe('cli_fixture');
  expect(authorize.searchParams.get('redirect_uri')).toBe(origin + authApi + '/callback');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  const state = authorize.searchParams.get('state');
  const cookie = getCookie(launch, '__Host-inventory-oauth');
  const callback = authApi + '/callback?code=safari&state=' + state;
  expect((await send(callback)).headers.get('Location')).toBe('/?login=failed');
  expect(provider).not.toHaveBeenCalled();
  const accepted = await send(callback, { cookie });
  expect(accepted.headers.get('Location')).toBe('/');
  const payload = JSON.parse(provider.mock.calls[0][1].body);
  expect(payload.redirect_uri).toBe(origin + authApi + '/callback');
  expect(createHash('sha256').update(payload.code_verifier).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'));
  expect((await send(api + '/session', { cookie: getCookie(accepted, '__Host-inventory-session') })).status).toBe(200);
  expect((await send(callback, { cookie })).headers.get('Location')).toBe('/?login=failed');
  expect(provider).toHaveBeenCalledTimes(2);
});

it('checks the employee grant on each request and rolls back a conflicting import', async () => {
  const cookie = getCookie(await exchange('alice'), '__Host-inventory-session');
  const another = { openId: 'ou_another', actorId: 'another', enabled: true };
  importEmployees({ database, tenant, employees: [another] });
  expect(() => importEmployees({ database, tenant, employees: [
    { ...companyEmployee, enabled: false },
    { ...another, actorId: 'reassigned' },
  ] })).toThrow();
  expect((await send(api + '/session', { cookie })).status).toBe(200);
  importEmployees({ database, tenant, employees: [{ ...companyEmployee, enabled: false }] });
  expect((await send(api + '/session', { cookie })).status).toBe(401);
  importEmployees({ database, tenant, employees: [companyEmployee] });
  expect((await send(api + '/session', { cookie })).status).toBe(401);
});

it('recognizes an operation from the legacy audit log under the migrated actor ID', async () => {
  const operation = randomUUID();
  const key = 'inv:products:v1';
  const changes = [{ key, patch: { value: [{ id: 'item', quantity: 3 }] } }];
  const db = new DatabaseSync(database);
  db.prepare('INSERT INTO inventory_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    42, tenant, operation, actorId, 'Old display name', '2026-12-01T00:00:00Z',
    'commit', JSON.stringify([key]), JSON.stringify(changes),
  );
  db.close();
  const cookie = getCookie(await exchange('alice'), '__Host-inventory-session');
  const response = await send(api + '/commit', { method: 'POST', cookie, body: { id: operation, changes } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sequence: 42 });
  expect((await (await send(api + '/audit', { cookie })).json()).map(row => row.actor)).toEqual(['Old display name']);
});

it('signs only authenticated inventory pages and reuses the server-side Feishu ticket', async () => {
  const scanConfig = (url, options) => send(authApi + '/scan-config', {
    method: 'POST', body: { url }, ...options,
  });
  const page = origin + '/?app_id=cli_fixture&value=%20';
  expect((await scanConfig(page)).status).toBe(401);
  const cookie = getCookie(await exchange('alice'), '__Host-inventory-session');
  provider.mockClear();
  expect((await scanConfig(page, { cookie, from: 'https://external.example' })).status).toBe(403);
  expect((await scanConfig('https://external.example/', { cookie })).status).toBe(400);
  expect((await scanConfig(page + '#/products', { cookie })).status).toBe(400);
  expect(provider).not.toHaveBeenCalled();

  const requestedAt = Date.now();
  const responses = await Promise.all([scanConfig(page, { cookie }), scanConfig(page, { cookie })]);
  const nonces = [];
  for (const response of responses) {
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const config = await response.json();
    const { nonceStr, timestamp } = config;
    expect(timestamp).toBeGreaterThanOrEqual(requestedAt);
    expect(timestamp).toBeLessThanOrEqual(Date.now());
    const payload = `jsapi_ticket=test-ticket&noncestr=${nonceStr}&timestamp=${timestamp}&url=${page}`;
    expect(config).toEqual({
      appId: 'cli_fixture', nonceStr, timestamp, signature: createHash('sha1').update(payload).digest('hex'),
    });
    nonces.push(nonceStr);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
  expect((await scanConfig(page, { cookie })).status).toBe(200);
  expect(provider).toHaveBeenCalledTimes(2);
});
