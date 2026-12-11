import mysql from 'mysql2/promise';

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isInventoryToken(token, appUid) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const data = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    // Puter v2 uses short claims and encodes the app UUID as standard base64.
    // Reject duplicate aliases so this gate and Puter agree on the audience.
    if (Object.hasOwn(data, 't') || Object.hasOwn(data, 'au')) {
      if (Object.hasOwn(data, 'type') || Object.hasOwn(data, 'app_uid') || data.t !== 'au') return false;
      const uuid = appUid.slice(4);
      return data.au === appUid || (appUid.startsWith('app-') && uuidPattern.test(uuid)
        && data.au === Buffer.from(uuid.replaceAll('-', ''), 'hex').toString('base64'));
    }
    return data.type === 'app-under-user' && data.app_uid === appUid;
  } catch {
    return false;
  }
}

export function createPuterIdentity({ whoamiUrl, databaseUrl, appUid }) {
  if (!whoamiUrl || !databaseUrl || !appUid) throw new Error('Puter identity requires its whoami endpoint, Inventory app UID and read-only database credentials.');
  const url = new URL(whoamiUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/whoami'
    || url.username || url.password || url.search || url.hash) throw new Error('Invalid Puter whoami endpoint.');
  const pool = mysql.createPool(databaseUrl);
  return {
    async identify(token) {
      // Claims only select the audience. Puter verifies the same token's signature and session.
      if (!isInventoryToken(token, appUid)) return null;
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
        redirect: 'error',
      });
      if ([401, 403].includes(response.status)) return null;
      if (!response.ok) throw new Error('Puter session lookup failed.');
      const user = await response.json();
      if (typeof user.uuid !== 'string' || !uuidPattern.test(user.uuid)) return null;
      const [rows] = await pool.execute(`
        SELECT DISTINCT SUBSTRING_INDEX(p.provider_sub, ':', 1) AS tenant, u.username AS name
        FROM user u
        JOIN user_oidc_providers p ON p.user_id = u.id AND p.provider = 'feishu'
        WHERE u.uuid = ? AND COALESCE(u.suspended, 0) = 0
          AND INSTR(p.provider_sub, ':ou_') > 0 LIMIT 2
      `, [user.uuid]);
      if (rows.length !== 1) return { id: user.uuid, tenant: null, name: user.uuid };
      return { id: user.uuid, tenant: rows[0].tenant, name: rows[0].name || user.uuid };
    },
    close: () => pool.end(),
  };
}
