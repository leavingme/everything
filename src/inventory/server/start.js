import { createServer } from 'node:http';
import { createSharedInventory } from './shared-inventory.js';
import { createPuterIdentity } from './puter-identity.js';

const { INVENTORY_SHARED_DB, INVENTORY_FEISHU_TENANT, PUTER_WHOAMI_URL, PUTER_DATABASE_URL, PUTER_INVENTORY_APP_UID } = process.env;
if (!INVENTORY_SHARED_DB || !INVENTORY_FEISHU_TENANT) {
  throw new Error('Set INVENTORY_SHARED_DB and INVENTORY_FEISHU_TENANT before starting.');
}
const auth = createPuterIdentity({ whoamiUrl: PUTER_WHOAMI_URL, databaseUrl: PUTER_DATABASE_URL, appUid: PUTER_INVENTORY_APP_UID });
const inventory = createSharedInventory({ database: INVENTORY_SHARED_DB, tenant: INVENTORY_FEISHU_TENANT, identify: auth.identify });
const server = createServer(async (req, res) => {
  if (!await inventory.handle(req, res)) res.writeHead(404).end();
});
server.listen(Number(process.env.INVENTORY_SHARED_PORT || 5175), process.env.INVENTORY_SHARED_HOST || '127.0.0.1');
const shutdown = () => server.close(async () => { inventory.close(); await auth.close(); });
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
