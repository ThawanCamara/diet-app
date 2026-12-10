// Portion scaling & stock deduction ("Cozinhei!") + leftover batch creation
import { query, queryOne, getDb, transaction, uuid } from '../db/database.js';

export function computeTotalPortions(activeMembers, guestPortions = 0) {
  const memberSum = (activeMembers || []).reduce((acc, m) => acc + (Number(m.portion_factor) || 1.0), 0);
  return Math.max(0.5, memberSum + (Number(guestPortions) || 0));
}

export function scaleRecipeIngredients(recipe, ingredients, targetPortions) {
  const base = Number(recipe.base_portions) || 2;
  const ratio = targetPortions / base;
  return ingredients.map((ing) => ({
    ...ing,
    scaled_grams_or_ml: Math.round((Number(ing.qty_grams_or_ml) || 0) * ratio * 10) / 10,
    scaled_display_qty: Math.round((Number(ing.display_qty) || 0) * ratio * 100) / 100
  }));
}

export function cookRecipeAndDeductStock({
  recipe,
  scaledIngredients,
  portionsCooked,
  leftoverPortions = 0,
  leftoverLocation = 'fridge',
  dinerMemberIds = [],
  planDate = new Date().toISOString().slice(0, 10),
  slot = 'dinner'
}) {
  const now = new Date();
  const ts = now.toISOString();
  const shelfDays = leftoverLocation === 'freezer' ? 60 : 3;
  const expiresAt = new Date(now.getTime() + shelfDays * 86400000).toISOString().slice(0, 10);

  return transaction(() => {
    const db = getDb();
    let deductedCount = 0;

    for (const ing of scaledIngredients) {
      const needed = Number(ing.scaled_grams_or_ml) || 0;
      if (needed <= 0) continue;

      // Find matching inventory items (prefer earliest expiration, including direct substitutes)
      const subs = parseJsonArray(ing.substitute_group_json);
      const candidateFoodIds = [ing.food_id, ...subs];
      const placeholders = candidateFoodIds.map(() => '?').join(',');

      const items = query(
        `SELECT * FROM inventory_items
         WHERE food_id IN (${placeholders})
         ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC`,
        candidateFoodIds
      );

      let remainingToDeduct = needed;
      for (const item of items) {
        if (item.tracking_mode === 'level') {
          // Level items are not mathematically deducted; user toggles when running low
          continue;
        }
        if (remainingToDeduct <= 0) break;

        const avail = Number(item.qty_grams_or_ml) || 0;
        if (avail <= 0) continue;

        const take = Math.min(avail, remainingToDeduct);
        const newQty = Math.max(0, Math.round((avail - take) * 10) / 10);
        const ratioLeft = avail > 0 ? newQty / avail : 0;
        const newDisplayQty = item.display_qty != null
          ? Math.max(0, Math.round(item.display_qty * ratioLeft * 100) / 100)
          : newQty;

        if (newQty <= 0.5) {
          db.run(`DELETE FROM inventory_items WHERE id = ?`, [item.id]);
        } else {
          db.run(
            `UPDATE inventory_items SET qty_grams_or_ml = ?, display_qty = ?, updated_at = ? WHERE id = ?`,
            [newQty, newDisplayQty, ts, item.id]
          );
        }

        db.run(
          `INSERT INTO inventory_movements (id, item_id, food_id, delta_qty, reason, created_at)
           VALUES (?, ?, ?, ?, 'cooked', ?)`,
          [uuid(), item.id, item.food_id, -take, ts]
        );
        remainingToDeduct -= take;
        deductedCount++;
      }
    }

    // Record cooked meal in planned_meals for repetition penalty tracking
    db.run(
      `INSERT INTO planned_meals (id, plan_date, slot, recipe_id, prepared_batch_id, diner_member_ids, guest_portions, status)
       VALUES (?, ?, ?, ?, NULL, ?, 0, 'cooked')`,
      [uuid(), planDate, slot, recipe.id, JSON.stringify(dinerMemberIds)]
    );

    // Save leftovers as prepared_batch if requested
    let batchId = null;
    if (leftoverPortions > 0) {
      batchId = uuid();
      db.run(
        `INSERT INTO prepared_batches (id, recipe_id, title, location, portions_remaining, prepared_at, expires_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          recipe.id,
          `${recipe.title} (Sobras)`,
          leftoverLocation,
          Number(leftoverPortions),
          ts,
          expiresAt,
          `Preparado em ${planDate} (${portionsCooked} porções totais)`
        ]
      );
    }

    return { deductedCount, batchId };
  });
}

export function consumePreparedBatch(batchId, portionsToConsume = 1) {
  const batch = queryOne(`SELECT * FROM prepared_batches WHERE id = ?`, [batchId]);
  if (!batch) throw new Error('Sobra não encontrada.');
  const remaining = Number(batch.portions_remaining) - Number(portionsToConsume);
  const ts = new Date().toISOString();
  const today = ts.slice(0, 10);

  return transaction(() => {
    const db = getDb();
    if (remaining <= 0.01) {
      db.run(`DELETE FROM prepared_batches WHERE id = ?`, [batchId]);
    } else {
      db.run(`UPDATE prepared_batches SET portions_remaining = ? WHERE id = ?`, [
        Math.round(remaining * 10) / 10,
        batchId
      ]);
    }
    db.run(
      `INSERT INTO planned_meals (id, plan_date, slot, recipe_id, prepared_batch_id, diner_member_ids, guest_portions, status)
       VALUES (?, ?, 'lunch', ?, ?, '[]', 0, 'cooked')`,
      [uuid(), today, batch.recipe_id || null, remaining > 0.01 ? batchId : null]
    );
    return { remaining: Math.max(0, remaining) };
  });
}

function parseJsonArray(str) {
  if (!str) return [];
  try {
    const arr = JSON.parse(str);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
