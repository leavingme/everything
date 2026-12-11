import { DatabaseSync } from 'node:sqlite';
import { applyInventoryPatch } from '../src/lib/persistence.js';

export const sharedPrefix = '/api/shared-inventory';
const maxJsonBytes = 8 * 1024 * 1024;
const collectionKeys = new Set([
  'inv:settings:v1', 'inv:products:v1', 'inv:products:v2', 'inv:families:v1',
  'inv:locations:v1', 'inv:suppliers:v1', 'inv:activity:v1', 'inv:archives:v1',
  'inv:orders:v1', 'inv:counts:v1', 'inv:stocktakes:v1', 'inv:takeout:v1',
  'inv:snapshots:v1', 'inv:backups:v1',
]);
const dynamicKey = /^inv:(?:activity:v1:\d{4}-(?:0[1-9]|1[0-2])|backup:[A-Za-z0-9_-]{1,96})$/;
const photoKey = /^inventory\/images\/[A-Za-z0-9_-]{1,96}\.webp$/;
const operationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalidProperties = new Set(['__proto__', 'prototype', 'constructor']);
const validKey = (key) => typeof key === 'string' && (collectionKeys.has(key) || dynamicKey.test(key));
const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const unauthorized = () => Object.assign(new Error('请先使用飞书登录。'), { status: 401 });
const forbidden = () => Object.assign(new Error('此账号没有访问恒泰共享库存的权限。'), { status: 403 });
const assert = (condition, message) => { if (!condition) throw invalid(message); };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateTree(value, depth = 0) {
  assert(depth < 45, '库存数据嵌套过深。');
  if (typeof value === 'number') assert(Number.isFinite(value), '库存值必须是有限数值。');
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert(!invalidProperties.has(key), '库存数据包含无效字段。');
      validateTree(child, depth + 1);
    }
  }
}

function validatePatch(patch) {
  assert(object(patch), '无法读取库存变更。');
  const types = ['add', 'by', 'fields', 'remove', 'value'].filter((key) => Object.hasOwn(patch, key) && (key !== 'remove' || !Array.isArray(patch.remove)));
  assert(types.length === 1, '库存变更格式无效。');
  if (types[0] === 'add') assert(typeof patch.add === 'number', '库存增减量必须是数值。');
  if (types[0] === 'remove') assert(patch.remove === true, '删除变更无效。');
  if (types[0] === 'fields') {
    assert(object(patch.fields), '库存字段变更无效。');
    Object.values(patch.fields).forEach(validatePatch);
  }
  if (types[0] === 'by') {
    assert(['id', 'productId', 'month', 'date'].includes(patch.by), '库存记录标识无效。');
    assert(Array.isArray(patch.rows) && Array.isArray(patch.insert) && Array.isArray(patch.remove), '库存记录变更无效。');
    assert(patch.remove.every((id) => typeof id === 'string'), '删除记录标识无效。');
    assert(patch.order === undefined || (Array.isArray(patch.order) && patch.order.every((id) => typeof id === 'string')), '记录排序无效。');
    for (const row of patch.rows) {
      assert(Array.isArray(row) && row.length === 3 && typeof row[0] === 'string' && typeof row[2] === 'boolean', '记录变更无效。');
      validatePatch(row[1]);
    }
    for (const row of patch.insert) {
      assert(Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && (row[1] === null || typeof row[1] === 'string'), '新增记录无效。');
    }
  }
}

function validateValue(key, value) {
  if (value == null) return;
  const objectValue = key === 'inv:settings:v1' || key === 'inv:takeout:v1' || key === 'inv:counts:v1' || key.startsWith('inv:backup:');
  assert(objectValue ? object(value) : Array.isArray(value), '库存集合格式无效。');
  if (key !== 'inv:products:v2' && key !== 'inv:products:v1') return;
  for (const product of value) {
    assert(object(product) && typeof product.id === 'string', '商品记录无效。');
    const nonNegative = (quantity) => typeof quantity === 'number' && Number.isFinite(quantity) && quantity >= 0;
    assert(product.quantity == null || nonNegative(product.quantity), '商品库存不能为负数。');
    assert(product.stock == null || (object(product.stock) && Object.values(product.stock).every(nonNegative)), '仓库库存不能为负数。');
    if (product.lots != null) {
      assert(object(product.lots) && Object.values(product.lots).every((lots) =>
        Array.isArray(lots) && lots.every((lot) => object(lot) && nonNegative(lot.qty))), '批次库存不能为负数。');
    }
  }
}

