// Aba 4: "Lista de Compras & Modo Mercado" — Auto-consolidated, POA Price Est., RS Seasonality, Mobile Checklist
import { query, run, getDb, transaction, uuid } from '../../db/database.js';
import { buildShoppingList } from '../../engine/shopping_builder.js';
import { recordSyncOp } from '../../sync/oplog_merger.js';
import { openBarcodeModal } from '../components/barcode_modal.js';
import { esc, showToast } from '../components/toast.js';

export function renderShoppingView(container) {
  const { items, totalEstBrl, totalPaidBrl } = buildShoppingList();
  const stores = query(`SELECT id, name FROM stores ORDER BY name ASC`);
  const currentMonthName = new Date().toLocaleDateString('pt-BR', { month: 'long' });

  // Group by store category
  const byCategory = new Map();
  for (const it of items) {
    if (!byCategory.has(it.category)) byCategory.set(it.category, []);
    byCategory.get(it.category).push(it);
  }

  // Seasonal highlights in RS this month
  const currentMonth = new Date().getMonth() + 1;
  const highSeason = query(
    `SELECT f.name FROM seasonality_rs s JOIN foods f ON f.id = s.food_id WHERE s.month = ? AND s.supply_tier = 'high' LIMIT 8`,
    [currentMonth]
  );

  container.innerHTML = `
    <div class="card mb-2">
      <div class="section-title" style="margin-bottom: 0.5rem;">
        <span>🛒 Lista de Compras & Modo Mercado</span>
        <div class="chip-row">
          <button class="btn btn-sm" id="shop-scan-ean">📷 Escanear EAN</button>
          <button class="btn btn-sm btn-primary" id="shop-finish-btn">Concluir & Guardar no Estoque</button>
        </div>
      </div>

      <div class="chip-row">
        <span class="badge badge-primary">Itens: ${items.length}</span>
        <span class="badge">Estimativa POA: R$ ${totalEstBrl.toFixed(2).replace('.', ',')}</span>
        ${totalPaidBrl > 0 ? `<span class="badge badge-ok">Total pago: R$ ${totalPaidBrl.toFixed(2).replace('.', ',')}</span>` : ''}
      </div>

      ${highSeason.length > 0 ? `
        <div class="muted mt-1" style="font-size: 0.82rem;">
          🌱 <strong>Na safra em ${esc(currentMonthName)} (RS):</strong>
          ${highSeason.map((h) => esc(h.name.split(',')[0])).join(' • ')}
        </div>
      ` : ''}
    </div>

    ${items.length === 0 ? `
      <div class="card muted">
        Nenhum item pendente! Agende refeições no Planejamento Semanal ou marque temperos como "Acabando" no Estoque.
      </div>
    ` : ''}

    ${Array.from(byCategory.entries()).map(([cat, list]) => `
      <div class="card mb-2" style="padding: 0;">
        <div style="padding: 0.75rem 1rem; background: var(--surface-2); font-weight: 700; border-radius: var(--radius) var(--radius) 0 0;">
          ${esc(cat)} (${list.length})
        </div>
        <div>
          ${list.map((it) => `
            <div class="market-item ${it.checked ? 'checked' : ''}">
              <div style="display:flex; align-items:center; gap: 0.75rem; flex: 1; min-width: 0;">
                <button class="btn btn-lg ${it.checked ? 'btn-primary' : ''}" data-toggle-check="${esc(it.food_id)}" style="min-width: 48px;">
                  ${it.checked ? '✓' : '○'}
                </button>
                <div style="min-width: 0;">
                  <strong>${esc(it.name)}</strong>
                  <span class="badge">${it.qty} ${esc(it.unit)}</span>
                  ${it.seasonTier === 'high' ? `<span class="badge badge-ok">Safra RS</span>` : ''}
                  ${it.seasonTier === 'low' ? `<span class="badge badge-warn">Entressafra</span>` : ''}
                  <div class="muted" style="font-size: 0.78rem;">
                    ${esc(it.reason)}
                    ${it.estCostBrl != null ? ` • ~R$ ${it.estCostBrl.toFixed(2).replace('.', ',')}` : ''}
                    ${it.bestStore ? ` (${esc(it.bestStore)})` : ''}
                  </div>
                </div>
              </div>
              <div style="display:flex; align-items:center; gap: 0.35rem;">
                <input
                  type="number"
                  step="0.01"
                  class="input"
                  style="width: 86px;"
                  placeholder="R$ pago"
                  value="${it.paidBrl ?? ''}"
                  data-paid-input="${esc(it.food_id)}"
                />
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('')}

    ${items.length > 0 ? `
      <div class="card">
        <div class="field">
          <label>Mercado desta compra (para registrar no histórico de preços)</label>
          <select class="select" id="shop-store-id">
            <option value="">-- Selecione opcionalmente --</option>
            ${stores.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
          </select>
        </div>
      </div>
    ` : ''}
  `;

  container.querySelector('#shop-scan-ean')?.addEventListener('click', () => {
    openBarcodeModal({ onAdded: () => renderShoppingView(container) });
  });

  container.querySelectorAll('[data-toggle-check]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fid = btn.dataset.toggleCheck;
      const item = items.find((x) => x.food_id === fid);
      const next = item && item.checked ? 0 : 1;
      run(
        `INSERT INTO shopping_check_state (food_id, checked, paid_brl, store_id, updated_at)
         VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT(food_id) DO UPDATE SET checked = excluded.checked, updated_at = excluded.updated_at`,
        [fid, next, item?.paidBrl ?? null, new Date().toISOString()]
      );
      renderShoppingView(container);
    });
  });

  container.querySelectorAll('[data-paid-input]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const fid = inp.dataset.paidInput;
      const val = parseFloat(inp.value) || null;
      run(
        `INSERT INTO shopping_check_state (food_id, checked, paid_brl, store_id, updated_at)
         VALUES (?, 1, ?, NULL, ?)
         ON CONFLICT(food_id) DO UPDATE SET paid_brl = excluded.paid_brl, checked = 1, updated_at = excluded.updated_at`,
        [fid, val, new Date().toISOString()]
      );
      renderShoppingView(container);
    });
  });

  container.querySelector('#shop-finish-btn')?.addEventListener('click', () => {
    const checkedItems = items.filter((i) => i.checked);
    if (checkedItems.length === 0) {
      showToast('Marque os itens comprados antes de concluir.');
      return;
    }
    const storeId = container.querySelector('#shop-store-id')?.value || null;
    const ts = new Date().toISOString();
    const today = ts.slice(0, 10);

    transaction(() => {
      const db = getDb();
      for (const it of checkedItems) {
        const isLevel = it.unit === 'un/emb';
        const itemId = uuid();
        if (isLevel) {
          db.run(
            `UPDATE inventory_items SET level_status = 'full', updated_at = ? WHERE food_id = ? AND tracking_mode = 'level'`,
            [ts, it.food_id]
          );
          recordSyncOp('set_level', { food_id: it.food_id, level_status: 'full' });
        } else {
          const exp = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
          db.run(
            `INSERT INTO inventory_items
              (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
             VALUES (?, ?, NULL, 'pantry', 'exact', ?, ?, ?, NULL, ?, ?, ?, ?)`,
            [itemId, it.food_id, it.qty, it.qty, it.unit, today, exp, it.paidBrl, ts]
          );
          recordSyncOp('add_purchase', {
            id: itemId,
            food_id: it.food_id,
            location: 'pantry',
            qty_grams_or_ml: it.qty,
            display_qty: it.qty,
            display_unit: it.unit,
            expires_at: exp,
            unit_cost_brl: it.paidBrl
          });
        }

        if (it.paidBrl && it.paidBrl > 0) {
          const normKg = isLevel || it.qty <= 0 ? it.paidBrl : Math.round((it.paidBrl / (it.qty / 1000)) * 100) / 100;
          db.run(
            `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
             VALUES (?, ?, NULL, ?, ?, ?, 'manual_purchase', ?)`,
            [uuid(), it.food_id, storeId, it.paidBrl, normKg, ts]
          );
          recordSyncOp('record_price', {
            food_id: it.food_id,
            store_id: storeId,
            price_brl: it.paidBrl,
            normalized_price_kg: normKg
          });
        }

        db.run(`DELETE FROM shopping_check_state WHERE food_id = ?`, [it.food_id]);
      }
    });

    showToast(`${checkedItems.length} item(ns) comprados guardados no estoque!`);
    renderShoppingView(container);
  });
}
