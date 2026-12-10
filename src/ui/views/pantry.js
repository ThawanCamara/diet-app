// Aba 2: "Geladeira, Freezer & Despensa" — Hybrid Exact + Level Inventory & Expiration Traffic Light
import { query, run, uuid } from '../../db/database.js';
import { seedDemoPantry } from '../../db/seed_loader.js';
import { openBarcodeModal } from '../components/barcode_modal.js';
import { esc, showToast } from '../components/toast.js';

function getExpiryBadge(expiresAt) {
  if (!expiresAt) return `<span class="badge">Sem validade</span>`;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const target = new Date(expiresAt + 'T00:00:00');
  const days = Math.round((target - now) / 86400000);
  if (days < 0) return `<span class="badge badge-danger">Vencido (${Math.abs(days)}d)</span>`;
  if (days <= 2) return `<span class="badge badge-danger">Vence em ${days}d</span>`;
  if (days <= 5) return `<span class="badge badge-warn">Vence em ${days}d</span>`;
  return `<span class="badge badge-ok">OK (${days}d)</span>`;
}

export function renderPantryView(container) {
  const items = query(`
    SELECT i.*, f.name AS food_name, f.canonical_group, f.default_unit, p.name AS product_name
    FROM inventory_items i
    JOIN foods f ON f.id = i.food_id
    LEFT JOIN products p ON p.id = i.product_id
    ORDER BY CASE WHEN i.expires_at IS NULL THEN 1 ELSE 0 END, i.expires_at ASC, f.name ASC
  `);

  const foods = query(`
    SELECT f.id, f.name, f.default_unit, f.tracking_mode, f.default_shelf_days,
           GROUP_CONCAT(a.alias, ', ') AS aliases
    FROM foods f
    LEFT JOIN food_aliases a ON a.food_id = f.id
    GROUP BY f.id
    ORDER BY f.name ASC
  `);

  const groups = {
    fridge: items.filter((i) => i.location === 'fridge'),
    freezer: items.filter((i) => i.location === 'freezer'),
    pantry: items.filter((i) => i.location === 'pantry')
  };

  container.innerHTML = `
    <div class="card mb-2">
      <div class="section-title" style="margin-bottom: 0.65rem;">
        <span>🧊 Geladeira, Freezer & Despensa</span>
        <div class="chip-row">
          ${items.length === 0 ? `<button class="btn btn-sm" id="btn-demo-pantry">✨ Popular Despensa Exemplo</button>` : ''}
          <button class="btn btn-sm btn-primary" id="btn-scan-ean">📷 Escanear EAN</button>
        </div>
      </div>

      <form id="quick-add-form" class="form-row" style="margin-bottom: 0;">
        <div class="field" style="grid-column: span 2;">
          <label>Alimento (busca por TACO ou sinônimo POA: bergamota, aipim, guisado, cacetinho...)</label>
          <input list="foods-datalist" class="input" id="qa-food-input" placeholder="Digite para buscar..." required />
          <datalist id="foods-datalist">
            ${foods.map((f) => `<option value="${esc(f.name)}" data-id="${esc(f.id)}">${f.aliases ? esc(f.aliases) : ''}</option>`).join('')}
          </datalist>
        </div>
        <div class="field">
          <label>Local</label>
          <select class="select" id="qa-loc">
            <option value="fridge">Geladeira</option>
            <option value="freezer">Freezer</option>
            <option value="pantry">Despensa</option>
          </select>
        </div>
        <div class="field">
          <label>Quantidade</label>
          <input type="number" step="1" min="1" class="input" id="qa-qty" value="500" />
        </div>
        <div class="field">
          <label>Validade</label>
          <input type="date" class="input" id="qa-exp" />
        </div>
        <div class="field" style="display:flex; align-items:flex-end;">
          <button type="submit" class="btn btn-primary" style="width:100%;">+ Adicionar</button>
        </div>
      </form>
    </div>

    ${renderLocationSection('❄️ Geladeira', groups.fridge)}
    ${renderLocationSection('🧊 Freezer', groups.freezer)}
    ${renderLocationSection('🗄️ Despensa & Temperos', groups.pantry)}
  `;

  container.querySelector('#btn-demo-pantry')?.addEventListener('click', () => {
    seedDemoPantry();
    showToast('Despensa de exemplo carregada!');
    renderPantryView(container);
  });

  container.querySelector('#btn-scan-ean')?.addEventListener('click', () => {
    openBarcodeModal({ onAdded: () => renderPantryView(container) });
  });

  // Auto-fill default shelf date when food selected
  const foodInput = container.querySelector('#qa-food-input');
  foodInput?.addEventListener('change', () => {
    const val = foodInput.value.trim().toLowerCase();
    const match = foods.find((f) => f.name.toLowerCase() === val);
    if (match) {
      const exp = new Date(Date.now() + (match.default_shelf_days || 14) * 86400000).toISOString().slice(0, 10);
      container.querySelector('#qa-exp').value = exp;
    }
  });

  container.querySelector('#quick-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = foodInput.value.trim().toLowerCase();
    const match = foods.find(
      (f) => f.name.toLowerCase() === q || (f.aliases && f.aliases.toLowerCase().includes(q))
    ) || foods.find((f) => f.name.toLowerCase().includes(q));

    if (!match) {
      showToast('Alimento não encontrado na tabela TACO.');
      return;
    }

    const loc = container.querySelector('#qa-loc').value;
    const qty = parseFloat(container.querySelector('#qa-qty').value) || 100;
    const exp = container.querySelector('#qa-exp').value || null;
    const ts = new Date().toISOString();

    if (match.tracking_mode === 'level') {
      run(
        `INSERT INTO inventory_items
          (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
         VALUES (?, ?, NULL, ?, 'level', NULL, NULL, NULL, 'full', ?, ?, NULL, ?)`,
        [uuid(), match.id, loc, ts.slice(0, 10), exp, ts]
      );
    } else {
      const grams = match.default_unit === 'un' && match.id === 'taco_489' ? qty * 50 : qty;
      run(
        `INSERT INTO inventory_items
          (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
         VALUES (?, ?, NULL, ?, 'exact', ?, ?, ?, NULL, ?, ?, NULL, ?)`,
        [uuid(), match.id, loc, grams, qty, match.default_unit, ts.slice(0, 10), exp, ts]
      );
    }

    showToast(`${match.name.split(',')[0]} adicionado!`);
    renderPantryView(container);
  });

  // Level toggles
  container.querySelectorAll('[data-set-level]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [itemId, lvl] = btn.dataset.setLevel.split('|');
      run(`UPDATE inventory_items SET level_status = ?, updated_at = ? WHERE id = ?`, [
        lvl,
        new Date().toISOString(),
        itemId
      ]);
      renderPantryView(container);
    });
  });

  // Delete item
  container.querySelectorAll('[data-del-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      run(`DELETE FROM inventory_items WHERE id = ?`, [btn.dataset.delItem]);
      showToast('Item removido do estoque.');
      renderPantryView(container);
    });
  });
}

