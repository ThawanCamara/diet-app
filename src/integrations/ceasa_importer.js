// Local CEASA/RS CSV/TSV Importer (zero external requests, matches against foods & aliases_poa)
import { query, getDb, transaction, uuid } from '../db/database.js';

export function importCeasaCsvText(csvText) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) throw new Error('Arquivo CSV vazio.');

  const foods = query(`SELECT id, name FROM foods`);
  const aliases = query(`SELECT alias, food_id FROM food_aliases`);

  const aliasMap = new Map(aliases.map((a) => [a.alias.toLowerCase(), a.food_id]));
  const ts = new Date().toISOString();

  // Ensure CEASA store exists
  const ceasaStoreId = 'store_ceasa_rs';
  let imported = 0;
  let unmatched = [];

  transaction(() => {
    const db = getDb();
    db.run(
      `INSERT OR IGNORE INTO stores (id, name, store_type) VALUES (?, 'CEASA/RS Atacado POA', 'feira')`,
      [ceasaStoreId]
    );

    for (const line of lines) {
      // Skip header lines
      if (/produto|descri|preco|preço|cotac/i.test(line) && !/\d/.test(line)) continue;

      const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : ',';
      const cols = line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim());
      if (cols.length < 2) continue;

      const rawName = cols[0].toLowerCase();
      // Find first numeric price column
      let priceVal = null;
      for (let i = 1; i < cols.length; i++) {
        const cleaned = cols[i].replace(/R\$/gi, '').replace(/\./g, '').replace(',', '.').trim();
        const n = parseFloat(cleaned);
        if (!isNaN(n) && n > 0) {
          priceVal = n;
          break;
        }
      }
      if (!priceVal) continue;

      const foodId = matchFoodId(rawName, foods, aliasMap);
      if (!foodId) {
        unmatched.push(cols[0]);
        continue;
      }

      db.run(
        `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'ceasa_rs', ?)`,
        [uuid(), foodId, ceasaStoreId, priceVal, priceVal, ts]
      );
      imported++;
    }
  });

  return { imported, unmatched };
}

function matchFoodId(rawName, foods, aliasMap) {
  for (const [alias, fid] of aliasMap.entries()) {
    if (rawName.includes(alias)) return fid;
  }
  const firstWord = rawName.split(/[\s,]+/)[0];
  if (firstWord.length >= 3) {
    const found = foods.find((f) => f.name.toLowerCase().startsWith(firstWord));
    if (found) return found.id;
  }
  return null;
}
