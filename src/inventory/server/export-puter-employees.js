import mysql from 'mysql2/promise';

const {
  PUTER_DATABASE_URL: databaseUrl, PUTER_INVENTORY_APP_UID: appUid, INVENTORY_FEISHU_TENANT: tenant,
} = process.env;
if (!databaseUrl || !appUid || !tenant) {
  throw new Error('Set the read-only Puter database URL, Inventory app UID, and Feishu tenant.');
}

let connection;
try {
  connection = await mysql.createConnection(databaseUrl);
  const [rows] = await connection.execute(`
    SELECT DISTINCT p.provider_sub, u.uuid
    FROM user_oidc_providers p
    JOIN user u ON u.id = p.user_id
    WHERE p.provider = 'feishu' AND BINARY SUBSTRING_INDEX(p.provider_sub, ':', 1) = BINARY ?
      AND COALESCE(u.suspended, 0) = 0
      AND EXISTS (
        SELECT 1 FROM user_to_app_permissions permission
        JOIN apps app ON app.id = permission.app_id
        WHERE permission.user_id = u.id AND app.uid = ? AND permission.permission = 'flag:app-is-authenticated'
      )
  `, [tenant, appUid]);
  const employees = rows.map(({ provider_sub: subject, uuid }) => ({
    openId: subject.slice(tenant.length + 1), actorId: uuid, enabled: true,
  }));
  if (!employees.length) throw new Error('No authorized Feishu employee bindings were found.');
  const openIds = new Set();
  const actorIds = new Set();
  for (const { openId, actorId } of employees) {
    if (!/^ou_[A-Za-z0-9_-]{1,128}$/.test(openId) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(actorId) ||
      openIds.has(openId) || actorIds.has(actorId)) {
      throw new Error('A legacy employee binding is invalid or ambiguous.');
    }
    openIds.add(openId);
    actorIds.add(actorId);
  }
  process.stdout.write(JSON.stringify({ tenant, employees }) + '\n');
} catch {
  throw new Error('Inventory employee export failed. Check read-only database access and resolve ambiguous bindings.');
} finally {
  await connection?.end();
}
