import { sharedPrefix, createSharedInventory } from './shared-inventory.js';

const tenant = 'inventory-demo-tenant';
const accounts = new Map([
  ['inventory-demo-alice', { id: 'alice', name: 'Alice', tenant }],
  ['inventory-demo-bob', { id: 'bob', name: 'Bob', tenant }],
  ['inventory-demo-guest', { id: 'guest', name: 'Guest', tenant: 'other-tenant' }],
]);

export function sharedInventoryFixtures() {
  return {
    name: 'inventory-shared-fixtures',
    apply: 'serve',
    configureServer(server) {
      const database = process.env.INVENTORY_FIXTURE_DB || ':memory:';
      const inventory = createSharedInventory({
        database,
        tenant,
        companyName: () => '恒泰（测试）',
        identifyRequest: (req) => {
          const token = /(?:^|;\s*)inventory-demo=(inventory-demo-[a-z]+)(?:;|$)/.exec(req.headers.cookie || '')?.[1];
          return accounts.get(token);
        },
      });
      server.httpServer?.once('close', inventory.close);
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (!url.pathname.startsWith(sharedPrefix + '/') && !url.pathname.startsWith('/api/feishu/')) return next();
        if (req.headers.host?.split(':')[0] !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1') {
          res.writeHead(403).end();
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/feishu/login') {
          const token = 'inventory-demo-' + (url.searchParams.get('as') || 'alice');
          if (!accounts.has(token)) {
            res.writeHead(400).end();
            return;
          }
          res.writeHead(303, {
            'Set-Cookie': 'inventory-demo=' + token + '; Path=/; HttpOnly; SameSite=Lax',
            'Location': '/',
            'X-Inventory-Fixture-Storage': database === ':memory:' ? 'memory' : 'file',
          }).end();
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/feishu/logout') {
          res.writeHead(204, { 'Set-Cookie': 'inventory-demo=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }).end();
          return;
        }
        if (!await inventory.handle(req, res)) res.writeHead(404).end();
      });
    },
  };
}
