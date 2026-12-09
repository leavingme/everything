export const sharedInventory = import.meta.env?.VITE_INVENTORY_SHARED === '1';
const api = '/api/shared-inventory';

export async function sharedRequest(path, { method = 'GET', body, contentType } = {}) {
  const token = globalThis.puter?.authToken;
  if (!token) throw new Error('请先使用飞书登录。');
  const headers = { Authorization: 'Bearer ' + token };
  if (contentType) headers['Content-Type'] = contentType;
  const send = () => fetch(api + path, { method, headers, body, cache: 'no-store', redirect: 'error' });
  let response;
  try {
    response = await send();
  } catch (error) {
    if (method !== 'POST') throw error;
    // A retry reuses the same operation ID even if the first response was lost.
    response = await send();
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(detail.message || '共享库存请求失败，请检查连接后重试。');
    error.code = detail.code;
    throw error;
  }
  return response;
}

export const sharedJson = async (path, value) => (await sharedRequest(path, value === undefined ? {} : {
  method: 'POST', body: JSON.stringify(value), contentType: 'application/json',
})).json();
