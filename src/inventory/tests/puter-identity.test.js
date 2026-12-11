import { afterEach, expect, it, vi } from 'vitest';
import { createPuterIdentity } from '../server/puter-identity.js';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('mysql2/promise', () => ({ default: { createPool: () => ({ execute }) } }));

const uuid = '12345678-1234-4234-8234-123456789abc';
const appUid = 'app-' + uuid;
const compressedUid = 'EjRWeBI0QjSCNBI0VniavA==';
const whoamiUrl = 'https://puter.example/whoami';
const identity = createPuterIdentity({ whoamiUrl, databaseUrl: 'fixture', appUid });
const tokenFor = (claims) => 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';

afterEach(() => {
  vi.unstubAllGlobals();
  execute.mockReset();
});

it('verifies a compressed Puter application token before resolving the Feishu tenant', async () => {
  const token = tokenFor({ v: '2', t: 'au', au: compressedUid });
  const fetch = vi.fn().mockResolvedValue(Response.json({ uuid }));
  vi.stubGlobal('fetch', fetch);
  execute.mockResolvedValue([[{ tenant: 'company', name: 'employee' }]]);
  await expect(identity.identify(token)).resolves.toEqual({ id: uuid, tenant: 'company', name: 'employee' });
  expect(fetch).toHaveBeenCalledWith(new URL(whoamiUrl), expect.objectContaining({
    headers: { Authorization: 'Bearer ' + token },
  }));
});

it('rejects another app, a session token and conflicting aliases before contacting Puter', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const claims of [
    { t: 'au', au: 'AAAAAAAAAAAAAAAAAAAAAA==' },
    { t: 's', au: compressedUid },
    { t: 'au', au: compressedUid, app_uid: 'another-app' },
    { type: 'app-under-user', app_uid: appUid, t: 's' },
  ]) {
    await expect(identity.identify(tokenFor(claims))).resolves.toBeNull();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects an Inventory token if Puter cannot verify its session', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  await expect(identity.identify(tokenFor({ t: 'au', au: compressedUid }))).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
});
