// EAN Barcode Scanner + Open Food Facts Cache-First Modal
import { query, getDb, transaction, uuid } from '../../db/database.js';
import { lookupProductByEan } from '../../integrations/open_food_facts.js';
import { startCameraScanner, supportsBarcodeDetector } from '../../integrations/barcode_scanner.js';
import { recordSyncOp } from '../../sync/oplog_merger.js';
import { esc, showToast, closeModal } from './toast.js';

export function openBarcodeModal({ onAdded }) {
  const root = document.getElementById('modal-root');
  if (!root) return;

  let scannerHandle = null;
  let currentProduct = null;

  const foods = query(`SELECT id, name FROM foods ORDER BY name ASC`);
  const stores = query(`SELECT id, name FROM stores ORDER BY name ASC`);

  root.innerHTML = `
    <div class="modal-backdrop" id="ean-modal-bg">
      <div class="modal-box">
        <div class="card-header">
          <h2 class="card-title">📷 Leitor de Código de Barras (EAN)</h2>
          <button class="btn btn-sm" id="ean-close">✕</button>
        </div>

        <div id="ean-cam-wrap" style="margin-bottom: 0.75rem;">
          ${supportsBarcodeDetector() ? `
            <button class="btn btn-primary btn-sm mb-1" id="ean-start-cam">Abrir Câmera</button>
            <video id="ean-video" style="width: 100%; max-height: 220px; border-radius: 8px; display: none; background: #000;" muted playsinline></video>
          ` : `<div class="muted mb-1">Scanner nativo indisponível neste navegador — digite o EAN abaixo.</div>`}
        </div>

        <div class="form-row">
          <div class="field">
            <label>Código de Barras (EAN-13 / EAN-8)</label>
            <input type="text" class="input" id="ean-input" placeholder="Ex: 7891000100103" />
          </div>
          <div class="field" style="display: flex; align-items: flex-end;">
            <button class="btn btn-primary" id="ean-lookup" style="width: 100%;">Buscar (Cache → OFF)</button>
          </div>
        </div>

        <div id="ean-result" style="display: none;" class="card mt-1">
          <div id="ean-prod-info" class="mb-1"></div>
          <div class="form-row">
            <div class="field">
              <label>Vincular ao Alimento Genérico (TACO)</label>
              <select class="select" id="ean-food-id">
                <option value="">-- Selecione --</option>
                ${foods.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Local</label>
              <select class="select" id="ean-loc">
                <option value="pantry">Despensa</option>
                <option value="fridge">Geladeira</option>
                <option value="freezer">Freezer</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label>Quantidade (g ou ml)</label>
              <input type="number" class="input" id="ean-qty" value="500" />
            </div>
            <div class="field">
              <label>Validade</label>
              <input type="date" class="input" id="ean-exp" />
            </div>
            <div class="field">
              <label>Preço pago (R$)</label>
              <input type="number" step="0.01" class="input" id="ean-price" placeholder="Opcional" />
            </div>
            <div class="field">
              <label>Mercado</label>
              <select class="select" id="ean-store">
                <option value="">-- Opcional --</option>
                ${stores.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <button class="btn btn-primary" id="ean-save" style="width: 100%;">Adicionar ao Estoque</button>
        </div>
      </div>
    </div>
  `;

  const cleanupAndClose = () => {
    if (scannerHandle) scannerHandle.stop();
    closeModal();
  };

  root.querySelector('#ean-close').addEventListener('click', cleanupAndClose);
  root.querySelector('#ean-modal-bg').addEventListener('click', (e) => {
    if (e.target.id === 'ean-modal-bg') cleanupAndClose();
  });

  const doLookup = async (ean) => {
    const resBox = root.querySelector('#ean-result');
    const infoEl = root.querySelector('#ean-prod-info');
    try {
      infoEl.innerHTML = 'Buscando...';
      resBox.style.display = 'block';
      const res = await lookupProductByEan(ean);
      if (res.source === 'not_found' || !res.product) {
        infoEl.innerHTML = `<span class="badge badge-warn">Não encontrado no Open Food Facts</span>`;
        currentProduct = null;
        return;
      }
      currentProduct = res.product;
      const srcBadge = res.source === 'local_cache'
        ? `<span class="badge badge-ok">Cache Local (0 requests)</span>`
        : `<span class="badge badge-primary">Open Food Facts (Salvo no Cache)</span>`;

      infoEl.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong>${esc(currentProduct.name)} ${currentProduct.brand ? `(${esc(currentProduct.brand)})` : ''}</strong>
          ${srcBadge}
        </div>
      `;
      if (currentProduct.food_id) {
        root.querySelector('#ean-food-id').value = currentProduct.food_id;
      }
      if (currentProduct.package_qty) {
        root.querySelector('#ean-qty').value = currentProduct.package_qty;
      }
    } catch (err) {
      infoEl.innerHTML = `<span class="badge badge-danger">${esc(err.message)}</span>`;
    }
  };

  root.querySelector('#ean-lookup').addEventListener('click', () => {
    doLookup(root.querySelector('#ean-input').value);
  });

  root.querySelector('#ean-start-cam')?.addEventListener('click', async () => {
    const video = root.querySelector('#ean-video');
    video.style.display = 'block';
    try {
      scannerHandle = await startCameraScanner(video, {
        onDetect: (code) => {
          video.style.display = 'none';
          root.querySelector('#ean-input').value = code;
          doLookup(code);
        }
      });
    } catch (err) {
      video.style.display = 'none';
      showToast(err.message);
    }
  });

  root.querySelector('#ean-save').addEventListener('click', () => {
    const foodId = root.querySelector('#ean-food-id').value;
    if (!foodId) {
      showToast('Selecione o alimento genérico TACO correspondente.');
      return;
    }
    const qty = parseFloat(root.querySelector('#ean-qty').value) || 500;
    const loc = root.querySelector('#ean-loc').value;
    const exp = root.querySelector('#ean-exp').value || null;
    const price = parseFloat(root.querySelector('#ean-price').value) || null;
    const storeId = root.querySelector('#ean-store').value || null;
    const ts = new Date().toISOString();
    const itemId = uuid();

    transaction(() => {
      const db = getDb();
      if (currentProduct) {
        db.run(`UPDATE products SET food_id = ? WHERE id = ?`, [foodId, currentProduct.id]);
      }
      db.run(
        `INSERT INTO inventory_items
          (id, food_id, product_id, location, tracking_mode, qty_grams_or_ml, display_qty, display_unit, level_status, purchased_at, expires_at, unit_cost_brl, updated_at)
         VALUES (?, ?, ?, ?, 'exact', ?, ?, ?, NULL, ?, ?, ?, ?)`,
        [itemId, foodId, currentProduct?.id || null, loc, qty, qty, currentProduct?.package_unit || 'g', ts.slice(0, 10), exp, price, ts]
      );
      if (price && price > 0) {
        const normKg = Math.round((price / (qty / 1000)) * 100) / 100;
        db.run(
          `INSERT INTO price_history (id, food_id, product_id, store_id, price_brl, normalized_price_kg, source, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, 'manual_purchase', ?)`,
          [uuid(), foodId, currentProduct?.id || null, storeId, price, normKg, ts]
        );
        recordSyncOp('record_price', { food_id: foodId, product_id: currentProduct?.id || null, store_id: storeId, price_brl: price, normalized_price_kg: normKg });
      }
      recordSyncOp('add_purchase', { id: itemId, food_id: foodId, product_id: currentProduct?.id || null, location: loc, qty_grams_or_ml: qty, display_qty: qty, display_unit: currentProduct?.package_unit || 'g', expires_at: exp, unit_cost_brl: price });
    });

    cleanupAndClose();
    showToast('Produto adicionado ao estoque!');
    if (onAdded) onAdded();
  });
}
