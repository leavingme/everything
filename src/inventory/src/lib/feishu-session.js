import { sharedInventory } from './shared-api.js';

const logoutKey = 'inventory.feishu.signedOut';
const sdkUrl = 'https://lf-scm-cn.feishucdn.com/lark/op/h5-js-sdk-1.5.44.js';

export const feishuInventory = sharedInventory && /(?:Feishu|Lark)/i.test(globalThis.navigator?.userAgent || '');

let sdkReady;
function loadSdk() {
  sdkReady ||= new Promise((resolve, reject) => {
    const ready = () => {
      if (!window.h5sdk?.ready) return reject(new Error('feishu_sdk_unavailable'));
      window.h5sdk.ready(resolve);
    };
    if (window.h5sdk?.ready) {
      ready();
      return;
    }
    const script = document.createElement('script');
    script.src = sdkUrl;
    script.onload = ready;
    script.onerror = () => reject(new Error('feishu_sdk_unavailable'));
    document.head.append(script);
  });
  return sdkReady;
}

function getCode(appId) {
  return new Promise((resolve, reject) => {
    const success = ({ code }) => {
      if (typeof code === 'string' && code) resolve(code);
      else reject(new Error('feishu_code_missing'));
    };
    const fail = () => reject(new Error('feishu_authorization_failed'));
    const legacy = () => {
      if (window.tt?.requestAuthCode) window.tt.requestAuthCode({ appId, success, fail });
      else fail();
    };
    if (window.tt?.requestAccess) {
      window.tt.requestAccess({
        appID: appId,
        scopeList: [],
        success,
        fail: error => error?.errno === 103 ? legacy() : fail(),
      });
    } else {
      legacy();
    }
  });
}

export function feishuLoginPaused() {
  if (!feishuInventory) return false;
  try {
    return sessionStorage.getItem(logoutKey) === '1';
  } catch {
    return false;
  }
}

export function pauseFeishuLogin() {
  if (!feishuInventory) return;
  try {
    sessionStorage.setItem(logoutKey, '1');
  } catch {}
}

export async function signInToFeishuInventory() {
  if (!feishuInventory) {
    location.assign('/api/feishu/login');
    return false;
  }
  const config = await fetch('/api/feishu/config', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!config.ok) throw new Error('feishu_config_unavailable');
  const { appId } = await config.json();
  if (!/^cli_[a-z0-9]+$/.test(appId || '')) throw new Error('feishu_config_unavailable');
  const code = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      sdkReady = undefined;
      reject(new Error('feishu_authorization_timeout'));
    }, 12_000);
    loadSdk().then(() => getCode(appId)).then(resolve, error => {
      sdkReady = undefined;
      reject(error);
    }).finally(() => clearTimeout(timeout));
  });
  const response = await fetch('/api/feishu/inventory-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('feishu_inventory_session_failed');
  try {
    sessionStorage.removeItem(logoutKey);
  } catch {}
  return true;
}

export async function signOutOfSharedInventory() {
  const response = await fetch('/api/feishu/logout', { method: 'POST', cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw new Error('inventory_logout_failed');
  pauseFeishuLogin();
}
