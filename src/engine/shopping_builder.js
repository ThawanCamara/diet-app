// Smart Shopping List Builder: Planned Meals gaps + Low/Empty staples + POA Price Est. + RS Seasonality
import { query } from '../db/database.js';

function getStoreCategory(canonicalGroup) {
  if (canonicalGroup === 'hortalicas' || canonicalGroup === 'frutas') return 'Feira / Hortifrúti';
  if (canonicalGroup === 'proteinas') return 'Açougue & Peixaria';
  return 'Supermercado / Atacarejo';
}

export function buildShoppingList() {
  const today = new Date().toISOString().slice(0, 10);
  const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const currentMonth = new Date().getMonth() + 1;

  // 1. Planned meals for next 7 days
  const planned = query(
    `SELECT pm.*, r.base_portions
     FROM planned_meals pm
     JOIN recipes r ON r.id = pm.recipe_id
     WHERE pm.status = 'planned' AND pm.plan_date BETWEEN ? AND ?`,
    [today, nextWeek]
  );

  const members = query(`SELECT id, portion_factor FROM household_members WHERE active = 1`);
  const memberFactorMap = new Map(members.map((m) => [m.id, Number(m.portion_factor) || 1.0]));

  const neededByFood = new Map();

  for (const meal of planned) {
    let dinerIds = [];
    try { dinerIds = JSON.parse(meal.diner_member_ids || '[]'); } catch {}
    const dinerPortions = dinerIds.length > 0
      ? dinerIds.reduce((s, id) => s + (memberFactorMap.get(id) || 1.0), 0)
      : Math.max(2, members.reduce((s, m) => s + (Number(m.portion_factor) || 1.0), 0));
    const targetPortions = dinerPortions + (Number(meal.guest_portions) || 0);
    const ratio = targetPortions / (Number(meal.base_portions) || 2);

    const ings = query(
      `SELECT ri.*, f.name AS food_name, f.canonical_group, f.default_unit, f.tracking_mode
       FROM recipe_ingredients ri
       JOIN foods f ON f.id = ri.food_id
       WHERE ri.recipe_id = ? AND ri.role != 'optional_topping'`,
      [meal.recipe_id]
    );

    for (const ing of ings) {
      if (ing.tracking_mode === 'level') continue;
      const qty = (Number(ing.qty_grams_or_ml) || 0) * ratio;
      const cur = neededByFood.get(ing.food_id) || {
        food_id: ing.food_id,
        name: ing.food_name,
        canonical_group: ing.canonical_group,
        unit: ing.default_unit,
        neededQty: 0,
        reason: 'Plano semanal'
      };
      cur.neededQty += qty;
      neededByFood.set(ing.food_id, cur);
    }
  }

  // 2. Subtract current inventory
  const invRows = query(`
    SELECT i.*, f.name AS food_name, f.canonical_group, f.default_unit
    FROM inventory_items i
    JOIN foods f ON f.id = i.food_id
  `);
  const stockByFood = new Map();
  const lowStaples = [];

  for (const item of invRows) {
    if (item.tracking_mode === 'level') {
      if (item.level_status === 'low' || item.level_status === 'empty') {
        lowStaples.push(item);
      }
    } else {
      stockByFood.set(item.food_id, (stockByFood.get(item.food_id) || 0) + (Number(item.qty_grams_or_ml) || 0));
    }
  }

  // Load price history & seasonality
  const prices = query(`
    SELECT ph.food_id, ph.normalized_price_kg, s.name AS store_name
    FROM price_history ph
    LEFT JOIN stores s ON s.id = ph.store_id
    ORDER BY ph.recorded_at DESC
  `);
  const priceMap = new Map();
  for (const p of prices) {
    if (!priceMap.has(p.food_id)) priceMap.set(p.food_id, p);
  }

  const seasonRows = query(`SELECT food_id, supply_tier FROM seasonality_rs WHERE month = ?`, [currentMonth]);
  const seasonMap = new Map(seasonRows.map((s) => [s.food_id, s.supply_tier]));

  const checkStates = query(`SELECT * FROM shopping_check_state`);
  const checkMap = new Map(checkStates.map((c) => [c.food_id, c]));

  const shoppingItems = [];

  for (const [fid, req] of neededByFood.entries()) {
    const inStock = stockByFood.get(fid) || 0;
    const missing = Math.round(req.neededQty - inStock);
    if (missing <= 5) continue;

    const p = priceMap.get(fid);
    const estCost = p ? Math.round((p.normalized_price_kg / 1000) * missing * 100) / 100 : null;
    const check = checkMap.get(fid);

    shoppingItems.push({
      food_id: fid,
      name: req.name.split(',')[0],
      full_name: req.name,
      category: getStoreCategory(req.canonical_group),
      canonical_group: req.canonical_group,
      qty: missing,
      unit: req.unit,
      reason: 'Plano semanal',
      estCostBrl: estCost,
      bestStore: p?.store_name || null,
      seasonTier: seasonMap.get(fid) || null,
      checked: Boolean(check?.checked),
      paidBrl: check?.paid_brl ?? null
    });
  }

  // Add low/empty staples
  for (const item of lowStaples) {
    if (shoppingItems.some((s) => s.food_id === item.food_id)) continue;
    const p = priceMap.get(item.food_id);
    const check = checkMap.get(item.food_id);
    shoppingItems.push({
      food_id: item.food_id,
      name: item.food_name.split(',')[0],
      full_name: item.food_name,
      category: getStoreCategory(item.canonical_group),
      canonical_group: item.canonical_group,
      qty: 1,
      unit: 'un/emb',
      reason: item.level_status === 'empty' ? 'Acabou' : 'Acabando',
      estCostBrl: p ? Math.round(p.normalized_price_kg * 0.5 * 100) / 100 : null,
      bestStore: p?.store_name || null,
      seasonTier: seasonMap.get(item.food_id) || null,
      checked: Boolean(check?.checked),
      paidBrl: check?.paid_brl ?? null
    });
  }

  // Also include any manually checked items in shopping_check_state that weren't in the auto list
  const totalEstBrl = shoppingItems.reduce((s, it) => s + (it.estCostBrl || 0), 0);
  const totalPaidBrl = shoppingItems.reduce((s, it) => s + (it.paidBrl || 0), 0);

  return {
    items: shoppingItems,
    totalEstBrl: Math.round(totalEstBrl * 100) / 100,
    totalPaidBrl: Math.round(totalPaidBrl * 100) / 100
  };
}
