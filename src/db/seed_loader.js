// Populates schema, TACO 4th Ed. (602 foods), POA aliases, RS seasonality, and starter recipes
import { getDb, queryOne, execRaw, transaction, uuid } from './database.js';

const CURRENT_SEED_VERSION = '1.0.0';

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Falha ao carregar ${path}: HTTP ${res.status}`);
  return res.json();
}

async function fetchText(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Falha ao carregar ${path}: HTTP ${res.status}`);
  return res.text();
}

export async function ensureSchemaAndSeeds() {
  const schemaSql = await fetchText('./data/schema.sql');
  execRaw(schemaSql);

  const meta = queryOne(`SELECT value FROM app_meta WHERE key = 'seed_version'`);
  if (meta && meta.value === CURRENT_SEED_VERSION) {
    return { seeded: false };
  }

  const [tacoData, aliasesData, seasonData, recipesData] = await Promise.all([
    fetchJson('./data/taco_seed.json'),
    fetchJson('./data/aliases_poa.json'),
    fetchJson('./data/sazonalidade_rs.json'),
    fetchJson('./data/starter_recipes.json')
  ]);

  transaction(() => {
    const db = getDb();

    // 1. Foods + Nutrients
    const stmtFood = db.prepare(`
      INSERT OR IGNORE INTO foods
        (id, name, canonical_group, default_unit, tracking_mode, state, yield_factor, cooked_equiv_id, default_shelf_days, allergen_tags, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `);
    const stmtNut = db.prepare(`
      INSERT OR IGNORE INTO food_nutrients
        (food_id, kcal, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, calcium_mg, iron_mg, potassium_mg, vitamin_c_mg, extra_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const f of tacoData.foods) {
        const src = f.id.startsWith('custom_') ? 'user' : 'taco';
        stmtFood.run([
          f.id,
          f.name,
          f.canonical_group,
          f.default_unit,
          f.tracking_mode,
          f.state,
          f.yield_factor ?? 1.0,
          f.default_shelf_days ?? 30,
          JSON.stringify(f.allergen_tags || []),
          src
        ]);
        const n = f.nutrients || {};
        stmtNut.run([
          f.id,
          n.kcal ?? null,
          n.protein_g ?? null,
          n.carbs_g ?? null,
          n.fat_g ?? null,
          n.fiber_g ?? null,
          n.sodium_mg ?? null,
          n.calcium_mg ?? null,
          n.iron_mg ?? null,
          n.potassium_mg ?? null,
          n.vitamin_c_mg ?? null,
          JSON.stringify(n.extra || {})
        ]);
      }
    } finally {
      stmtFood.free();
      stmtNut.free();
    }

    // 2. POA Aliases
    const stmtAlias = db.prepare(`INSERT OR REPLACE INTO food_aliases (alias, food_id) VALUES (?, ?)`);
    try {
      for (const a of aliasesData.aliases || []) {
        stmtAlias.run([a.alias.toLowerCase(), a.food_id]);
      }
    } finally {
      stmtAlias.free();
    }

    // 3. Unit Conversions
    const stmtConv = db.prepare(`INSERT OR IGNORE INTO unit_conversions (id, food_id, unit_name, grams_equiv) VALUES (?, ?, ?, ?)`);
    try {
      for (const c of aliasesData.unit_conversions || []) {
        stmtConv.run([c.id, c.food_id, c.unit_name, c.grams_equiv]);
      }
    } finally {
      stmtConv.free();
    }

    // 4. Default POA Stores
    const stmtStore = db.prepare(`INSERT OR IGNORE INTO stores (id, name, store_type) VALUES (?, ?, ?)`);
    try {
      for (const s of aliasesData.default_stores || []) {
        stmtStore.run([s.id, s.name, s.store_type]);
      }
    } finally {
      stmtStore.free();
    }

    // 5. RS Seasonality
    const stmtSeason = db.prepare(`INSERT OR REPLACE INTO seasonality_rs (food_id, month, supply_tier) VALUES (?, ?, ?)`);
    try {
      for (const item of seasonData.items || []) {
        for (const m of item.high || []) stmtSeason.run([item.food_id, m, 'high']);
        for (const m of item.medium || []) stmtSeason.run([item.food_id, m, 'medium']);
        for (const m of item.low || []) stmtSeason.run([item.food_id, m, 'low']);
      }
    } finally {
      stmtSeason.free();
    }

    // 6. Starter Recipes
    const stmtRec = db.prepare(`
      INSERT OR IGNORE INTO recipes
        (id, title, meal_types, base_portions, prep_time_min, effort_level, instructions_md, split_adaptation_md, is_batch_friendly, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const stmtIng = db.prepare(`
      INSERT OR IGNORE INTO recipe_ingredients
        (id, recipe_id, food_id, qty_grams_or_ml, display_qty, display_unit, role, substitute_group_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    try {
      for (const r of recipesData.recipes || []) {
        stmtRec.run([
          r.id,
          r.title,
          JSON.stringify(r.meal_types || ['lunch', 'dinner']),
          r.base_portions ?? 2,
          r.prep_time_min ?? 25,
          r.effort_level ?? 2,
          r.instructions_md || '',
          r.split_adaptation_md || null,
          r.is_batch_friendly ?? 1,
          JSON.stringify(r.tags || [])
        ]);
        for (let i = 0; i < (r.ingredients || []).length; i++) {
          const ing = r.ingredients[i];
          stmtIng.run([
            `${r.id}_ing_${i + 1}`,
            r.id,
            ing.food_id,
            ing.qty_grams_or_ml,
            ing.display_qty,
            ing.display_unit,
            ing.role || 'essential',
            JSON.stringify(ing.subs || [])
          ]);
        }
      }
    } finally {
      stmtRec.free();
      stmtIng.free();
    }

    // 7. Default Household Members (only if table is empty)
    const memberCount = queryOne(`SELECT COUNT(*) AS cnt FROM household_members`);
    if (!memberCount || memberCount.cnt === 0) {
      db.run(
        `INSERT INTO household_members (id, name, portion_factor, dietary_tags, nutrition_focus, active) VALUES (?, ?, ?, ?, ?, 1)`,
        [uuid(), 'Morador 1', 1.0, '[]', '["mais_proteina"]']
      );
      db.run(
        `INSERT INTO household_members (id, name, portion_factor, dietary_tags, nutrition_focus, active) VALUES (?, ?, ?, ?, ?, 1)`,
        [uuid(), 'Morador 2', 1.0, '[]', '[]']
      );
    }

    db.run(`INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seed_version', ?)`, [CURRENT_SEED_VERSION]);
  }, true);

  return { seeded: true };
}

export function seedDemoPantry() {
  const now = new Date();
  const iso = (daysOffset) => {
    const d = new Date(now.getTime() + daysOffset * 86400000);
    return d.toISOString().slice(0, 10);
  };
  const ts = now.toISOString();

  const demoItems = [
    { food_id: 'taco_407', loc: 'fridge', mode: 'exact', qty: 500, unit: 'g', exp: iso(1), cost: 11.5 }, // Frango vencendo amanhã!
    { food_id: 'taco_157', loc: 'fridge', mode: 'exact', qty: 360, unit: 'g', exp: iso(2), cost: 3.5 },  // Tomate vencendo em 2 dias
    { food_id: 'taco_110', loc: 'fridge', mode: 'exact', qty: 240, unit: 'g', exp: iso(4), cost: 2.0 },  // Cenoura
    { food_id: 'taco_101', loc: 'fridge', mode: 'exact', qty: 300, unit: 'g', exp: iso(2), cost: 6.0 },  // Brócolis
    { food_id: 'taco_489', loc: 'fridge', mode: 'exact', qty: 6, unit: 'un', exp: iso(12), cost: 6.5 },   // 6 Ovos
    { food_id: 'taco_458', loc: 'fridge', mode: 'exact', qty: 1000, unit: 'ml', exp: iso(6), cost: 5.2 }, // Leite 1L
    { food_id: 'taco_461', loc: 'fridge', mode: 'exact', qty: 200, unit: 'g', exp: iso(5), cost: 9.0 },   // Queijo
    { food_id: 'taco_107', loc: 'pantry', mode: 'exact', qty: 400, unit: 'g', exp: iso(14), cost: 2.8 },  // Cebola
    { food_id: 'taco_092', loc: 'pantry', mode: 'exact', qty: 600, unit: 'g', exp: iso(10), cost: 3.6 },  // Batata inglesa
    { food_id: 'taco_004', loc: 'pantry', mode: 'exact', qty: 1000, unit: 'g', exp: iso(150), cost: 5.9 }, // Arroz branco
    { food_id: 'taco_568', loc: 'pantry', mode: 'exact', qty: 500, unit: 'g', exp: iso(150), cost: 4.5 },  // Feijão preto
    { food_id: 'taco_040', loc: 'pantry', mode: 'exact', qty: 500, unit: 'g', exp: iso(150), cost: 4.2 },  // Macarrão
    { food_id: 'taco_179', loc: 'pantry', mode: 'exact', qty: 425, unit: 'g', exp: iso(3), cost: 4.0 },   // Banana
    { food_id: 'taco_007', loc: 'pantry', mode: 'exact', qty: 250, unit: 'g', exp: iso(90), cost: 5.5 },   // Aveia
    { food_id: 'taco_327', loc: 'freezer', mode: 'exact', qty: 500, unit: 'g', exp: iso(45), cost: 16.0 }, // Guisado congelado
    { food_id: 'taco_082', loc: 'pantry', mode: 'level', level: 'full' },   // Alho
    { food_id: 'taco_260', loc: 'pantry', mode: 'level', level: 'half' },   // Azeite
    { food_id: 'taco_272', loc: 'pantry', mode: 'level', level: 'full' },   // Óleo soja
    { food_id: 'taco_517', loc: 'pantry', mode: 'level', level: 'full' },   // Sal
    { food_id: 'custom_oregano', loc: 'pantry', mode: 'level', level: 'low' } // Orégano acabando -> aparece na lista!
  ];

  transaction(() => {
    const db = getDb();
    for (const item of demoItems) {
      const qtyGrams = item.unit === 'un' && item.food_id === 'taco_489' ? item.qty * 50 : (item.qty || null);
      db.run(
        `INSERT INTO inventory_items
          (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuid(),
          item.food_id,
          item.loc,
          item.mode,
          qtyGrams,
          item.qty || null,
          item.unit || null,
          item.level || null,
          iso(0),
          item.exp || null,
          item.cost || null,
          ts
        ]
      );
    }

    // Add 1 sample prepared batch (Feijão preto pronto)
    db.run(
      `INSERT INTO prepared_batches (id, recipe_id, title, location, portions_remaining, prepared_at, expires_at, notes)
       VALUES (?, 'rec_02', 'Feijão preto temperado (Pote)', 'fridge', 4, ?, ?, 'Feito ontem — pronto para aquecer')`,
      [uuid(), ts, iso(2)]
    );

    // Add sample POA prices
    const prices = [
      ['taco_407', 'store_zaffari', 22.90, 22.90],
      ['taco_327', 'store_acougue', 32.00, 32.00],
      ['taco_157', 'store_feira_bomfim', 7.90, 7.90],
      ['taco_101', 'store_feira_bomfim', 6.00, 15.00],
      ['taco_489', 'store_stok', 13.00, 21.60],
      ['taco_458', 'store_zaffari', 5.20, 5.20],
      ['taco_004', 'store_stok', 5.90, 5.90],
      ['taco_568', 'store_stok', 8.90, 8.90]
    ];
    for (const [fid, sid, p, norm] of prices) {
      db.run(
        `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'manual_purchase', ?)`,
        [uuid(), fid, sid, p, norm, ts]
      );
    }
  });
}
