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
      const inventory = createSharedInventory({
        database: process.env.INVENTORY_FIXTURE_DB || ':memory:',
        tenant,
        identify: (token) => accounts.get(token),
      });
      server.httpServer?.once('close', inventory.close);
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith(sharedPrefix + '/')) return next();
        if (req.headers.host?.split(':')[0] !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1') {
          res.writeHead(403).end();
          return;
        }
        await inventory.handle(req, res);
      });
    },
  };
}
