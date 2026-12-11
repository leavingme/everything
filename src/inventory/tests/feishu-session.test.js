// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_INVENTORY_SHARED', '1');
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Feishu/7.0' });
  vi.stubGlobal('h5sdk', { ready: callback => callback() });
  vi.stubGlobal('tt', {});
  vi.stubGlobal('fetch', vi.fn(async url =>
    url === '/api/feishu/config' ? Response.json({ appId: 'cli_testapp' }) : new Response(null, { status: 204 })));
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('exchanges a Feishu code with the inventory server without loading Puter', async () => {
  tt.requestAccess = vi.fn(({ success }) => success({ code: 'test-code' }));
  const { signInToFeishuInventory, signOutOfSharedInventory, feishuLoginPaused } = await import('../src/lib/feishu-session.js');
  await signOutOfSharedInventory();
  expect(feishuLoginPaused()).toBe(true);
  await signInToFeishuInventory();
  expect(tt.requestAccess).toHaveBeenCalledWith(expect.objectContaining({ appID: 'cli_testapp', scopeList: [] }));
  expect(fetch).toHaveBeenCalledWith('/api/feishu/inventory-session', expect.objectContaining({
    method: 'POST', body: '{"code":"test-code"}', credentials: 'same-origin', redirect: 'error',
  }));
  expect(feishuLoginPaused()).toBe(false);
});

it('reports a rejected exchange and keeps the sign-out state', async () => {
  tt.requestAccess = ({ success }) => success({ code: 'test-code' });
  const { signInToFeishuInventory, pauseFeishuLogin, feishuLoginPaused } = await import('../src/lib/feishu-session.js');
  pauseFeishuLogin();
  fetch.mockResolvedValueOnce(Response.json({ appId: 'cli_testapp' }));
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(signInToFeishuInventory()).rejects.toThrow('feishu_inventory_session_failed');
  expect(feishuLoginPaused()).toBe(true);
});

it('uses requestAuthCode only when requestAccess is unsupported', async () => {
  tt.requestAccess = ({ fail }) => fail({ errno: 103 });
  tt.requestAuthCode = vi.fn(({ success }) => success({ code: 'test-code' }));
  const { signInToFeishuInventory } = await import('../src/lib/feishu-session.js');
  await signInToFeishuInventory();
  expect(tt.requestAuthCode).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_testapp' }));
});

it('leaves Safari outside the Feishu client flow', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Version/26.0 Safari/605.1.15' });
  const { feishuInventory } = await import('../src/lib/feishu-session.js');
  expect(feishuInventory).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('reports only the numeric Feishu signing error and retries with a fresh signature', async () => {
  fetch.mockImplementation(async () => Response.json({ appId: 'cli_testapp' }));
  h5sdk.config = vi.fn()
    .mockImplementationOnce(({ onFail }) => onFail({
      errno: 2601002, errorCode: 333444, errorMessage: 'provider details with private ticket',
    }))
    .mockImplementationOnce(({ onSuccess }) => onSuccess());
  tt.scanCode = vi.fn(({ success }) => success({ result: '0001234' }));

  const { scanWithFeishu } = await import('../src/lib/feishu-session.js');
  await expect(scanWithFeishu(() => true)).rejects.toMatchObject({
    message: 'AUTH', reference: 'AUTH-333444',
  });
  expect(tt.scanCode).not.toHaveBeenCalled();
  await expect(scanWithFeishu(() => true)).resolves.toBe('0001234');
  expect(fetch).toHaveBeenCalledTimes(2);
});