async function readBody(req, maximum) {
  if (Number(req.headers['content-length']) > maximum) throw Object.assign(new Error('内容超过允许大小。'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximum) {
      req.resume();
      throw Object.assign(new Error('内容超过允许大小。'), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  assert(req.headers['content-type']?.split(';')[0] === 'application/json', '请求需要 JSON 格式。');
  const raw = await readBody(req, maxJsonBytes);
  let value;
  try { value = JSON.parse(raw); } catch { throw invalid('请求不是有效 JSON。'); }
  validateTree(value);
  return value;
}

function imageType(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())) return 'image/gif';
  throw invalid('不支持的图片格式。');
}

export function createSharedInventory({ database, tenant, identify, identifyRequest, canAccess = () => true, companyName = () => '' }) {
  if (!tenant || typeof (identifyRequest ?? identify) !== 'function') {
    throw new Error('Shared inventory requires a configured tenant and identity verifier.');
  }
  const authenticate = identifyRequest ?? (req => {
    const token = /^Bearer ([^\s,]{1,8192})$/i.exec(req.headers.authorization ?? '')?.[1];
    return token ? identify(token) : null;
  });
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS inventory_value (tenant TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY (tenant, key));
    CREATE TABLE IF NOT EXISTS inventory_photo (tenant TEXT, key TEXT, type TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (tenant, key));
    CREATE TABLE IF NOT EXISTS inventory_audit (
      sequence INTEGER PRIMARY KEY, tenant TEXT NOT NULL, operation TEXT, actor TEXT NOT NULL,
      actor_name TEXT NOT NULL, recorded_at TEXT NOT NULL, action TEXT NOT NULL,
      keys TEXT NOT NULL, payload TEXT, UNIQUE (tenant, operation)
    );
    CREATE INDEX IF NOT EXISTS inventory_audit_tenant ON inventory_audit (tenant, sequence);
  `);
  const read = db.prepare('SELECT value FROM inventory_value WHERE tenant = ? AND key = ?');
  const allValues = db.prepare('SELECT key, value FROM inventory_value WHERE tenant = ? AND key NOT LIKE ? AND key NOT LIKE ?');
  const write = db.prepare('INSERT INTO inventory_value VALUES (?, ?, ?) ON CONFLICT(tenant, key) DO UPDATE SET value = excluded.value');
  const remove = db.prepare('DELETE FROM inventory_value WHERE tenant = ? AND key = ?');
  const previous = db.prepare('SELECT actor, payload, sequence FROM inventory_audit WHERE tenant = ? AND operation = ?');
  const audit = db.prepare('INSERT INTO inventory_audit (tenant, operation, actor, actor_name, recorded_at, action, keys, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const auditList = db.prepare('SELECT sequence, actor_name AS actor, recorded_at AS recordedAt, action, keys FROM inventory_audit WHERE tenant = ? ORDER BY sequence DESC LIMIT 100');
  const photoRead = db.prepare('SELECT type, bytes FROM inventory_photo WHERE tenant = ? AND key = ?');
  const photoWrite = db.prepare('INSERT INTO inventory_photo VALUES (?, ?, ?, ?) ON CONFLICT(tenant, key) DO UPDATE SET type = excluded.type, bytes = excluded.bytes');
  const photoDelete = db.prepare('DELETE FROM inventory_photo WHERE tenant = ? AND key = ?');

  const valueFor = (key) => JSON.parse(read.get(tenant, key)?.value ?? 'null');
  function transaction(run) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function appendAudit(actor, action, keys, operation = null, payload = null) {
    return Number(audit.run(tenant, operation, actor.id, actor.name, new Date().toISOString(), action, JSON.stringify(keys), payload).lastInsertRowid);
  }

  function commit(body, actor) {
    assert(object(body) && typeof body.id === 'string' && operationId.test(body.id)
      && Array.isArray(body.changes) && body.changes.length > 0 && body.changes.length <= 256, '库存操作格式无效。');
    assert(body.changes.every((change) => object(change) && validKey(change.key)), '库存操作包含非法集合。');
    const keys = body.changes.map(({ key }) => key);
    assert(new Set(keys).size === keys.length, '库存操作包含重复集合。');
    for (const { patch } of body.changes) validatePatch(patch);
    const payload = JSON.stringify(body.changes);
    return transaction(() => {
      const accepted = previous.get(tenant, body.id);
      if (accepted) {
        if (accepted.actor !== actor.id || accepted.payload !== payload) {
          throw Object.assign(new Error('操作编号已经使用。'), { status: 409 });
        }
        return accepted.sequence;
      }
      for (const { key, patch } of body.changes) {
        const updated = applyInventoryPatch(valueFor(key), patch);
        validateValue(key, updated);
        if (updated == null) remove.run(tenant, key);
        else write.run(tenant, key, JSON.stringify(updated));
      }
      return appendAudit(actor, 'inventory.change', keys, body.id, payload);
    });
  }

  const json = (res, code, value) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  };
  async function handle(req, res) {
    const url = new URL(req.url, 'http://inventory.local');
    if (!url.pathname.startsWith(sharedPrefix + '/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const actor = await authenticate(req);
      if (!actor?.id) throw unauthorized();
      if (actor.tenant !== tenant || !await canAccess(actor, req.method === 'GET' ? 'read' : 'write')) throw forbidden();
      const path = url.pathname.slice(sharedPrefix.length);
      const key = url.searchParams.get('key');
      if (req.method === 'GET' && path === '/session') {
        json(res, 200, { actor: actor.name });
      } else if (req.method === 'GET' && path === '/company') {
        json(res, 200, { name: await companyName() });
      } else if (req.method === 'GET' && path === '/values') {
        const rows = allValues.all(tenant, 'inv:backup:%', 'inv:activity:v1:%');
        json(res, 200, { values: Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value)])) });
      } else if (req.method === 'GET' && path === '/value') {
        assert(validKey(key), '库存集合无效。');
        json(res, 200, { value: valueFor(key) });
      } else if (req.method === 'GET' && path === '/audit') {
        json(res, 200, auditList.all(tenant).map((entry) => ({ ...entry, keys: JSON.parse(entry.keys) })));
      } else if (req.method === 'POST' && path === '/commit') {
        json(res, 200, { sequence: commit(await readJson(req), actor) });
      } else if (path === '/photo') {
        assert(typeof key === 'string' && photoKey.test(key), '库存图片路径无效。');
        if (req.method === 'GET') {
          const photo = photoRead.get(tenant, key);
          if (photo) {
            res.writeHead(200, { 'Content-Type': photo.type });
            res.end(photo.bytes);
          } else json(res, 404, { message: '找不到库存图片。' });
        } else if (req.method === 'PUT') {
          const bytes = await readBody(req, 5 * 1024 * 1024);
          const type = imageType(bytes);
          transaction(() => {
            photoWrite.run(tenant, key, type, bytes);
            appendAudit(actor, 'photo.write', [key]);
          });
          json(res, 200, { path: key });
        } else if (req.method === 'DELETE') {
          transaction(() => {
            if (photoDelete.run(tenant, key).changes) appendAudit(actor, 'photo.delete', [key]);
          });
          json(res, 200, {});
        } else json(res, 405, { message: '请求方法无效。' });
      } else json(res, 404, { message: '找不到库存接口。' });
    } catch (error) {
      const status = error.status ?? (error.code === 'INVENTORY_CONFLICT' ? 409 : 500);
      if (status >= 500) console.error('Shared Inventory request failed:', error.code ?? error.name);
      json(res, status, {
        message: status >= 500 ? '共享库存服务暂不可用。' :
          error.code === 'INVENTORY_CONFLICT' ? '库存已被其他人更新，请刷新后重试。' : error.message,
        code: error.code,
      });
    }
    return true;
  }
  return { handle, close: () => db.close() };
}
