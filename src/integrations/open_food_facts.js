// Open Food Facts API v2 Client with strict Cache-Over-Request policy
import { queryOne, run, uuid } from '../db/database.js';

export async function lookupProductByEan(ean) {
  const cleanEan = String(ean || '').replace(/\D/g, '');
  if (!cleanEan) throw new Error('Código EAN inválido.');

  // 1. Check local SQLite cache first!
  const cached = queryOne(`SELECT * FROM products WHERE ean = ?`, [cleanEan]);
  if (cached) {
    return { source: 'local_cache', product: cached };
  }

  // 2. Fetch from Open Food Facts API v2 (CORS enabled)
  const url = `https://world.openfoodfacts.org/api/v2/product/${cleanEan}.json?fields=product_name,product_name_pt,brands,quantity,product_quantity,nutriments,allergens_tags`;
  const res = await fetch(url, {
    headers: {
      'Accept': 'application/json'
    }
  });
  if (!res.ok) {
    throw new Error(`Open Food Facts retornou HTTP ${res.status}`);
  }
  const data = await res.json();
  if (data.status !== 1 || !data.product) {
    return { source: 'not_found', product: null };
  }

  const p = data.product;
  const name = (p.product_name_pt || p.product_name || `Produto EAN ${cleanEan}`).trim();
  const brand = (p.brands || '').split(',')[0].trim() || null;
  const qtyParsed = parsePackageQty(p.quantity, p.product_quantity);
  const nutrients = p.nutriments || {};
  const allergens = p.allergens_tags || [];
  const now = new Date().toISOString();
  const id = uuid();

  // Save permanently to local SQLite products table
  run(
    `INSERT OR REPLACE INTO products
      (id, ean, food_id, name, brand, package_qty, package_unit, nutrients_json, allergens_json, off_cached_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      cleanEan,
      name,
      brand,
      qtyParsed.qty,
      qtyParsed.unit,
      JSON.stringify({
        kcal: nutrients['energy-kcal_100g'] ?? null,
        protein_g: nutrients.proteins_100g ?? null,
        carbs_g: nutrients.carbohydrates_100g ?? null,
        fat_g: nutrients.fat_100g ?? null,
        sodium_mg: nutrients.sodium_100g ? Math.round(nutrients.sodium_100g * 1000) : null
      }),
      JSON.stringify(allergens),
      now
    ]
  );

  const saved = queryOne(`SELECT * FROM products WHERE id = ?`, [id]);
  return { source: 'open_food_facts', product: saved };
}

function parsePackageQty(qtyStr, numericQty) {
  if (numericQty && Number(numericQty) > 0) {
    const unit = (qtyStr || '').toLowerCase().includes('ml') || (qtyStr || '').toLowerCase().includes('l') ? 'ml' : 'g';
    return { qty: Number(numericQty), unit };
  }
  const s = String(qtyStr || '').toLowerCase();
  const m = s.match(/([\d.,]+)\s*(kg|g|ml|l)\b/);
  if (!m) return { qty: null, unit: 'g' };
  let val = parseFloat(m[1].replace(',', '.'));
  let unit = m[2];
  if (unit === 'kg') { val *= 1000; unit = 'g'; }
  if (unit === 'l') { val *= 1000; unit = 'ml'; }
  return { qty: Math.round(val), unit };
}
