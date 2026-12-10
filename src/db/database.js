// SQLite WASM (sql.js) wrapper with transaction helpers, UUIDs, and JSON snapshot export/import

let SQL = null;
let db = null;
const changeListeners = new Set();

export function uuid() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getDeviceId() {
  let id = localStorage.getItem('despensa_device_id');
  if (!id) {
    id = 'dev_' + uuid().slice(0, 8);
    localStorage.setItem('despensa_device_id', id);
  }
  return id;
}

export function onDbChange(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

export function notifyDbChange(reason = 'mutation') {
  for (const fn of changeListeners) {
    try { fn(reason); } catch (err) { console.error('DB listener error:', err); }
  }
}

export async function initSqlEngine() {
  if (SQL) return SQL;
  if (typeof window.initSqlJs !== 'function') {
    throw new Error('sql-wasm.js não foi carregado.');
  }
  SQL = await window.initSqlJs({
    locateFile: (file) => `./assets/vendor/${file}`
  });
  return SQL;
}

export async function createEmptyDatabase() {
  const engine = await initSqlEngine();
  db = new engine.Database();
  db.run('PRAGMA foreign_keys = ON;');
  return db;
}

export async function loadDatabaseFromBytes(uint8Array) {
  const engine = await initSqlEngine();
  if (db) {
    try { db.close(); } catch (_) {}
  }
  db = new engine.Database(uint8Array);
  db.run('PRAGMA foreign_keys = ON;');
  return db;
}

export function getDb() {
  if (!db) throw new Error('Banco de dados ainda não inicializado.');
  return db;
}

export function exportDatabaseBytes() {
  return getDb().export();
}

export function query(sql, params = []) {
  const stmt = getDb().prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

export function queryOne(sql, params = []) {
  const rows = query(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function run(sql, params = [], silent = false) {
  getDb().run(sql, params);
  if (!silent) notifyDbChange('run');
}

export function execRaw(sql) {
  getDb().exec(sql);
}

export function transaction(fn, silent = false) {
  const database = getDb();
  database.run('BEGIN TRANSACTION;');
  try {
    const res = fn(database);
    database.run('COMMIT;');
    if (!silent) notifyDbChange('transaction');
    return res;
  } catch (err) {
    try { database.run('ROLLBACK;'); } catch (_) {}
    throw err;
  }
}

const USER_TABLES = [
  'household_members',
  'member_food_rules',
  'products',
  'inventory_items',
  'prepared_batches',
  'inventory_movements',
  'recipes',
  'recipe_ingredients',
  'stores',
  'price_history',
  'planned_meals',
  'shopping_check_state',
  'sync_oplog',
  'app_meta'
];

export function exportJsonSnapshot() {
  const snapshot = {
    app: 'DespensaLocal',
    exported_at: new Date().toISOString(),
    tables: {}
  };
  for (const tbl of USER_TABLES) {
    try {
      snapshot.tables[tbl] = query(`SELECT * FROM ${tbl}`);
    } catch (_) {
      snapshot.tables[tbl] = [];
    }
  }
  return snapshot;
}

export function importJsonSnapshot(snapshot) {
  if (!snapshot || !snapshot.tables) {
    throw new Error('Arquivo JSON inválido: campo "tables" ausente.');
  }
  transaction(() => {
    for (const tbl of [...USER_TABLES].reverse()) {
      getDb().run(`DELETE FROM ${tbl};`);
    }
    for (const tbl of USER_TABLES) {
      const rows = snapshot.tables[tbl] || [];
      if (!rows.length) continue;
      const cols = Object.keys(rows[0]);
      const placeholders = cols.map(() => '?').join(',');
      const stmt = getDb().prepare(
        `INSERT OR REPLACE INTO ${tbl} (${cols.join(',')}) VALUES (${placeholders})`
      );
      try {
        for (const row of rows) {
          stmt.run(cols.map((c) => row[c] === undefined ? null : row[c]));
        }
      } finally {
        stmt.free();
      }
    }
  });
}
