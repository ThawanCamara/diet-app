// Mobile -> PC Operation Log (sync_oplog) recording and idempotent merging
import { query, getDb, getDeviceId, transaction, uuid } from '../db/database.js';

export function recordSyncOp(opType, payload) {
  const db = getDb();
  const opId = uuid();
  const ts = new Date().toISOString();
  db.run(
    `INSERT INTO sync_oplog (op_id, device_id, op_type, payload_json, created_at, applied)
     VALUES (?, ?, ?, ?, ?, 0)`,
    [opId, getDeviceId(), opType, JSON.stringify(payload), ts]
  );
  return opId;
}

export function getPendingSyncOps() {
  return query(`SELECT * FROM sync_oplog WHERE applied = 0 ORDER BY created_at ASC`);
}

export function markOpsApplied(opIds) {
  if (!opIds || !opIds.length) return;
  const db = getDb();
  const placeholders = opIds.map(() => '?').join(',');
  db.run(`UPDATE sync_oplog SET applied = 1 WHERE op_id IN (${placeholders})`, opIds);
}

export function applyIncomingSyncOps(ops) {
  if (!Array.isArray(ops) || ops.length === 0) return { applied: 0, skipped: 0 };

  let applied = 0;
  let skipped = 0;

  transaction(() => {
    const db = getDb();

    for (const op of ops) {
      const existing = query(`SELECT op_id FROM sync_oplog WHERE op_id = ? AND applied = 1`, [op.op_id]);
      if (existing.length > 0) {
        skipped++;
        continue;
      }

      const payload = typeof op.payload_json === 'string' ? JSON.parse(op.payload_json) : op.payload;

      if (op.op_type === 'add_purchase') {
        db.run(
          `INSERT INTO inventory_items
            (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
           VALUES (?, ?, ?, ?, 'exact', ?, ?, ?, NULL, ?, ?, ?, ?)`,
          [
            payload.id || uuid(),
            payload.food_id,
            payload.product_id || null,
            payload.location || 'pantry',
            payload.qty_grams_or_ml,
            payload.display_qty || payload.qty_grams_or_ml,
            payload.display_unit || 'g',
            payload.purchased_at || op.created_at.slice(0, 10),
            payload.expires_at || null,
            payload.unit_cost_brl || null,
            op.created_at
          ]
        );
      } else if (op.op_type === 'record_price') {
        db.run(
          `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, 'manual_purchase', ?)`,
          [
            uuid(),
            payload.food_id,
            payload.product_id || null,
            payload.store_id || null,
            payload.price_brl,
            payload.normalized_price_kg || payload.price_brl,
            op.created_at
          ]
        );
      } else if (op.op_type === 'cache_product') {
        db.run(
          `INSERT OR REPLACE INTO products (id, ean, food_id, name, brand, package_qty, package_unit, nutrients_json, allergens_json, off_cached_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            payload.id || uuid(),
            payload.ean,
            payload.food_id || null,
            payload.name,
            payload.brand || null,
            payload.package_qty || null,
            payload.package_unit || 'g',
            payload.nutrients_json || '{}',
            payload.allergens_json || '[]',
            payload.off_cached_at || op.created_at
          ]
        );
      } else if (op.op_type === 'set_level') {
        db.run(
          `UPDATE inventory_items SET level_status = ?, updated_at = ? WHERE food_id = ? AND tracking_mode = 'level'`,
          [payload.level_status, op.created_at, payload.food_id]
        );
      }

      db.run(
        `INSERT OR REPLACE INTO sync_oplog (op_id, device_id, op_type, payload_json, created_at, applied)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [op.op_id, op.device_id || 'remote', op.op_type, JSON.stringify(payload), op.created_at]
      );
      applied++;
    }
  });

  return { applied, skipped };
}
