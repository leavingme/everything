import { readFileSync } from 'node:fs';
import { importEmployees } from './feishu-auth.js';

const { INVENTORY_SHARED_DB: database, INVENTORY_FEISHU_TENANT: tenant } = process.env;
const manifest = JSON.parse(readFileSync(0, 'utf8'));
if (!tenant || manifest.tenant !== tenant) throw new Error('Employee manifest tenant must match the inventory tenant.');
importEmployees({ database, tenant, employees: manifest.employees });
process.stdout.write('Imported ' + manifest.employees.length + ' employee bindings.\n');
