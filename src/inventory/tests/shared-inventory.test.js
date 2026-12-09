import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createSharedInventory } from '../server/shared-inventory.js';
import { diffInventoryValue } from '../src/lib/persistence.js';

const productsKey = 'inv:products:v2';
const activityKey = 'inv:activity:v1';
const stock = (quantity) => [{ id: 'widget', quantity, stock: { warehouse: quantity } }];
const fixtures = new Map([
  ['alice', { id: 'A', name: 'Alice', tenant: 'company' }],
  ['bob', { id: 'B', name: 'Bob', tenant: 'company' }],
  ['guest', { id: 'G', name: 'Guest', tenant: 'external' }],
  ['viewer', { id: 'V', name: 'Viewer', tenant: 'company' }],
]);

describe('company shared inventory', () => {
  let inventory;
  let server;
  let base;

  beforeEach(async () => {
    inventory = createSharedInventory({
      database: ':memory:', tenant: 'company', identify: (token) => fixtures.get(token),
      canAccess: (actor, action) => actor.id !== 'V' || action === 'read',
    });
    server = createServer((req, res) => inventory.handle(req, res));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    base = 'http://127.0.0.1:' + server.address().port + '/api/shared-inventory';
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    inventory.close();
  });

  function request(token, path, options = {}) {
    return fetch(base + path, { ...options, headers: {
      ...(token && { Authorization: 'Bearer ' + token }), ...options.headers,
    } });
  }

  const change = (key, before, after) => ({ key, patch: diffInventoryValue(before, after, [key]) });
  function commit(token, changes, id = randomUUID()) {
    return request(token, '/commit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, actor: 'forged-by-client', tenant: 'external', changes }),
    });
  }
  const read = async (token, key) => (await (await request(token, '/value?key=' + encodeURIComponent(key))).json()).value;

  it('shares values and product images with two separate accounts and records the actual actor', async () => {
    expect((await commit('alice', [change(productsKey, null, stock(10))])).status).toBe(200);
    expect(await read('bob', productsKey)).toEqual(stock(10));
    expect((await commit('bob', [change(productsKey, stock(10), stock(8))])).status).toBe(200);
    expect(await read('alice', productsKey)).toEqual(stock(8));

    const photo = '/photo?key=inventory%2Fimages%2Fwidget.webp';
    const bytes = Uint8Array.from([255, 216, 255, 217]);
    expect((await request('bob', photo, { method: 'PUT', body: bytes })).status).toBe(200);
    const image = await request('alice', photo);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
    expect((await (await request('alice', '/audit')).json()).map(({ actor }) => actor)).toEqual(['Bob', 'Bob', 'Alice']);
  });

  it('denies external and unauthenticated actors and applies the role policy to reads and writes', async () => {
    expect((await request(null, '/session')).status).toBe(401);
    expect((await request('guest', '/value?key=' + productsKey)).status).toBe(403);
    expect((await commit('guest', [change(productsKey, null, stock(10))])).status).toBe(403);
    expect((await request('viewer', '/session')).status).toBe(200);
    expect((await commit('viewer', [change(productsKey, null, stock(10))])).status).toBe(403);
  });

  it('commits concurrent stock movements atomically, rejects overselling, and reuses a successful operation', async () => {
    await commit('alice', [change(productsKey, null, stock(10))]);
    const receipt = (id) => [{ id, kind: 'remove', productId: 'widget' }];
    const op = (id) => [change(activityKey, [], receipt(id)), change(productsKey, stock(10), stock(3))];
    const aliceId = randomUUID();
    const bobId = randomUUID();
    const [alice, bob] = await Promise.all([commit('alice', op('a'), aliceId), commit('bob', op('b'), bobId)]);
    expect([alice.status, bob.status].sort()).toEqual([200, 409]);
    const succeeded = alice.ok ? { token: 'alice', id: aliceId, activity: 'a' } : { token: 'bob', id: bobId, activity: 'b' };
    expect(await read('bob', productsKey)).toEqual(stock(3));
    expect(await read('alice', activityKey)).toEqual(receipt(succeeded.activity));
    expect((await commit(succeeded.token, op(succeeded.activity), succeeded.id)).status).toBe(200);
    expect(await read('alice', productsKey)).toEqual(stock(3));
    expect((await (await request('bob', '/audit')).json())).toHaveLength(2);
  });

  it('prevents invalid writes from leaving a partial update or an audit entry', async () => {
    const provided = [change(activityKey, [], [{ id: 'bad' }]), { key: productsKey, patch: { value: stock(-1) } }];
    expect((await commit('alice', provided)).status).toBe(400);
    expect(await read('bob', activityKey)).toBeNull();
    expect(await (await request('bob', '/audit')).json()).toEqual([]);
  });
});
