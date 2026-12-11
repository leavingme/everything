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

export function useFeishuScanner() {
  return feishuInventory && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function scanError(stage, ...codes) {
  // Feishu may include the signing ticket or the current URL in its error text.
  const code = codes.find(value => /^[0-9]{3,10}$/.test(String(value)));
  return Object.assign(new Error(stage), { reference: code ? `${stage}-${code}` : stage });
}

let scanAuthorization;
function authorizeScanner(url) {
  if (scanAuthorization?.url === url) return scanAuthorization.promise;

  const signal = AbortSignal.timeout(20_000);
  const request = (async () => {
    const [response] = await Promise.all([
      fetch('/api/feishu/scan-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
        cache: 'no-store', redirect: 'error', signal,
      }),
      loadSdk(),
    ]);
    if (!response.ok) throw scanError('HTTP', response.status);
    if (!window.h5sdk?.config || !window.tt?.scanCode) throw scanError('SDK');
    const config = await response.json();
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      window.h5sdk.config({
        ...config,
        jsApiList: ['scanCode'],
        onSuccess: () => window.h5sdk.ready(resolve),
        onFail: ({ errCode, errorCode, errno } = {}) => reject(scanError('AUTH', errCode, errorCode, errno)),
      });
    });
  })();
  const auth = {
    url,
    promise: new Promise((resolve, reject) => {
      const timeout = () => reject(scanError('TIMEOUT'));
      signal.addEventListener('abort', timeout, { once: true });
      request.then(resolve, reject).finally(() => signal.removeEventListener('abort', timeout));
    }).catch(error => {
      if (scanAuthorization === auth) scanAuthorization = undefined;
      sdkReady = undefined;
      throw error;
    }),
  };
  scanAuthorization = auth;
  return auth.promise;
}

export async function scanWithFeishu(isActive) {
  await authorizeScanner(location.href.split('#')[0]);
  if (!isActive()) return null;
  return new Promise((resolve, reject) => {
    window.tt.scanCode({
      scanType: ['barCode', 'qrCode'],
      success: ({ result }) => {
        if (typeof result === 'string' && result.trim()) resolve(result);
        else reject(new Error('feishu_scan_empty'));
      },
      fail: ({ errno, errMsg } = {}) => {
        if (Number(errno) === 1505002 || /cancel/i.test(errMsg || '')) resolve(null);
        else reject(scanError('SCAN', errno));
      },
    });
  });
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
