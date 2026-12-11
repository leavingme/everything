import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createSharedInventory } from './shared-inventory.js';
import { createFeishuAuth } from './feishu-auth.js';

const {
  INVENTORY_SHARED_DB: database,
  INVENTORY_FEISHU_TENANT: tenant,
  INVENTORY_ORIGIN: origin,
  INVENTORY_FEISHU_APP_ID: appId,
  INVENTORY_FEISHU_APP_SECRET_FILE: appSecretFile,
} = process.env;
const appSecret = appSecretFile ? readFileSync(appSecretFile, 'utf8').trim() : process.env.INVENTORY_FEISHU_APP_SECRET;
const auth = createFeishuAuth({ database, tenant, appId, appSecret, origin, fallbackCompanyName: '恒泰' });
const inventory = createSharedInventory({ database, tenant, identifyRequest: auth.identifyRequest, companyName: auth.companyName });
const server = createServer(async (req, res) => {
  if (await auth.handle(req, res) || await inventory.handle(req, res)) return;
  res.writeHead(404).end();
});
server.listen(Number(process.env.INVENTORY_SHARED_PORT || 5175), process.env.INVENTORY_SHARED_HOST || '127.0.0.1');
const shutdown = () => server.close(() => { inventory.close(); auth.close(); });
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
