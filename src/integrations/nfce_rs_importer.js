// Local NFC-e RS (Nota Fiscal Gaúcha) XML / Text Parser
import { query, getDb, transaction, uuid } from '../db/database.js';

export function parseNfceRsInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('Cole o XML ou texto da NFC-e RS.');

  if (text.startsWith('<')) {
    return parseNfceXml(text);
  }
  return parseNfcePlainText(text);
}

function parseNfceXml(xmlStr) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, 'application/xml');
  const errNode = doc.querySelector('parsererror');
  if (errNode) throw new Error('XML da NFC-e inválido.');

  const storeName = doc.querySelector('emit > xNome')?.textContent?.trim() || 'Mercado RS (NFC-e)';
  const dets = Array.from(doc.querySelectorAll('det'));
  const items = [];

  for (const det of dets) {
    const prod = det.querySelector('prod');
    if (!prod) continue;
    const name = prod.querySelector('xProd')?.textContent?.trim() || '';
    const ean = prod.querySelector('cEAN')?.textContent?.trim() || null;
    const qty = parseFloat(prod.querySelector('qCom')?.textContent || '1') || 1;
    const unit = (prod.querySelector('uCom')?.textContent || 'UN').trim().toUpperCase();
    const total = parseFloat(prod.querySelector('vProd')?.textContent || '0') || 0;
    if (name && total > 0) {
      items.push({
        name,
        ean: ean && ean !== 'SEM GTIN' ? ean : null,
        qty,
        unit,
        totalBrl: total
      });
    }
  }

  return { storeName, items };
}

function parseNfcePlainText(text) {
  // Matches lines like: "ARROZ CAMIL 1KG   1 UN   R$ 6,49" or "TOMATE KG 0,850 6,79"
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let storeName = 'Mercado POA (NFC-e)';
  const items = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (i === 0 && !/\d+[,.]\d{2}/.test(l) && l.length > 3) {
      storeName = l;
      continue;
    }
    const priceMatch = l.match(/(\d+[.,]\d{2})\s*$/);
    if (priceMatch) {
      const totalBrl = parseFloat(priceMatch[1].replace(',', '.'));
      const namePart = l.slice(0, priceMatch.index).replace(/R\$/gi, '').trim();
      if (namePart.length >= 2 && totalBrl > 0) {
        items.push({ name: namePart, ean: null, qty: 1, unit: 'UN', totalBrl });
      }
    }
  }
  return { storeName, items };
}

export function commitNfceRsImport({ storeName, items }, addToInventory = true) {
  const foods = query(`SELECT id, name, default_shelf_days FROM foods`);
  const aliases = query(`SELECT alias, food_id FROM food_aliases`);
  const aliasMap = new Map(aliases.map((a) => [a.alias.toLowerCase(), a.food_id]));
  const ts = new Date().toISOString();
  const today = ts.slice(0, 10);

  let matchedPrices = 0;
  let addedStock = 0;
  const unmatched = [];

  transaction(() => {
    const db = getDb();
    const storeId = 'store_nfce_' + storeName.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 20);
    db.run(
      `INSERT OR IGNORE INTO stores (id, name, store_type) VALUES (?, ?, 'supermarket')`,
      [storeId, storeName]
    );

    for (const it of items) {
      const nl = it.name.toLowerCase();
      let food = null;

      for (const [alias, fid] of aliasMap.entries()) {
        if (nl.includes(alias)) {
          food = foods.find((f) => f.id === fid);
          break;
        }
      }
      if (!food) {
        const w = nl.split(/[\s,]+/)[0];
        if (w.length >= 3) {
          food = foods.find((f) => f.name.toLowerCase().startsWith(w));
        }
      }

      if (!food) {
        unmatched.push(it.name);
        continue;
      }

      const normKg = it.unit === 'KG' && it.qty > 0 ? it.totalBrl / it.qty : it.totalBrl;
      db.run(
        `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'nfce_rs', ?)`,
        [uuid(), food.id, storeId, it.totalBrl, Math.round(normKg * 100) / 100, ts]
      );
      matchedPrices++;

      if (addToInventory) {
        const grams = it.unit === 'KG' ? Math.round(it.qty * 1000) : 500;
        const shelf = food.default_shelf_days || 14;
        const exp = new Date(Date.now() + shelf * 86400000).toISOString().slice(0, 10);
        db.run(
          `INSERT INTO inventory_items
            (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
           VALUES (?, ?, NULL, 'pantry', 'exact', ?, ?, ?, NULL, ?, ?, ?, ?)`,
          [uuid(), food.id, grams, grams, 'g', today, exp, it.totalBrl, ts]
        );
        addedStock++;
      }
    }
  });

  return { matchedPrices, addedStock, unmatched };
}