function renderLocationSection(title, list) {
  if (list.length === 0) {
    return `
      <div class="mb-2">
        <h3 class="section-title">${title} <span class="muted">(0)</span></h3>
        <div class="card muted">Nenhum item neste local.</div>
      </div>
    `;
  }
  return `
    <div class="mb-2">
      <h3 class="section-title">${title} <span class="muted">(${list.length})</span></h3>
      <div class="grid-cards">
        ${list.map((it) => `
          <div class="card" style="padding: 0.8rem;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.5rem;">
              <div>
                <strong>${esc(it.food_name.split(',')[0])}</strong>
                <div class="muted" style="font-size: 0.78rem;">
                  ${it.product_name ? esc(it.product_name) : esc(it.food_name)}
                </div>
              </div>
              <button class="btn btn-sm btn-danger" data-del-item="${esc(it.id)}" title="Remover">🗑️</button>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top: 0.55rem; gap:0.4rem;">
              ${it.tracking_mode === 'level' ? `
                <div class="level-group">
                  ${['full', 'half', 'low', 'empty'].map((lvl) => {
                    const labels = { full: 'Cheio', half: 'Meio', low: 'Acabando', empty: 'Zero' };
                    return `<button class="${it.level_status === lvl ? 'active' : ''}" data-lvl="${lvl}" data-set-level="${esc(it.id)}|${lvl}">${labels[lvl]}</button>`;
                  }).join('')}
                </div>
              ` : `
                <span class="badge badge-primary">${it.display_qty ?? it.qty_grams_or_ml} ${esc(it.display_unit || it.default_unit)}</span>
                ${getExpiryBadge(it.expires_at)}
              `}
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}
